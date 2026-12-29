// The checks of each CI job, in one place. The CI runs them with `node scripts/checks.mjs run <job>`,
// after the job has set up its tools. The hook before a pull request (.claude/hooks) runs the same
// checks on a developer's machine, for the jobs that the changed files pick.
// The shape comes from scripts/checks.mjs of peta-journal: one list of jobs and steps, and how a
// step runs and logs. The jobs and the rule that picks them are written for flatmarkdown.
//
// Usage:
//   node scripts/checks.mjs run <job>       runs the checks of the job
//   node scripts/checks.mjs jobs <file>...  prints the jobs that the files pick
//   node scripts/checks.mjs log             prints the log that the hook writes for HEAD
//
// No step is skipped, on any machine. A step names the programs and the parts of Rust that it needs
// (`tools`). Without one, the step fails and says what is missing and how to set it up: a check
// that did not run must not look like a check that passed (#63). The steps never install anything:
// RUSTUP_AUTO_INSTALL=0 keeps rustup from installing a toolchain that a step names.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

// The oldest Rust that the workspace builds with: `rust-version` of the top Cargo.toml
export const MSRV = readFileSync(join(ROOT, 'Cargo.toml'), 'utf8').match(/^rust-version = "([^"]+)"/m)?.[1];
if (!MSRV) throw new Error('Cargo.toml has no rust-version');
// The toolchain of that release. dtolnay/rust-toolchain@1.88 in the CI installs it as 1.88.0, and
// `cargo +1.88` would look for a toolchain named 1.88, which is another one to rustup
export const MSRV_TOOLCHAIN = MSRV.split('.').length === 2 ? `${MSRV}.0` : MSRV;

// What a step does, as the hook tells it
export const KINDS = {
    check: '検査',
    build: 'ビルド',
    test: 'テスト',
};

// The programs and the parts of Rust that a step can need. `probe` is a command that fails when the
// thing is not there. `found`, when given, reads its output instead. `install` is how to set it up
export const TOOLS = {
    npm: { probe: 'npm --version', install: 'Node.js (with npm)' },
    'wasm-pack': { probe: 'wasm-pack --version', install: 'cargo install wasm-pack --locked' },
    wasm32: {
        probe: 'rustup target list --installed',
        found: out => /^wasm32-unknown-unknown$/m.test(out),
        install: 'rustup target add wasm32-unknown-unknown',
    },
    'cargo-llvm-cov': { probe: 'cargo llvm-cov --version', install: 'cargo install cargo-llvm-cov --locked' },
    'llvm-tools': {
        probe: 'rustup component list --installed',
        found: out => /^llvm-tools/m.test(out),
        install: 'rustup component add llvm-tools-preview',
    },
    // rustup is asked for its list, so that nothing is installed to find out
    [`rust-${MSRV_TOOLCHAIN}`]: {
        probe: 'rustup toolchain list',
        found: out => new RegExp(`^${MSRV_TOOLCHAIN.replaceAll('.', '\\.')}-`, 'm').test(out),
        install: `rustup toolchain install ${MSRV_TOOLCHAIN}`,
    },
};

export const JOBS = {
    // The tests of the checks themselves: the coverage floor, what is measured, the jobs of the CI
    // and of the hook (scripts/verification.test.mjs), and the hook (scripts/hook.test.mjs)
    guard: {
        dir: '.',
        steps: [{ does: 'test', run: 'node --test "scripts/*.test.mjs"' }],
    },
    rust: {
        dir: '.',
        steps: [
            { does: 'check', run: 'cargo fmt --all --check' },
            // Clippy warnings do not fail this step. Only the lints set to "deny" or "forbid" in
            // [workspace.lints] of Cargo.toml do
            { does: 'check', run: 'cargo clippy --workspace --all-targets --locked' },
            { does: 'test', run: 'cargo test --workspace --locked' },
            // The derive of facet is only built with its feature
            { does: 'check', run: 'cargo clippy -p flatmarkdown-ast --features facet --all-targets --locked' },
            // Builds each crate from its packaged files, as crates.io would. The tests above cannot
            // show a file that is missing from the package. flatmarkdown-ast2html-wasm does not go
            // to crates.io. The `npm` job builds it
            { does: 'build', run: 'cargo package --workspace --exclude flatmarkdown-ast2html-wasm --locked' },
            // Runs the tests once more, in a build that counts the lines, and fails below the floor
            // of the lines. The `cov` alias in .cargo/config.toml holds the crates and the floor. Last
            // in the job, so that its failure does not hide the steps above. cargo-llvm-cov fails
            // below the floor without saying why, so the step says it
            {
                does: 'test',
                run: 'cargo cov --summary-only --locked',
                tools: ['cargo-llvm-cov', 'llvm-tools'],
                hint: 'a test failed, or the tests cover fewer lines than the floor (--fail-under-lines in .cargo/config.toml)',
            },
        ],
    },
    // Builds the npm package and runs its tests. The package has no dependencies, so there is
    // nothing to install
    npm: {
        dir: 'flatmarkdown-ast2html-wasm',
        steps: [
            { does: 'build', run: 'npm run build', tools: ['npm', 'wasm-pack', 'wasm32'] },
            { does: 'test', run: 'npm test' },
        ],
    },
    // Builds the workspace with the oldest supported Rust, so that `rust-version` stays true
    msrv: {
        dir: '.',
        steps: [{ does: 'check', run: `cargo +${MSRV_TOOLCHAIN} check --workspace --all-targets --locked`, tools: [`rust-${MSRV_TOOLCHAIN}`] }],
    },
};

