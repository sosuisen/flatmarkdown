// Guards the settings of the checks. A change that lowers the coverage floor, measures less, takes
// a check out of the CI or of the hook, or leaves more files out of the jobs fails here. Such a
// change needs the consent of the developer, and then a change of the values below too, so that
// it shows in the diff of this file.
// The idea and some tests come from scripts/verification.test.mjs of peta-journal.
//
// Run with `node --test "scripts/*.test.mjs"`. The `guard` job of scripts/checks.mjs runs it.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { JOBS, KINDS, MSRV, MSRV_TOOLCHAIN, NO_JOB, ROOT, TOOLS, errorLines, jobsFor, logFileFor, reportOf, runJob } from './checks.mjs';
import { TIME } from './fuzz.mjs';
import { tempFolder } from './temp-folder.mjs';

const read = path => readFileSync(join(ROOT, path), 'utf8');

const FLOOR = 90;

// The toolchain of the msrv job: the release of `rust-version`, as dtolnay/rust-toolchain names it
// in the CI (`1.88` installs `1.88.0`). `cargo +1.88` would look for a toolchain named 1.88
const TOOLCHAIN = `${MSRV}.0`;

// The crates that `cargo cov` measures. flatmarkdown-ast2html-wasm is left out (PR #84, #67)
const MEASURED = ['flatmarkdown', 'flatmarkdown-ast', 'flatmarkdown-ast2html'];
const NOT_MEASURED = ['flatmarkdown-ast2html-wasm'];

// The checks of each job, in the order of the CI before the list of checks (PR #84). A check taken
// out, or put in another order, fails here
const STEPS = {
    guard: ['node --test "scripts/*.test.mjs"'],
    rust: [
        'cargo fmt --all --check',
        'cargo clippy --workspace --all-targets --locked',
        'cargo test --workspace --locked',
        'cargo clippy -p flatmarkdown-ast --features facet --all-targets --locked',
        'cargo package --workspace --exclude flatmarkdown-ast2html-wasm --locked',
        'cargo cov --summary-only --locked',
    ],
    npm: ['npm run build', 'npm test'],
    msrv: [`cargo +${TOOLCHAIN} check --workspace --all-targets --locked`],
};

// The programs and the parts of Rust that a step needs, besides node. Without one, the step fails
// with its name, on every machine: no step is skipped (#63)
const NEEDED = {
    'cargo cov --summary-only --locked': ['cargo-llvm-cov', 'llvm-tools'],
    'npm run build': ['npm', 'wasm-pack', 'wasm32'],
    [`cargo +${TOOLCHAIN} check --workspace --all-targets --locked`]: [`rust-${TOOLCHAIN}`],
};

// The only folders whose files pick no job (the developer is asked in #63). A Markdown file
// elsewhere picks the jobs as any file does
const LEFT_OUT = ['docs/'];

// How long the hook may run, in seconds: all the jobs from a cold build, with room (#63)
const HOOK_TIMEOUT = 1800;

// The jobs of ci.yml, each the text of its block, by its id
function ciJobs() {
    const ci = read('.github/workflows/ci.yml');
    const blocks = ci.split('\njobs:\n')[1].split(/\n(?= {2}[\w-]+:\n)/);
    return Object.fromEntries(blocks.map(block => [block.match(/^ {2}([\w-]+):/)[1], block]));
}

// The words of an alias, as cargo splits it at whitespace. A flag written as `--flag=value` is two
// words here, so that a flag is found however it is written (#86)
function aliasWords(text) {
    return text
        .split(/\s+/)
        .filter(Boolean)
        .flatMap(word => (word.startsWith('--') && word.includes('=') ? [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)] : [word]));
}

// The words of the `cov` alias in .cargo/config.toml, a string that cargo splits at whitespace
function covAlias() {
    const line = read('.cargo/config.toml').match(/^cov = "([^"\\]*)"$/m);
    assert.ok(line, 'no cov alias written as one string');
    return aliasWords(line[1]);
}

// The package names of the members of the workspace
function members() {
    const list = read('Cargo.toml').match(/^members = \[([\s\S]*?)^\]/m);
    return [...list[1].matchAll(/^\s*"([^"]+)"/gm)].map(m => read(`${m[1]}/Cargo.toml`).match(/^name = "([^"]+)"/m)[1]);
}

const quiet = { log: () => {} };

