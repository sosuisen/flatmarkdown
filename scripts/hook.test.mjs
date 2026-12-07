// Tests of the hook before a pull request (.claude/hooks/verify-before-pr.mjs). Each test builds
// a small repository with a remote, a checkout on main where the hook runs, and a branch. The
// list of checks there is a stub that writes the jobs it runs to a file.
// Adapted from scripts/hook.test.mjs of peta-journal.
//
// The hook must use the newer of main and the branch, for every file of the checks.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ROOT } from './checks.mjs';
import { tempFolder } from './temp-folder.mjs';

const HOOK = '.claude/hooks/verify-before-pr.mjs';

// The real list of checks, for what the stubs take from it
const CHECKS = JSON.stringify(pathToFileURL(join(ROOT, 'scripts', 'checks.mjs')).href);

// A list of checks with one job per entry of `jobs`. Each run appends the name of the job to RAN,
// and runs one test. The lines of the answer come from the real list of checks
const stub = jobs => `import { appendFileSync } from 'node:fs';
export { reportOf } from ${CHECKS};
export const JOBS = ${JSON.stringify(Object.fromEntries(jobs.map(j => [j, { dir: '.' }])))};
export const jobsFor = () => Object.keys(JOBS);
export const logFileFor = () => process.env.RAN + '.log';
export function runJob(name) {
  appendFileSync(process.env.RAN, name + '\\n');
  return { ran: [{ step: 'test', does: 'test' }] };
}
`;

function git(cwd, ...args) {
    return execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
}

function write(dir, path, text) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
}

// The name on GitHub of the repository of the tests
const NAME = 'o/r';

// A clone of `remote` that knows it by its name on GitHub, as a real checkout does: git takes the
// URL of GitHub to the folder of the remote
function clone(remote, dir, name = NAME) {
    git(dirname(dir), 'clone', '-q', remote, dir);
    const url = `https://github.com/${name}.git`;
    git(dir, 'config', `url.${remote}.insteadOf`, url);
    git(dir, 'remote', 'set-url', 'origin', url);
}

// A remote with main, a checkout of main (where Claude Code started) and a branch of it
function repository() {
    const tmp = tempFolder('flatmarkdown-hook-');
    const remote = join(tmp, 'remote.git');
    const main = join(tmp, 'main');
    const branch = join(tmp, 'branch');
    git(tmp, 'init', '-q', '--bare', '-b', 'main', remote);
    clone(remote, main);
    git(main, 'checkout', '-q', '-b', 'main');
    write(main, HOOK, readFileSync(join(ROOT, HOOK), 'utf8'));
    write(main, 'scripts/checks.mjs', stub(['old']));
    write(main, 'app.txt', 'one\n');
    commit(main, 'start');
    git(main, 'push', '-q', 'origin', 'main');
    clone(remote, branch);
    git(branch, 'checkout', '-q', '-b', 'feature');
    write(branch, 'app.txt', 'two\n');
    commit(branch, 'change the app');
    return { tmp, main, branch, ran: join(tmp, 'ran.txt') };
}

function commit(dir, message) {
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', message);
}

// Runs the hook of main for `command` in the branch, or in `cwd`. Returns the answer of the hook
function runHook({ main, branch, ran }, command = 'gh pr create', cwd = branch) {
    const r = spawnSync(process.execPath, [join(main, HOOK)], {
        input: JSON.stringify({ tool_input: { command }, cwd }),
        encoding: 'utf8',
        env: { ...process.env, RAN: ran, FLATMARKDOWN_VERIFY_HANDED: '' },
    });
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : {};
    return { ...out, ran: existsSync(ran) ? readFileSync(ran, 'utf8').split('\n').filter(Boolean) : [] };
}

// The hook answers only when it ran: a command it lets pass gets no answer at all
const answered = (repo, command, cwd) => Object.keys(runHook(repo, command, cwd)).some(k => k !== 'ran');