// The folders whose files pick no job: no check reads them (proposed in #63, not yet agreed by the
// developer). A Markdown file elsewhere picks the jobs as any file does: SPEC.md and example.md can
// be the data of a test, and the README of a crate is its doctest. The CI leaves out the same
// folders (`paths-ignore` of ci.yml)
export const NO_JOB = ['docs/'];
// The folders of the checks themselves. A change to them alone runs the guard
const CHECKS_ONLY = ['scripts/', '.claude/'];
// The files that hold the commands of the jobs, or how the CI sets up their tools. A change to one
// of them runs every job
const EVERY_JOB = ['scripts/checks.mjs', '.github/workflows/ci.yml'];

// The jobs that the changed files pick. The rule is coarse on purpose: a job too many costs
// minutes, and a job too few lets a failure through
export function jobsFor(files) {
    const checked = files.filter(f => !NO_JOB.some(folder => f.startsWith(folder)));
    if (checked.length === 0) return [];
    const all = checked.some(f => EVERY_JOB.includes(f) || !CHECKS_ONLY.some(folder => f.startsWith(folder)));
    return all ? Object.keys(JOBS) : ['guard'];
}

// The counts of the kinds of the steps, in the order of KINDS, such as `検査3、テスト2`
function kindsOf(steps) {
    return Object.keys(KINDS)
        .map(kind => [KINDS[kind], steps.filter(s => s.does === kind).length])
        .filter(([, n]) => n > 0)
        .map(([label, n]) => `${label}${n}`)
        .join('、');
}

// The line of the hook for a job that passed, from what `runJob` gave
export function reportOf(name, { ran }) {
    const kinds = kindsOf(ran);
    return `${name}: 通りました。${ran.length}段${kinds && `（${kinds}）`}を回しました。`;
}

// The lines that tell a failed step. In the CI, one error of GitHub that the summary of the run shows
export function errorLines(failed, { ci }) {
    if (ci) return [`::error::failed: ${failed.step}${failed.hint ? `: ${failed.hint}` : ''}`];
    return [`failed: ${failed.step}`, ...(failed.hint ? [failed.hint] : []), failed.tail];
}

// The log that the hook before a pull request writes for the commit at HEAD of `root`. The marks
// of the jobs that passed are in the same folder, which every worktree shares
export function logFileFor(root = ROOT) {
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    return join(resolve(root, git('rev-parse', '--git-common-dir')), 'flatmarkdown-verify', `${git('rev-parse', 'HEAD')}.log`);
}

// The steps that run, by the id of their process. On Linux and macOS each is the leader of a
// process group with the programs it starts (cargo, rustc)
const running = new Set();

// Stops each step that runs, with the programs it started. On Windows, taskkill stops the tree of
// the process (not tried on Windows)
function stopSteps() {
    for (const pid of running) {
        try {
            if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' });
            else process.kill(-pid, 'SIGKILL');
        } catch {
            // It ended already
        }
    }
    running.clear();
}