// A job of the test, run and then taken out of the list
async function withJob(name, job, body) {
    JOBS[name] = job;
    try {
        return await body();
    } finally {
        delete JOBS[name];
    }
}

// 各ジョブは、PR #84までのCIと同じ検査を、同じ順で回す。検査を外したり、順を変えたりすると、ここで落ちる。
test('each job runs the checks of the CI before, in the same order', () => {
    assert.deepEqual(Object.keys(JOBS), Object.keys(STEPS));
    for (const [name, runs] of Object.entries(STEPS)) {
        assert.deepEqual(
            JOBS[name].steps.map(s => s.run),
            runs,
            name,
        );
    }
    assert.equal(JOBS.npm.dir, 'flatmarkdown-ast2html-wasm');
});

// CIは、検証の一覧のジョブを、1つのCIのジョブにつき1つ、`node scripts/checks.mjs run <job>`で回す。一覧にないジョブは回さない。
test('the CI runs every job of the list, each in a job of its own', () => {
    const jobs = ciJobs();
    assert.deepEqual(Object.keys(jobs).sort(), Object.keys(JOBS).sort());
    for (const [id, block] of Object.entries(jobs)) {
        const named = [...block.matchAll(/node scripts\/checks\.mjs run ([\w-]+)/g)].map(m => m[1]);
        assert.deepEqual(named, [id], id);
    }
});

// 検査のコマンドは、checks.mjsの1か所にだけ書く。CIの`run`は、道具を入れるものと、checks.mjsを呼ぶものだけである。
test('the CI writes no check of its own: it sets up the tools and calls the list of checks', () => {
    const runs = [...read('.github/workflows/ci.yml').matchAll(/^\s*(?:- )?run: (.*)$/gm)].map(m => m[1]);
    const allowed = /^(node scripts\/checks\.mjs run [\w-]+|rustup component add [\w -]+)$/;
    assert.deepEqual(
        runs.filter(r => !allowed.test(r)),
        [],
    );
});

// CIの各ジョブは、checks.mjsを回す前に、段が要る道具を入れる。
test('each job of the CI sets up the tools that its steps need before it runs them', () => {
    const jobs = ciJobs();
    const before = (id, marker) => {
        const at = jobs[id].indexOf(marker);
        assert.ok(at >= 0, `${id}: no ${marker}`);
        assert.ok(at < jobs[id].indexOf('node scripts/checks.mjs run'), `${id}: ${marker} after the checks`);
    };
    for (const id of Object.keys(jobs)) before(id, 'actions/setup-node@');
    // The guard runs `cargo help cov`: the cargo of the runner image is not ours to count on (#86)
    before('guard', 'uses: dtolnay/rust-toolchain@stable\n');
    before('rust', 'components: rustfmt, clippy');
    before('rust', 'rustup component add llvm-tools-preview');
    before('rust', 'tool: cargo-llvm-cov@');
    before('npm', 'targets: wasm32-unknown-unknown');
    before('npm', 'tool: wasm-pack@');
    before('msrv', `dtolnay/rust-toolchain@${MSRV}\n`);
});

// MSRVの版は、Cargo.tomlのrust-versionから読む。CIのmsrvのジョブは、その版のRustを入れる。
test('the msrv job builds with the rust-version of Cargo.toml', () => {
    assert.equal(MSRV, read('Cargo.toml').match(/^rust-version = "([^"]+)"/m)[1]);
    assert.match(ciJobs().msrv, new RegExp(`uses: dtolnay/rust-toolchain@${MSRV.replace('.', '\\.')}\\n`));
});

// CIは、mainへのpushとPRで回る。外すのはdocs/の下だけで、フックが外すフォルダーと同じである。Markdownのファイルは外さない。
test('the CI runs on pushes to main and on pull requests, and leaves out only what the hook leaves out', () => {
    const ci = read('.github/workflows/ci.yml');
    const on = ci.split('\non:\n')[1].split('\npermissions:')[0];
    assert.equal(on, '  push:\n    branches: [main]\n    paths-ignore: ["docs/**"]\n  pull_request:\n    paths-ignore: ["docs/**"]\n');
    assert.deepEqual(NO_JOB, LEFT_OUT);
    assert.deepEqual(
        LEFT_OUT.map(folder => `${folder}**`),
        ['docs/**'],
    );
});