// フックは、PRを作るコマンドの前にだけ動く。PRの一覧や1つのPRを読むGETや、PRを作らないほかのPOSTやPATCHでは動かない。
test('the hook runs before a command that makes a pull request, and not before one that reads them or makes none', () => {
    const repo = repository();
    const makes = [
        'gh pr create --base main',
        'gh api -X POST repos/o/r/pulls -f title=x',
        'gh api repos/o/r/pulls -f title=x -F "body=@pr.md"',
        'gh api --method=post "repos/o/r/pulls" --input body.json',
        'git push && gh api repos/o/r/pulls -f title=x',
    ];
    const reads = [
        'gh api "repos/o/r/pulls?head=o:b&state=all" --jq .',
        'gh api repos/o/r/pulls',
        'gh api -X GET repos/o/r/pulls -f state=all',
        'gh api repos/o/r/pulls/12 -f state=closed -X PATCH',
        'gh api -X POST repos/o/r/issues/12/assignees -f "assignees[]=me"',
        'gh pr list --head b',
        'gh api "repos/o/r/pulls" --jq . && gh api -X POST repos/o/r/issues/1/comments -f body=x',
    ];
    for (const command of reads) assert.equal(answered(repo, command), false, command);
    for (const command of makes) assert.equal(answered(repo, command), true, command);
});

// フックは、PRを作る言葉が、引用符やヒアドキュメントの中の文字や、ほかのコマンドの引数にあるだけでは動かない。PRを作るghのコマンドを実行するときは、前に何が付いていても動く。
test('the hook runs only when a command runs gh to make a pull request, not when the words are only text', () => {
    const repo = repository();
    const makes = [
        'cd x && gh pr create --title t',
        'GH_TOKEN=abc gh pr create --base main',
        'git push -q origin b 2>&1 | tail -1; gh pr create --assignee me --body-file pr.md 2>&1 | tail -15',
        'gh pr create --title "fix: a; b" --body-file pr.md',
        'git log -1\ngh pr create --fill',
        'TITLE="a b" gh pr create --title "$TITLE"',
        'echo "made $(gh pr create --fill)"',
        "cat > pr.md <<'E'\nbody\nE\ngh pr create --body-file pr.md",
    ];
    const texts = [
        'git commit -m "docs: hand gh pr create to a subagent"',
        "grep -n 'gh pr create' .claude/hooks/verify-before-pr.mjs",
        "cat > body.md <<'E'\nthe hook runs before gh pr create\nE\ngh issue create --body-file body.md",
        'cat > body.md <<E\nor a POST through gh api -X POST repos/o/r/pulls -f title=x\nE',
        'echo "gh api -X POST repos/o/r/pulls -f title=x"',
        "git commit -m 'why the hook stops gh pr create' && git push",
        'cat <<-E\n\tgh pr create\n\tE',
        'echo \\"gh pr create\\" is a text',
    ];
    for (const command of texts) assert.equal(answered(repo, command), false, command);
    for (const command of makes) assert.equal(answered(repo, command), true, command);
});

// フックは、ほかのリポジトリへPRを作るコマンドでは動かない。向かう先は、-Rや--repo、GH_REPO、gh apiの道で名を挙げたリポジトリか、ghが動くフォルダーのリポジトリである。
test('the hook does not run before a command that makes a pull request in another repository', () => {
    const repo = repository();
    const site = join(repo.tmp, 'site');
    git(repo.tmp, 'init', '-q', '--bare', '-b', 'main', join(repo.tmp, 'site.git'));
    clone(join(repo.tmp, 'site.git'), site, 'o/site');
    write(site, 'index.md', 'a page\n');
    commit(site, 'start');
    const notAGitFolder = join(repo.tmp, 'notes');
    mkdirSync(notAGitFolder);

    const others = [
        'gh pr create -R o/site --fill',
        'gh pr create --repo=github.com/o/site --fill',
        'GH_REPO=o/site gh pr create --fill',
        'gh api -X POST repos/o/site/pulls -f title=x',
        `cd "${site}" && gh pr create --fill`,
    ];
    const ours = ['gh pr create -R o/r --fill', 'gh pr create --repo O/R --fill', 'gh api -X POST repos/{owner}/{repo}/pulls -f title=x'];
    for (const command of others) assert.equal(answered(repo, command), false, command);
    assert.equal(answered(repo, 'gh pr create --fill', site), false, 'in the clone of another repository');
    assert.equal(answered(repo, 'gh pr create --fill', notAGitFolder), false, 'in a folder of no repository');
    for (const command of ours) assert.equal(answered(repo, command), true, command);
    assert.equal(answered(repo, `cd "${site}" && cd "${repo.branch}" && gh pr create --fill`, site), true, 'back in this repository');
});