// When the process that runs the steps ends, the steps end too: the hook answers at its deadline and
// exits, or Claude Code stops it, and no cargo goes on behind. A signal ends the process as it would
// without this handler, with 128 and the number of the signal
let watching = false;
function stopStepsAtTheEnd() {
    if (watching) return;
    watching = true;
    process.on('exit', stopSteps);
    for (const [signal, number] of [
        ['SIGHUP', 1],
        ['SIGINT', 2],
        ['SIGTERM', 15],
    ]) {
        process.on(signal, () => {
            stopSteps();
            process.exit(128 + number);
        });
    }
}

// Runs a command in the shell of this OS. `log` gets the output as it comes. Resolves to
// { status, out }, with all of the output
export function runCommand(command, { cwd, env, log }) {
    // The shell is called by hand: `shell: true` warns that the command is not escaped (DEP0190)
    const [shell, args] = process.platform === 'win32' ? [env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${command}"`]] : ['/bin/sh', ['-c', command]];
    stopStepsAtTheEnd();
    return new Promise(done => {
        let out = '';
        // A group of its own (detached), so that the programs of the step can be stopped with it. On
        // Windows, detached would open a window
        const child = spawn(shell, args, {
            cwd,
            env,
            detached: process.platform !== 'win32',
            windowsHide: true,
            windowsVerbatimArguments: process.platform === 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (child.pid !== undefined) running.add(child.pid);
        const take = chunk => {
            out += chunk;
            log(chunk);
        };
        // The decoder of a stream keeps a letter whole when its bytes come in two chunks
        child.stdout.setEncoding('utf8').on('data', take);
        child.stderr.setEncoding('utf8').on('data', take);
        child.on('error', e => take(String(e)));
        child.on('close', status => {
            running.delete(child.pid);
            done({ status: status ?? 1, out });
        });
    });
}

// The environment of the steps: nothing is installed by rustup on the way
const stepEnv = () => ({ ...process.env, RUSTUP_AUTO_INSTALL: '0' });

// The first of the tools that is not on this machine, or undefined
function missingTool(names, { cwd, env }) {
    return names.find(name => {
        const tool = TOOLS[name];
        if (!tool) throw new Error(`unknown tool: ${name}`);
        const r = spawnSync(tool.probe, { cwd, env, shell: true, encoding: 'utf8' });
        if (r.status !== 0) return true;
        return tool.found ? !tool.found(r.stdout) : false;
    });
}

// Runs the steps of a job, and stops at the first that fails. `log` gets the output as it comes.
// Resolves to { failed: {step, tail, hint} | undefined, ran: [{step, does}] }
export async function runJob(name, { root = ROOT, log = s => process.stdout.write(s) } = {}) {
    const job = JOBS[name];
    if (!job) throw new Error(`unknown job: ${name}`);
    const env = stepEnv();
    const ran = [];
    for (const step of job.steps) {
        const cwd = join(root, step.cwd ?? job.dir);
        const missing = missingTool(step.tools ?? [], { cwd, env });
        if (missing) {
            // In the CI, the log is all that tells why the job failed
            log(`\n$ (${step.cwd ?? job.dir}) ${step.run}\n${missing}がない。入れ方: ${TOOLS[missing].install}\n`);
            return { failed: { step: step.run, tail: `${missing}がない。入れ方: ${TOOLS[missing].install}`, hint: step.hint }, ran };
        }
        log(`\n$ (${step.cwd ?? job.dir}) ${step.run}\n`);
        const { status, out } = await runCommand(step.run, { cwd, env: { ...env, ...step.env }, log });
        if (status !== 0) {
            return { failed: { step: step.run, tail: out.trimEnd().split('\n').slice(-40).join('\n'), hint: step.hint }, ran };
        }
        ran.push({ step: step.run, does: step.does });
    }
    return { failed: undefined, ran };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [command, ...args] = process.argv.slice(2);
    if (command === 'run' && args.length === 1) {
        const started = Date.now();
        const { failed } = await runJob(args[0]);
        if (failed) {
            for (const line of errorLines(failed, { ci: process.env.CI === 'true' })) console.error(line);
            process.exit(1);
        }
        console.log(`\n${args[0]}: passed in ${Math.round((Date.now() - started) / 1000)} s`);
    } else if (command === 'jobs') {
        console.log(jobsFor(args).join('\n'));
    } else if (command === 'log' && args.length === 0) {
        console.log(logFileFor());
    } else {
        console.error('usage: node scripts/checks.mjs run <job> | jobs <file>... | log');
        process.exit(2);
    }
}