// Markdownのファイルも、ほかのファイルと同じに、すべてのジョブを回す。テストのデータやdoctestかもしれない。外すのは、docs/の下だけである。
test('a markdown file picks every job, and only the files under docs pick none', () => {
    const all = Object.keys(JOBS);
    for (const file of ['SPEC.md', 'example_ja.md', 'README.md', 'flatmarkdown/README.md', 'flatmarkdown-ast2html-wasm/README.md']) {
        assert.deepEqual(jobsFor([file]), all, file);
    }
    assert.deepEqual(jobsFor(['flatmarkdown/src/lib.rs']), all);
    assert.deepEqual(jobsFor(['docs/plans.md', 'docs/workspace.svg']), []);
    assert.deepEqual(jobsFor([]), []);
});

// scripts/と.claude/だけの変更では、guardだけを回す。ただし、検査のコマンドを持つchecks.mjsとci.ymlの変更は、すべてのジョブを回す。
test('a change to the scripts or the hook alone runs the guard, and a change to the commands runs every job', () => {
    const all = Object.keys(JOBS);
    assert.deepEqual(jobsFor(['scripts/hook.test.mjs', '.claude/hooks/verify-before-pr.mjs', '.claude/settings.json']), ['guard']);
    assert.deepEqual(jobsFor(['scripts/verification.test.mjs', 'docs/plans.md']), ['guard']);
    assert.deepEqual(jobsFor(['scripts/checks.mjs']), all);
    assert.deepEqual(jobsFor(['.github/workflows/ci.yml']), all);
    assert.deepEqual(jobsFor(['scripts/hook.test.mjs', 'Cargo.lock']), all);
});

// 別名の単語は、`--flag=value`の形も、旗と値の2つの単語に分けて読む。`--ignore-filename-regex=x`で外しても、見張りが捕まえるようにするため（#86）。
test('the words of the alias read a flag with `=` as the flag and its value', () => {
    assert.deepEqual(aliasWords('llvm-cov  --ignore-filename-regex=x -p a --exclude=b=c'), ['llvm-cov', '--ignore-filename-regex', 'x', '-p', 'a', '--exclude', 'b=c']);
});

// カバレッジは9割未満で失敗し、wasmのクレートのほかは、すべてのクレートを、ファイルを外さずに測る。
test('the coverage fails under the floor and measures every crate but the wasm one, with no file left out', () => {
    const args = covAlias();
    const at = args.indexOf('--fail-under-lines');
    assert.equal(args[at + 1], String(FLOOR));
    assert.ok(!args.includes('--ignore-filename-regex'));
    assert.ok(!args.includes('--exclude'));
    assert.ok(args.includes('--no-rustc-wrapper'));
    const measured = args.filter((_, i) => args[i - 1] === '-p');
    assert.deepEqual([...measured].sort(), MEASURED);
    assert.deepEqual(members().filter(m => !measured.includes(m)), NOT_MEASURED);
});

// The strings of an array of .cargo/mutants.toml, written as literal strings ('...'), one a line.
// Lines of comments are left out
const mutantsArray = (toml, key) => {
    const block = toml.match(new RegExp(`^${key} = \\[\\n([\\s\\S]*?)^\\]`, 'm'));
    assert.ok(block, `${key} is an array of one string a line in .cargo/mutants.toml`);
    return block[1]
        .split('\n')
        .filter(line => line.trim() && !line.trim().startsWith('#'))
        .map(line => line.trim().match(/^'([^']*)',$/)[1]);
};