// フックは、PRを作るコマンドがcdした先のチェックアウトを検証する。セッションの作業フォルダーではない。
test('the hook checks the checkout that the command goes to before it makes the pull request', () => {
    const repo = repository();
    write(repo.branch, 'scripts/checks.mjs', stub(['old', 'added']));
    commit(repo.branch, 'add a job');

    const answer = runHook(repo, `cd "${repo.branch}" && gh pr create --fill`, repo.main);
    assert.equal(answer.permissionDecision, undefined);
    assert.deepEqual(answer.ran, ['old', 'added']);
});

// mainが検証のファイルをあとで変えたら、ブランチに取り込むまでPRを止める。
test('the hook stops when main has newer checks', () => {
    const repo = repository();
    write(repo.main, 'scripts/checks.mjs', stub(['old', 'new']));
    commit(repo.main, 'add a job');
    git(repo.main, 'push', '-q', 'origin', 'main');

    const answer = runHook(repo);
    assert.equal(answer.permissionDecision, 'deny');
    assert.match(answer.permissionDecisionReason, /mainを取り込んで/);
    assert.deepEqual(answer.ran, []);

    git(repo.branch, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main');
    assert.deepEqual(runHook(repo).ran, ['old', 'new']);
});

// ブランチが足したジョブは、そのPRの前に回る。
test('the hook runs the jobs that the branch adds', () => {
    const repo = repository();
    write(repo.branch, 'scripts/checks.mjs', stub(['old', 'added']));
    commit(repo.branch, 'add a job');

    const answer = runHook(repo);
    assert.equal(answer.permissionDecision, undefined);
    assert.deepEqual(answer.ran, ['old', 'added']);
});

// ブランチがフックを変えたら、ブランチのフックが回る。
test('the hook of the branch runs when the branch changed it', () => {
    const repo = repository();
    const hook = readFileSync(join(repo.branch, HOOK), 'utf8');
    const marked = hook.replace(
        "const input = JSON.parse(readFileSync(0, 'utf8'));",
        "const input = JSON.parse(readFileSync(0, 'utf8'));\nappendFileSync(process.env.RAN, 'branch hook\\n');",
    );
    assert.notEqual(marked, hook);
    write(repo.branch, HOOK, marked);
    commit(repo.branch, 'change the hook');

    assert.deepEqual(runHook(repo).ran, ['branch hook', 'old']);
});

// mainをpullしていないフックは、PRを止める。
test('the hook stops when its checkout is behind main', () => {
    const repo = repository();
    const other = join(repo.tmp, 'other');
    git(repo.tmp, 'clone', '-q', join(repo.tmp, 'remote.git'), other);
    appendFileSync(join(other, HOOK), '// a newer hook\n');
    commit(other, 'change the hook');
    git(other, 'push', '-q', 'origin', 'main');

    const answer = runHook(repo);
    assert.equal(answer.permissionDecision, 'deny');
    assert.match(answer.permissionDecisionReason, /pull/);
});

// 動いているフックがmainと違えば、起動したあとにディスクのファイルがmainと同じになっても、PRを止める。
test('the hook stops when it started from a file older than main, even if the file is pulled while it runs', () => {
    const repo = repository();
    const onMain = readFileSync(join(repo.main, HOOK), 'utf8');
    // The running hook is older than main, and a pull puts the hook of main on disk right after it
    // starts. A function gives the text as it is: in a string, `$` and the mark after it would be
    // read as a pattern of the replacement
    const older = onMain.replace(
        "const input = JSON.parse(readFileSync(0, 'utf8'));",
        () => `const input = JSON.parse(readFileSync(0, 'utf8'));\nwriteFileSync(fileURLToPath(import.meta.url), ${JSON.stringify(onMain)});`,
    );
    assert.notEqual(older, onMain);
    write(repo.main, HOOK, older);

    const answer = runHook(repo);
    assert.equal(answer.permissionDecision, 'deny');
    assert.match(answer.permissionDecisionReason, /pull/);
    assert.deepEqual(answer.ran, []);
});

// 作業ツリーにコミットしていない変更があれば、PRを止める。検証は、PRに入るコミットに対して行うためである。
test('the hook stops when the working tree has changes that are not committed', () => {
    const repo = repository();
    write(repo.branch, 'app.txt', 'three\n');

    const answer = runHook(repo);
    assert.equal(answer.permissionDecision, 'deny');
    assert.match(answer.permissionDecisionReason, /コミットしてください/);
    assert.deepEqual(answer.ran, []);
});

// 回すジョブがなければ（docs/だけの変更）、フックは何も回さず、何も答えない。
test('the hook runs nothing and says nothing when the changes pick no job', () => {
    const repo = repository();
    write(repo.branch, 'scripts/checks.mjs', stub(['old']).replace('export const jobsFor = () => Object.keys(JOBS);', 'export const jobsFor = () => [];'));
    commit(repo.branch, 'pick no job');

    assert.deepEqual(runHook(repo), { ran: [] });
});

// ジョブがすべて通れば、PRを止めず、ジョブごとに、回した段の数と種類を1行で知らせる。
test('the hook tells in one line that a job passed, with the steps it ran', () => {
    const repo = repository();

    const answer = runHook(repo);
    assert.equal(answer.permissionDecision, undefined, answer.permissionDecisionReason);
    assert.deepEqual(
        answer.additionalContext.split('\n').filter(line => line.startsWith('old: ')),
        ['old: 通りました。1段（テスト1）を回しました。'],
    );
});

// ジョブが落ちたら、PRを止め、落ちた段と、その出力の終わりと、ログの場所を知らせる。
test('the hook stops the pull request when a job fails, with the step, the end of its output, and the log', () => {
    const repo = repository();
    write(
        repo.branch,
        'scripts/checks.mjs',
        `export const JOBS = { rust: { dir: '.' } };
export const jobsFor = () => ['rust'];
export const logFileFor = () => process.env.RAN + '.log';
export const runJob = () => ({ failed: { step: 'cargo test', tail: 'test result: FAILED' }, ran: [] });
`,
    );
    commit(repo.branch, 'a failing job');

    const answer = runHook(repo);
    assert.equal(answer.permissionDecision, 'deny');
    assert.match(answer.permissionDecisionReason, /rust/);
    assert.match(answer.permissionDecisionReason, /cargo test/);
    assert.match(answer.permissionDecisionReason, /test result: FAILED/);
    assert.ok(answer.permissionDecisionReason.includes(`${repo.ran}.log`));
});

// 同じコミットで通ったジョブは、もう一度は回さない。答えは、前の回と同じである。
test('the hook does not run again a job that passed on the same commit', () => {
    const repo = repository();

    const first = runHook(repo);
    const second = runHook(repo);
    assert.deepEqual(second.ran, ['old']);
    assert.equal(second.additionalContext, first.additionalContext);
});

// 検証の途中で例外が出たら、PRを止める。落ちたフックを、Claude Codeは止める答えとして扱わないため。
test('the hook stops the pull request when a check throws', () => {
    const repo = repository();
    write(
        repo.branch,
        'scripts/checks.mjs',
        `export const JOBS = { broken: { dir: '.' } };
export const jobsFor = () => ['broken'];
export const logFileFor = () => process.env.RAN + '.log';
export async function runJob() {
  throw new Error('the check broke');
}
`,
    );
    commit(repo.branch, 'break the checks');

    const answer = runHook(repo);
    assert.equal(answer.permissionDecision, 'deny');
    assert.match(answer.permissionDecisionReason, /the check broke/);
});

// 形の違う結果は、通ったことにしない。印も残さないので、次に同じコミットで回し直せる。
test('the hook stops and leaves no mark when a check answers in another shape', () => {
    const repo = repository();
    write(
        repo.branch,
        'scripts/checks.mjs',
        `export const JOBS = { odd: { dir: '.' } };
export const jobsFor = () => ['odd'];
export const logFileFor = () => process.env.RAN + '.log';
export const runJob = () => ({ remote: [] });
`,
    );
    commit(repo.branch, 'answer in another shape');

    const answer = runHook(repo);
    assert.equal(answer.permissionDecision, 'deny');
    const head = git(repo.branch, 'rev-parse', 'HEAD');
    assert.equal(existsSync(join(repo.tmp, `odd-${head}`)), false);
});