// The keys of .cargo/mutants.toml, with or without spaces, an indent, or quotes. A quoted key is
// taken with whatever is in it, as written: cargo-mutants reads `"exa\u006dine_re"` as examine_re,
// and a key that is not one of those allowed fails the test.
// A table (`[x]`) or a dotted key (`a.b = ...`) needs no look: cargo-mutants fails on a key that it
// does not know
const mutantsKeys = toml => [...toml.matchAll(/^\s*(?:"([^"]*)"|'([^']*)'|(\w+))\s*=/gm)].map(m => m[1] ?? m[2] ?? m[3]);

// .cargo/mutants.toml のキーは、TOMLが許すどの書き方でも読み取れる。空白のない形、字下げした形、引用符つきの形である。
test('the keys of the mutants settings are read in every form that TOML allows', () => {
    assert.deepEqual(mutantsKeys("examine_re=['in body_text']\n"), ['examine_re']);
    assert.deepEqual(mutantsKeys("  examine_re = ['in body_text']\n"), ['examine_re']);
    assert.deepEqual(mutantsKeys('"examine_re" = [\'in body_text\']\n'), ['examine_re']);
    assert.deepEqual(mutantsKeys("'examine_re' = ['in body_text']\n"), ['examine_re']);
});

// 引用符つきのキーは、中に何があっても読み取る。TOMLのエスケープ（`\u006d`）や空白のあるキーも、許した4つのキーと食い違えば、見張りが落ちるようにするため（#92）。
test('a quoted key of the mutants settings is read whatever is in it, escapes too', () => {
    assert.deepEqual(mutantsKeys('"exa\\u006dine_re" = [\'in body_text\']\n'), ['exa\\u006dine_re']);
    assert.deepEqual(mutantsKeys("'examine re' = ['in body_text']\n"), ['examine re']);
});

// The mutants that cargo-mutants skips by name: equivalent ones, which no test can catch. The
// developer agreed to each of them (#89)
const EQUIVALENT_MUTANTS = [
    '^flatmarkdown/src/blocks\\.rs:\\d+:\\d+: replace match guard alert\\.multiline with true in open_blocks$',
    '^flatmarkdown/src/page\\.rs:\\d+:\\d+: replace match guard start == end with true in split_page$',
    '^flatmarkdown/src/page\\.rs:\\d+:13: replace > with >= in body_text$',
];

// ミューテーションテストが外すのは、wasmのクレートと、開発者が了解した等価な変異3つだけである。ほかの設定で変異を減らすこともしない（#89）。
test('the mutation test skips only the wasm crate and the three equivalent mutants', () => {
    const toml = read('.cargo/mutants.toml');
    assert.deepEqual(mutantsKeys(toml).sort(), ['exclude_globs', 'exclude_re', 'test_workspace', 'timeout_multiplier']);
    assert.match(toml, /^exclude_globs = \["flatmarkdown-ast2html-wasm\/\*\*"\]$/m);
    assert.deepEqual(mutantsArray(toml, 'exclude_re'), EQUIVALENT_MUTANTS);
});

// `cargo cov`の別名は、配列でなく文字列で書く。cargoは上のフォルダーの`.cargo/config.toml`も読み、配列の値をつなぐ。ワークツリー（`.claude/worktrees/`）はチェックアウトの中にあるので、配列だと`llvm-cov`が二重になり、`cargo cov`が落ちる（#88）。
test('the cov alias is one string, so that a checkout inside another checkout does not join it twice', () => {
    const config = read('.cargo/config.toml');
    assert.doesNotMatch(config, /^cov = \[/m);
    const outer = tempFolder('flatmarkdown-alias-');
    const inner = join(outer, 'worktree');
    for (const dir of [outer, inner]) {
        mkdirSync(join(dir, '.cargo'), { recursive: true });
        writeFileSync(join(dir, '.cargo', 'config.toml'), config);
    }
    // `cargo help <alias>` tells what the alias stands for, and builds nothing
    const told = execFileSync('cargo', ['help', 'cov'], { cwd: inner, encoding: 'utf8', env: { ...process.env, RUSTUP_AUTO_INSTALL: '0' } });
    assert.equal(told.trim(), `\`cov\` is aliased to \`${covAlias().join(' ')}\``);
});

// コードに、カバレッジの測定から行を外す印がない。
test('no code leaves lines out of the coverage with a comment or an attribute', () => {
    const marks = /\b(v8|c8|istanbul) ignore\b|LCOV_EXCL|cfg(_attr)?\((not\()?coverage|coverage\(off\)|coverage_nightly/;
    const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
        .split('\n')
        .filter(f => /\.(rs|js|mjs)$/.test(f) && f !== 'scripts/verification.test.mjs');
    assert.deepEqual(
        files.filter(f => marks.test(read(f))),
        [],
    );
});

// 段が要るプログラムやRustの部品は、段ごとに名前で書く。なければ段は飛ばさずに失敗し、何がないかと入れ方を、ログにも言う。
test('a step names the programs it needs, and fails, never skips, when one is not there', async () => {
    const steps = Object.values(JOBS).flatMap(job => job.steps);
    for (const step of steps) assert.deepEqual(step.tools ?? [], NEEDED[step.run] ?? [], step.run);
    for (const name of Object.values(NEEDED).flat()) assert.ok(TOOLS[name], name);

    TOOLS['test-missing'] = { probe: 'node -e "process.exit(1)"', install: 'test' };
    try {
        let logged = '';
        const result = await withJob('test-missing', { dir: '.', steps: [{ does: 'test', run: 'node -e "process.exit(0)"', tools: ['test-missing'] }] }, () =>
            runJob('test-missing', { log: s => (logged += s) }),
        );
        // The CI prints the log, and only the step in its error: the reason must be in the log
        assert.match(logged, /test-missing.*test/);
        assert.equal(result.failed.step, 'node -e "process.exit(0)"');
        assert.match(result.failed.tail, /test-missing/);
        assert.deepEqual(result.ran, []);
    } finally {
        delete TOOLS['test-missing'];
    }
});

// MSRVのRustは、rustupのツールチェーンの一覧で確かめる。入っていなければ、rustupに入れさせずに、ないと言う。
test('the rust of the msrv is looked for among the toolchains, and never installed by a step', async () => {
    assert.equal(MSRV_TOOLCHAIN, TOOLCHAIN);
    const tool = TOOLS[`rust-${TOOLCHAIN}`];
    assert.equal(tool.probe, 'rustup toolchain list');
    // As rustup lists it in the CI, after dtolnay/rust-toolchain
    assert.ok(tool.found(`stable-x86_64-unknown-linux-gnu\n${TOOLCHAIN}-x86_64-unknown-linux-gnu (active, default)\n`));
    assert.ok(!tool.found(`stable-x86_64-unknown-linux-gnu (default)\n${MSRV}-x86_64-unknown-linux-gnu\n1.100.0-x86_64-pc-windows-msvc\n${TOOLCHAIN}1-x86_64-unknown-linux-gnu\n`));
    // rustup installs a toolchain that `cargo +<version>` names, unless this says no
    for (const step of Object.values(JOBS).flatMap(job => job.steps)) assert.equal(step.env, undefined, step.run);
    const result = await withJob('test-env', { dir: '.', steps: [{ does: 'test', run: `node -e "process.exit(process.env.RUSTUP_AUTO_INSTALL === '0' ? 0 : 1)"` }] }, () =>
        runJob('test-env', quiet),
    );
    assert.equal(result.failed, undefined);
});

// 段に書けるのは、段を回す側が読む値だけである。読まれない印の付いた段は、印が効かないまま回る。
test('a step has only the values that the runner reads, and says what it does', () => {
    const known = ['does', 'run', 'cwd', 'tools', 'env', 'hint'];
    for (const [job, { steps }] of Object.entries(JOBS)) {
        for (const step of steps) {
            assert.deepEqual(
                Object.keys(step).filter(key => !known.includes(key)),
                [],
                `${job}: ${step.run}`,
            );
            assert.ok(step.does in KINDS, `${job}: ${step.run}`);
        }
    }
});

// 段の出力は、段が終わるのを待たずに、出たそばからログに渡る。開発者が進み具合を見られるようにするため。
test('the output of a step reaches the log while the step runs', async () => {
    const script = join(tempFolder('flatmarkdown-stream-'), 'slow.mjs');
    writeFileSync(script, "console.log('first'); setTimeout(() => console.log('second'), 1500);\n");
    let firstAt;
    const result = await withJob('test-slow', { dir: '.', steps: [{ does: 'test', run: `node "${script}"` }] }, () =>
        runJob('test-slow', {
            log: s => {
                if (firstAt === undefined && s.includes('first')) firstAt = Date.now();
            },
        }),
    );
    const endedAt = Date.now();
    assert.equal(result.failed, undefined);
    assert.ok(endedAt - firstAt >= 1000, `the first line came ${endedAt - firstAt}ms before the end`);
});

// 段を回すプロセスが終われば、段が始めたプロセス（cargoなど）も残さず止める。フックが持ち時間で答えて終わっても、Claude Codeに止められても、裏で回り続けないように（#88の2回目の見直し）。Windowsでは確かめていない。
test('the programs that a step started end when the process that runs the step ends', { skip: process.platform === 'win32' }, async () => {
    const tmp = tempFolder('flatmarkdown-group-');
    for (const [how, stop] of [
        ['exit', child => child],
        ['SIGTERM', child => child.kill('SIGTERM')],
        ['SIGINT', child => child.kill('SIGINT')],
    ]) {
        const pidFile = join(tmp, `${how}.pid`);
        const script = join(tmp, `${how}.mjs`);
        writeFileSync(
            script,
            `import { existsSync, readFileSync } from 'node:fs';
import { runCommand } from ${JSON.stringify(pathToFileURL(join(ROOT, 'scripts', 'checks.mjs')).href)};
runCommand('sleep 30 & echo $! > "${pidFile}"; wait', { cwd: ${JSON.stringify(tmp)}, env: process.env, log: () => {} });
setInterval(() => {
  if (existsSync(${JSON.stringify(pidFile)}) && readFileSync(${JSON.stringify(pidFile)}, 'utf8').trim()) {
    console.log('started');
    if (${JSON.stringify(how)} === 'exit') process.exit(0);
  }
}, 50);
`,
        );
        const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
        await new Promise(started => child.stdout.once('data', started));
        stop(child);
        await new Promise(ended => (child.exitCode !== null || child.signalCode !== null ? ended() : child.once('exit', ended)));
        const pid = Number(readFileSync(pidFile, 'utf8'));
        const alive = () => {
            try {
                process.kill(pid, 0);
                return true;
            } catch {
                return false;
            }
        };
        for (let k = 0; k < 40 && alive(); k++) await new Promise(r => setTimeout(r, 50));
        const left = alive();
        if (left) process.kill(pid, 'SIGKILL');
        assert.equal(left, false, `${how}: the program of the step is still running`);
    }
});

// 落ちた段は、その出力の終わりを添えて知らせる。あとの段は回さない。
test('a failed step tells the end of its output, and the steps after it do not run', async () => {
    const result = await withJob(
        'test-fails',
        {
            dir: '.',
            steps: [
                { does: 'test', run: 'node -e "console.log(41); process.exit(3)"' },
                { does: 'test', run: 'node -e "process.exit(0)"' },
            ],
        },
        () => runJob('test-fails', quiet),
    );
    assert.match(result.failed.tail, /41/);
    assert.deepEqual(result.ran, []);
});

// CIでは、落ちた段と、その段のわけの手がかりを、GitHubの注釈（::error::）で出す。カバレッジの段は、テストの失敗か基準の割り込みかを言う。
test('in the CI a failed step is told as an error of GitHub, with the hint of the step', () => {
    const cov = JOBS.rust.steps.find(s => s.run === 'cargo cov --summary-only --locked');
    assert.match(cov.hint, /--fail-under-lines in \.cargo\/config\.toml/);
    const failed = { step: cov.run, tail: 'x', hint: cov.hint };
    assert.deepEqual(errorLines(failed, { ci: true }), [`::error::failed: ${cov.run}: ${cov.hint}`]);
    assert.deepEqual(errorLines(failed, { ci: false }), [`failed: ${cov.run}`, cov.hint, 'x']);
});

// フックの答えの1行は、通ったジョブと、回した段の数と種類を言う。
test('the line of a job that passed tells how many steps of what kinds ran', () => {
    const ran = JOBS.rust.steps.map(s => ({ step: s.run, does: s.does }));
    assert.equal(reportOf('rust', { ran }), 'rust: 通りました。6段（検査3、ビルド1、テスト2）を回しました。');
});

// フックのログは、HEADのコミットの名前で、Gitの共通のフォルダーの下に置く。ワークツリーでも同じ場所になる。
test('the log of the hook is named by the commit at HEAD, in the common folder of git', () => {
    const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
    const common = resolve(ROOT, git('rev-parse', '--git-common-dir'));
    assert.equal(logFileFor(ROOT), join(common, 'flatmarkdown-verify', `${git('rev-parse', 'HEAD')}.log`));
});

// PRの前のフックが、Claude Codeの設定にそのままの形である。フックが落ちても時間切れでも、PRを止める（onFailure）。コマンドを読む部分の例外で、ghの語のないコマンドを通すのは、フックが答えて（終了コード0）通すときだけで、落ちたフックを通すのではない（#92）。時間切れは、すべてのジョブを冷えた状態から回せる長さで、フックの持ち時間は、それより短い。
// matcherの`Bash|PowerShell`は、文字と`|`だけなので、Claude Codeは正規表現ではなく、名前の一覧として、完全に一致するかで読む。
test('the hook before a pull request is set as it is, blocks on a failure, and ends before its timeout', () => {
    const settings = JSON.parse(read('.claude/settings.json'));
    assert.deepEqual(Object.keys(settings), ['hooks']);
    assert.deepEqual(Object.keys(settings.hooks), ['PreToolUse']);
    assert.deepEqual(settings.hooks.PreToolUse, [
        {
            matcher: 'Bash|PowerShell',
            hooks: [
                {
                    type: 'command',
                    command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/verify-before-pr.mjs"',
                    timeout: HOOK_TIMEOUT,
                    onFailure: 'block',
                    statusMessage: 'PRの前に、CIと同じ検証を回しています',
                },
            ],
        },
    ]);
    const deadline = Number(read('.claude/hooks/verify-before-pr.mjs').match(/^const DEADLINE = Number\(process\.env\.FLATMARKDOWN_VERIFY_DEADLINE \|\| (\d+)\);$/m)?.[1]);
    assert.equal(deadline, HOOK_TIMEOUT - 60);
});

// CIのジョブと段は、落ちても通ったことにならず、飛ばされない。`continue-on-error`も`if:`も書かない。
test('no job or step of the CI goes on after a failure or is skipped by a condition', () => {
    const ci = read('.github/workflows/ci.yml');
    assert.doesNotMatch(ci, /continue-on-error/);
    assert.doesNotMatch(ci, /^\s*(?:- )?if:/m);
});

// ファジングのワークフローの、`on:`のブロック
const fuzzOn = () => read('.github/workflows/fuzz.yml').split('\non:\n')[1].split('\npermissions:')[0];

// ファジングは、mainにコードを変えるコミット（クレートのsrc/とtests/、Cargo.tomlとCargo.lock、.cargo/の設定、ファジングのスクリプトとワークフロー）が入ったときと、手で起こしたときにだけ回る。PRでは回らず、PRを止めない。定期にも回らない（#86、開発者が決めた）。
test('the fuzzing runs on a push of code to main and by hand, never on a pull request or a schedule', () => {
    assert.equal(
        fuzzOn(),
        [
            '  push:',
            '    branches: [main]',
            '    paths:',
            '      - "flatmarkdown*/src/**"',
            '      - "flatmarkdown*/tests/**"',
            '      - "**/Cargo.toml"',
            '      - "Cargo.lock"',
            '      - ".cargo/**"',
            '      - "scripts/fuzz.mjs"',
            '      - ".github/workflows/fuzz.yml"',
            '  workflow_dispatch:',
            '',
        ].join('\n'),
    );
    const fuzz = read('.github/workflows/fuzz.yml');
    assert.doesNotMatch(fuzz, /^\s*(pull_request|pull_request_target|schedule):/m);
    assert.doesNotMatch(read('.github/workflows/ci.yml'), /fuzz/);
});

// mainに続けてpushしても、ファジングは前の回を止めず、後ろに並べる。止めると、その回のコーパスが保存されないため。
test('a push to main while the fuzzing runs waits for it, and does not cancel it', () => {
    assert.match(read('.github/workflows/fuzz.yml'), /\nconcurrency:\n {2}group: fuzz\n {2}cancel-in-progress: false\n/);
});

// ファジングは、3つのジョブに分けて、対象を1つ1分ずつ回す。1つのジョブが落ちても、ほかのジョブは最後まで回る。
test('the fuzzing runs three jobs, a minute for each target, and one failed job does not stop the others', () => {
    const fuzz = read('.github/workflows/fuzz.yml');
    assert.deepEqual(
        [...fuzz.split('\njobs:\n')[1].matchAll(/^ {2}([\w-]+):$/gm)].map(m => m[1]),
        ['fuzz'],
    );
    assert.match(fuzz, /^ {6}fail-fast: false\n {6}matrix:\n {8}share: \[1, 2, 3\]$/m);
    assert.equal(TIME, '1min');
    const runs = [...fuzz.matchAll(/^\s*(?:- )?run: (.*)$/gm)].map(m => m[1]);
    assert.deepEqual(
        runs.filter(r => r.startsWith('node ')),
        ['node scripts/fuzz.mjs run ${{ matrix.share }}/3'],
    );
});

// 対象の一覧は、手で書かず、`cargo bolero list`から作る。ワークフローは、テストの名前も`bolero test`も書かない。
test('the fuzzing writes no target by hand: the list comes from cargo bolero', () => {
    const fuzz = read('.github/workflows/fuzz.yml');
    const runs = [...fuzz.matchAll(/^\s*(?:- )?run: (.*)$/gm)].map(m => m[1]);
    const allowed = /^(node scripts\/fuzz\.mjs run \$\{\{ matrix\.share \}\}\/3|cargo install cargo-bolero@[\d.]+ --locked --no-default-features --features libfuzzer)$/;
    assert.deepEqual(
        runs.filter(r => !allowed.test(r)),
        [],
    );
    assert.doesNotMatch(fuzz, /bolero test/);
    assert.match(read('scripts/fuzz.mjs'), /'bolero', 'list', '--workspace'/);
});

// ファジングの道具の版は固定する。nightlyは日付で、cargo-boleroは版で決め、スクリプトはワークフローが入れたnightlyを使う。
test('the fuzzing pins the nightly by its date and cargo-bolero by its version', () => {
    const fuzz = read('.github/workflows/fuzz.yml');
    const nightly = fuzz.match(/^ {10}toolchain: (nightly-\d{4}-\d{2}-\d{2})$/m)?.[1];
    assert.ok(nightly, 'no nightly of a date');
    assert.match(fuzz, new RegExp(`^ {2}FUZZ_TOOLCHAIN: ${nightly}$`, 'm'));
    const versions = [...fuzz.matchAll(/cargo-bolero[@-](\d+\.\d+\.\d+)/g)].map(m => m[1]);
    assert.ok(versions.length >= 2, 'the version of cargo-bolero is not in the key of its cache and in its install');
    assert.equal(new Set(versions).size, 1);
});

// ファジングが落ちたら、ジョブも落ちる。`continue-on-error`を書かず、crashの入力は落ちたときに上げ、コーパスは落ちても保存する。
test('a failed fuzzing fails its job, uploads the crashes, and still saves the corpus', () => {
    const fuzz = read('.github/workflows/fuzz.yml');
    assert.doesNotMatch(fuzz, /continue-on-error/);
    const conditions = [...fuzz.matchAll(/^ {6}- if: (.*)\n {8}uses: ([\w/-]+)@/gm)].map(m => [m[2], m[1]]);
    assert.deepEqual(
        conditions.filter(([action]) => action.startsWith('actions/cache/save') || action.startsWith('actions/upload-artifact')),
        [
            ['actions/cache/save', 'always()'],
            ['actions/upload-artifact', 'failure()'],
        ],
    );
    assert.deepEqual(
        [...fuzz.matchAll(/^\s*(?:- )?if: (.*)$/gm)].map(m => m[1]),
        ["steps.bolero.outputs.cache-hit != 'true'", 'always()', 'failure()'],
    );
});

// libFuzzerのメモリの上限（2048MB）は変えない。ワークフローもスクリプトも、上限の旗を渡さない。
test('the fuzzing leaves the memory limit of libFuzzer as it is', () => {
    for (const file of ['.github/workflows/fuzz.yml', 'scripts/fuzz.mjs']) assert.doesNotMatch(read(file), /rss_limit|malloc_limit|rss-limit/, file);
});

// フックとその設定はgitに入る。ワークツリーと手元だけの設定は、gitに入らない。
test('git keeps the hook and its setting, and ignores the worktrees and the local settings', () => {
    const ignored = path => {
        try {
            execFileSync('git', ['check-ignore', '-q', '--no-index', path], { cwd: ROOT });
            return true;
        } catch {
            return false;
        }
    };
    assert.equal(ignored('.claude/hooks/verify-before-pr.mjs'), false);
    assert.equal(ignored('.claude/settings.json'), false);
    assert.equal(ignored('.claude/worktrees/x/a.txt'), true);
    assert.equal(ignored('.claude/settings.local.json'), true);
});

// scripts/のテストは、一時フォルダーをtemp-folder.mjsで作る。自分でmkdtempを呼ぶテストは、フォルダーを消し忘れる。
test('the tests of scripts/ make their temporary folders with temp-folder.mjs, which removes them', () => {
    const imports = text => [...text.matchAll(/^import \{([^}]*)\} from '[^']*';$/gm)].flatMap(m => m[1].split(',').map(name => name.trim()));
    const tests = readdirSync(join(ROOT, 'scripts')).filter(name => name.endsWith('.test.mjs'));
    assert.ok(tests.includes('hook.test.mjs'));
    for (const name of tests) {
        assert.deepEqual(
            imports(read(`scripts/${name}`)).filter(imported => /^mkdtemp(Sync)?$/.test(imported)),
            [],
            name,
        );
    }
    // What the regular expression above reads: the one way these files import
    assert.deepEqual(imports("import { mkdtempSync, rmSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\n"), ['mkdtempSync', 'rmSync', 'tmpdir']);
});
