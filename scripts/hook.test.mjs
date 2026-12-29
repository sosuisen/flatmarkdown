// Tests of the hook before a pull request (.claude/hooks/verify-before-pr.mjs). Each test builds
// a small repository with a remote, a checkout on main where the hook runs, and a branch. The
// list of checks there is a stub that writes the jobs it runs to a file.
// Adapted from scripts/hook.test.mjs of peta-journal.
//
// The hook must use the newer of main and the branch, for every file of the checks.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ROOT } from './checks.mjs';
import { tempFolder } from './temp-folder.mjs';

const HOOK = '.claude/hooks/verify-before-pr.mjs';

// The real list of checks, for what the stubs take from it
const CHECKS = JSON.stringify(pathToFileURL(join(ROOT, 'scripts', 'checks.mjs')).href);

// A list of checks with one job per entry of `jobs`. Each run appends the name of the job to RAN,
// and runs one test. No changed file picks no job, as the real list does: a base read wrong makes
// the diff empty, and the jobs do not run. The lines of the answer come from the real list of checks
const stub = jobs => `import { appendFileSync } from 'node:fs';
export { reportOf } from ${CHECKS};
export const JOBS = ${JSON.stringify(Object.fromEntries(jobs.map(j => [j, { dir: '.' }])))};
export const jobsFor = files => (files.length > 0 ? Object.keys(JOBS) : []);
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
    git(branch, 'push', '-q', '-u', 'origin', 'feature');
    return { tmp, main, branch, ran: join(tmp, 'ran.txt') };
}

// Commits every change, and pushes it when the branch has an upstream: the hook checks what the
// pull request gets, which is what was pushed
function commit(dir, message) {
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', message);
    try {
        git(dir, 'rev-parse', '-q', '--verify', '@{u}');
    } catch {
        return;
    }
    git(dir, 'push', '-q');
}

// Runs the hook of main for `command` in the branch, or in `cwd`. Returns how the process ended
function runHookProcess({ main, branch, ran }, command, cwd = branch, { input, env = {} } = {}) {
    return spawnSync(process.execPath, [join(main, HOOK)], {
        input: input ?? JSON.stringify({ tool_input: { command }, cwd }),
        encoding: 'utf8',
        env: { ...process.env, RAN: ran, FLATMARKDOWN_VERIFY_HANDED: '', GH_REPO: '', ...env },
        timeout: 60000,
    });
}

// Runs the hook of main for `command` in the branch, or in `cwd`. Returns the answer of the hook
function runHook(repo, command = 'gh pr create', cwd = repo.branch, options = {}) {
    const { ran } = repo;
    const r = runHookProcess(repo, command, cwd, options);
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
    // A command that is let pass is let pass on a tree with changes too: the hook would stop it there
    write(repo.branch, 'app.txt', 'not committed\n');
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
    git(repo.branch, 'push', '-q');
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
        "const given = readInput(readFileSync(0, 'utf8'), read);",
        "const given = readInput(readFileSync(0, 'utf8'), read);\nappendFileSync(process.env.RAN, 'branch hook\\n');",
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
        "const given = readInput(readFileSync(0, 'utf8'), read);",
        () => `const given = readInput(readFileSync(0, 'utf8'), read);\nwriteFileSync(fileURLToPath(import.meta.url), ${JSON.stringify(onMain)});`,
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
    write(repo.branch, 'scripts/checks.mjs', stub(['old']).replace('export const jobsFor = files => (files.length > 0 ? Object.keys(JOBS) : []);', 'export const jobsFor = () => [];'));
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

// ghの書き方を変えても、PRを作るコマンドの前には動く。大域フラグ、`pr new`、前に付く語（command、env、time、nohup、timeout、sudo、exec、!）、パスや`\`や引用符で書いたgh、`{ }`やif、バッククォート、行の継続、コメントのあとの行、GraphQLのcreatePullRequest、くっついたフィールド（#88の見直し）。
test('the hook runs before every way of writing gh that makes a pull request', () => {
    const repo = repository();
    const makes = [
        'gh -R o/r pr create --fill',
        'gh --repo o/r pr create --fill',
        'gh --repo=o/r pr create --fill',
        'gh pr new --fill',
        'gh pr -R o/r create --fill',
        'command gh pr create --fill',
        'env X=1 gh pr create --fill',
        'env -u GH_TOKEN GH_PROMPT_DISABLED=1 gh pr create --fill',
        '/usr/bin/gh pr create --fill',
        'gh.exe pr create --fill',
        '\\gh pr create --fill',
        '"gh" pr create --fill',
        "'gh' 'pr' 'create' --fill",
        'g"h" p\'r\' cre\\ate --fill',
        'time gh pr create --fill',
        'time -p gh pr create --fill',
        'nohup gh pr create --fill',
        'timeout 60 gh pr create --fill',
        'timeout -s KILL 5m gh pr create --fill',
        'sudo gh pr create --fill',
        'sudo -u me gh pr create --fill',
        'exec gh pr create --fill',
        '! gh pr create --fill',
        'nice -n 5 gh pr create --fill',
        '{ gh pr create --fill; }',
        'if true; then gh pr create --fill; fi',
        'while false; do :; done; until true; do :; done && gh pr create --fill',
        'f() { gh pr create --fill; }; f',
        'echo `gh pr create --fill`',
        'x=`gh pr create --fill`',
        'echo "made `gh pr create --fill`"',
        'x=$(gh pr create --fill)',
        '(gh pr create --fill)',
        'git push & gh pr create --fill',
        'true | gh pr create --fill',
        'true || gh pr create --fill',
        'gh  pr\tcreate --fill',
        'gh pr \\\ncreate --fill',
        'gh \\\n  pr \\\n  create \\\n  --fill',
        "echo hi # it's here\ngh pr create --fill",
        'echo hi #\ngh pr create --fill',
        'GH_REPO=o/r gh pr create --fill',
        "gh api graphql -f query='mutation { createPullRequest(input: {}) { clientMutationId } }'",
        'gh api graphql -F query=@create.graphql -f x=createPullRequest',
        'gh api repos/o/r/pulls -fhead=feature',
        'gh api repos/o/r/pulls/ -f head=feature',
        'gh api /repos/o/r/pulls -f head=feature',
        'gh api -XPOST repos/o/r/pulls --input body.json',
        'gh api --method POST repos/o/r/pulls --input body.json',
        'gh api repos/o/r/pulls --field head=feature',
        'gh api repos/o/r/pulls --raw-field=head=feature',
        'gh -R o/r api repos/o/r/pulls -f head=feature',
        // Found while looking for more ways through
        'cat <(gh pr create --fill)',
        '& "C:\\Program Files\\GitHub CLI\\gh.exe" pr create --fill',
        'sudo -- gh pr create --fill',
        'exec -a name gh pr create --fill',
        'TIMEFORMAT=%R time gh pr create --fill',
        'nohup gh pr create --fill &',
        'gh pr create --fill\n\n',
        'gh p\\r cr"ea"te --fill',
        "gh pr create --title 'it''s' --fill",
        'gh api repos/o/r/pulls -X POST -F head=feature -F base=main',
        // The second review of #88
        "echo $'it\\'s' ; gh pr create --fill",
        "echo $'a\\\\' ; gh pr create --fill",
        'cat <<E\n$(gh pr create --fill)\nE',
        'cat <<E\nmade `gh pr create --fill`\nE',
        "echo \"$(cat <<'E'\n(x\nE\n)\"; gh pr create --fill",
        'echo $((1<<2))\ngh pr create --fill',
        'echo "$(echo "(")" && gh pr create --fill',
        // The third review of #88: the help is not told from a value of a flag, so it is checked too
        'gh pr create --help',
        'gh pr create -h',
        'gh pr create --title "-h"',
        'gh pr create --body -h',
        'gh pr create --title --help',
        'gh pr create -t x -b -h',
        // gh named by a substitution
        '`which gh` pr create --fill',
        '`which gh` pr new',
        '$(which gh) pr create --fill',
        '{ `which gh` pr create --fill; }',
        // The fourth review of #88: `<<` of arithmetic is no here-document
        '(( y = 1 << 2 ))\ngh pr create --fill',
        'x=$[ 1 << 2 ]\ngh pr create --fill',
        'echo $(( 1 << 2 ))\ngh pr create --fill',
        'echo "$(echo $((1)) )" && gh pr create --fill',
        '(( y = 1 << 2 ))\ngh pr create --fill\n2',
        'x=$[ 1 << 2 ]\ngh pr create --fill\n2',
        // A here-document with no line of its end word runs to the end, and the hook takes the side
        // of running the checks when the words of a pull request are in it
        'cat << 2\ngh pr create --fill',
    ];
    for (const command of makes) assert.equal(answered(repo, command), true, command);
});

// ghの外のプログラムに渡したり、変数やエイリアスで呼んだりする形は、中身を見分けきれない。PRを作る言葉があれば、回す側に倒す（#88の見直し）。
test('the hook runs when gh may make a pull request in a form it cannot read through', () => {
    const repo = repository();
    const maybe = [
        'bash -c "gh pr create --fill"',
        "sh -c 'gh pr create --fill'",
        'zsh -c "gh pr new"',
        'pwsh -Command "gh pr create --fill"',
        'eval "gh pr create --fill"',
        'c="gh pr create --fill"; $c',
        'c="gh pr create --fill"; ${c}',
        'echo create | xargs gh pr',
        'xargs -n1 gh pr create < list.txt',
        "bash <<'E'\ngh pr create --fill\nE",
        'sudo -E -u me env A=1 nice gh pr create --fill',
        // Found while looking for more ways through
        'find . -maxdepth 0 -exec gh pr create --fill \\;',
        'env -S "gh pr create --fill"',
        'cmd /c gh pr create --fill',
        'watch -n 5 gh pr create --fill',
        'xargs -I{} gh pr create --head {} < heads.txt',
        "$'gh' pr create --fill",
        'ssh build-host gh pr create --fill',
        // The second review of #88: what a program that the hook cannot read runs may come from a
        // variable or a here-document, and a control letter may hide a word
        'c="gh pr create --fill"; bash -c "$c"',
        'c="gh pr create --fill"; eval "$c"',
        "bash -c \"$(cat <<'E'\ngh pr create --fill\nE\n)\"",
        "bash -s <<'E' && echo done\ngh pr new\nE",
        'gh\u0000 pr create --fill',
        'g\u0001h pr create --fill',
    ];
    for (const command of maybe) assert.equal(answered(repo, command), true, command);
});

// PRを作る言葉が、書いただけの文字（引用符、ヒアドキュメント、コメント、ほかのghのコマンド）にあるだけなら、今までどおり動かない。
test('the hook still does not run when the words are only written, not run', () => {
    const repo = repository();
    const texts = [
        'gh pr list --search "pr create"',
        'gh pr view 12 # then gh pr create',
        '# gh pr create\ngit status',
        'git log --oneline # gh pr create later',
        'gh issue create --title "gh pr create fails" --body x',
        'gh api repos/o/r/issues -f title="gh pr create"',
        'gh api repos/o/r/pulls/12/comments -f body=x',
        'gh api repos/o/r/pulls/12/reviews -f event=APPROVE',
        "gh api graphql -f query='query { viewer { login } }'",
        'gh pr checkout 12',
        'gh pr edit 12 --title "pr create"',
        'gh help pr create',
        'echo "x" | grep "gh pr create"',
        'cat <<E > notes.md\nrun bash -c "gh pr create" by hand\nE',
        'gh',
        // The second review of #88: a message of a commit, made by a here-document in `$(...)`
        "git commit -m \"$(cat <<'EOF'\nfix: the hook\n\ngh pr create is read now\nEOF\n)\"",
        "git commit -m \"$(cat <<'EOF'\nfix: the hook\n\nnow `gh pr new` is read\nEOF\n)\"",
        "git commit -m \"$(cat <<'EOF'\nfix: the hook\n\n(a paren, then gh pr create\nEOF\n)\" && git push",
        "cat <<'E'\n$(gh pr create --fill)\nE",
        // Words in a comment after a program that the hook cannot read
        'for f in *.md; do bash -c "wc -l $f"; done # see pr new',
        'bash scripts/x.sh # before gh pr create',
        "bash -c 'echo hi' && git log --grep 'gh pr create'",
        "echo $'gh pr create'",
        // The third review of #88: a line of a text of many lines, with a substitution in it
        'git commit -m "$(cat <<EOF\nfix: x\n\ngh pr create in $(echo body)\nEOF\n)"',
        'git commit -m "fix: x\n\nrun gh pr create after $(date)"',
        'echo "a\nsudo gh pr create $(x)"',
        "echo 'a\ngh pr create' `date`",
        // The fourth review of #88: words after a substitution that is no name of a command
        'echo "$(git rev-parse HEAD) pr create"',
        'echo $(date) pr create',
        'echo `date` pr new',
        // The help of gh api, which names no path
        'gh api --help',
        // The commands and the help topics of gh 2.46 that make no pull request
        'gh cs list',
        'gh rs list',
        'gh extensions list',
        'gh actions',
        'gh environment',
        'gh exit-codes',
        'gh formatting',
        'gh mintty',
        'gh reference',
        // A word that gh does not know is an alias or an extension, which the hook does not read
        // (DEVELOPMENT.md)
        'gh my-alias --fill',
        'gh prc',
    ];
    // A command that is let pass is let pass on a tree with changes too: the hook would stop it there
    write(repo.branch, 'app.txt', 'not committed\n');
    for (const command of texts) assert.equal(answered(repo, command), false, command);
});

// 長いコマンドも、すぐに読み終える。部分ごとに、コマンド全体を読み直さない（#88の2回目の見直し）。
test('the hook reads a long command at once', () => {
    const repo = repository();
    for (const command of ['bash;'.repeat(60000), 'echo "$(bash)";'.repeat(20000), `${'echo x; '.repeat(30000)}gh pr list`]) {
        const started = Date.now();
        assert.equal(answered(repo, command), false, command.slice(0, 40));
        assert.ok(Date.now() - started < 2000, `${command.slice(0, 20)}: ${Date.now() - started} ms`);
    }
});

// フックが落ちても、終わらなくても、PRは通らない。どの道で終わっても、終了コードは0（答えを出した）か2（止める）である。Claude Codeは、そのほかの終了コードを、止めない誤りとして扱うため（#88の見直し）。
test('the hook stops the pull request when its input is not json, or when a check never ends', () => {
    const repo = repository();
    const broken = runHookProcess(repo, undefined, undefined, { input: 'not json' });
    assert.equal(broken.status, 2, broken.stdout);

    // A promise that never settles ends the process with nothing left to run
    write(
        repo.branch,
        'scripts/checks.mjs',
        `export const JOBS = { stuck: { dir: '.' } };
export const jobsFor = () => ['stuck'];
export const logFileFor = () => process.env.RAN + '.log';
export const runJob = () => new Promise(() => {});
`,
    );
    commit(repo.branch, 'a check that never ends');
    const stuck = runHookProcess(repo, 'gh pr create');
    assert.equal(stuck.status, 2, stuck.stdout);
    assert.match(stuck.stderr, /PR/);
});

// The functions of the hook of this checkout, loaded without running it
const hook = () => import(`${pathToFileURL(join(ROOT, HOOK)).href}?module`);

// コマンドを読めないときに止めるかを決める「語としてのgh」は、パスや.exeの付いた形、大文字、引用符や`\`で崩した形も、ghとして見る。迷う形は止める側に倒す。ほかの語の一部（ghost、high、--weight）は、ghとして見ない（#92）。
test('the word gh is found with a folder, .exe, capitals, or quotes and backslashes in it, and not inside another word', async () => {
    const { namesGh } = await hook();
    const named = [
        'gh pr create',
        'git push && gh pr list',
        '/usr/bin/gh pr create',
        'gh.exe pr create',
        'C:\\bin\\gh.exe pr create',
        'GH pr create',
        '"gh" pr create',
        '\\gh pr create',
        'g"h" pr create',
        "g'h' pr create",
        'g\\h pr create',
        'echo x;gh',
        // A line continued with a backslash, as the shell joins it
        'g\\\nh pr create',
        'g\\\r\nh pr create',
        // PowerShell does not join the lines: gh on the next line runs
        'Set-Location C:\\work\\flatmarkdown\\\ngh pr create --fill',
        'cd C:\\src\\\r\ngh pr create',
    ];
    const notNamed = ['', 'git status', 'ghost', 'echo high', 'cargo run -- --weight 2', 'sigh-gh', 'gh-x', 'gh_x'];
    for (const command of named) assert.equal(namesGh(command), true, command);
    for (const command of notNamed) assert.equal(namesGh(command), false, command);
});

// Runs the hook of this checkout as a process on `input`. `read`, the text of a function, takes the
// place of its reader of the command when it is given
function runMain(input, read) {
    const url = JSON.stringify(`${pathToFileURL(join(ROOT, HOOK)).href}?module`);
    const script = `const { main } = await import(${url}); await main(${read ? `{ read: ${read} }` : ''});`;
    return spawnSync(process.execPath, ['--input-type=module', '-e', script], { input, encoding: 'utf8', timeout: 60000 });
}

// コマンドを読む部分が例外を出したときは、コマンドに語としてのghがあれば止め（終了コード2）、なければ何も答えずに通す（終了コード0）。読み方の不具合で、PRと関係のないコマンドまで、すべてのセッションで止めないためである。PRを作るにはghが要る。コマンドの文字が取れない（JSONでない、commandがない、文字列でない）ときは、止める（開発者が決めた、2026-12-08、#92）。
test('when the reader throws, the hook stops a command with the word gh and lets any other pass, and it stops when it has no command to look at', () => {
    const throws = "() => { throw new Error('the reader broke'); }";
    const of = command => JSON.stringify({ tool_input: { command }, cwd: ROOT });
    for (const command of ['git status', 'cat ghost.txt | grep --high']) {
        const r = runMain(of(command), throws);
        assert.equal(r.status, 0, `${command}: ${r.stderr}`);
        assert.equal(r.stdout.trim(), '', command);
    }
    for (const command of ['gh pr list', '/usr/bin/g"h" pr create']) {
        const r = runMain(of(command), throws);
        assert.equal(r.status, 2, `${command}: ${r.stdout}`);
        assert.match(r.stderr, /the reader broke/, command);
    }
    // The hook as Claude Code runs it
    for (const input of ['not json', '{"tool_input": {"command": "git status"', 'null', JSON.stringify({ tool_input: {} }), of(['git', 'status'])]) {
        const r = spawnSync(process.execPath, [join(ROOT, HOOK)], { input, encoding: 'utf8', timeout: 60000 });
        assert.equal(r.status, 2, `${input}: ${r.stdout}`);
    }
});

// 止めたときの文は、読む部分の例外か、コマンドの文字が取れないかで分ける。取れないときは、ghを外しても通らないので、ghのない形で打つようには言わず、フックへの入力に何がなかったかと、直し方を言う（PR #95の見直し）。
test('the hook tells why it stops: a command with gh that it cannot read, or no command to look at', () => {
    const throws = "() => { throw new Error('the reader broke'); }";
    const unread = runMain(JSON.stringify({ tool_input: { command: 'gh pr list' }, cwd: ROOT }), throws);
    assert.equal(unread.status, 2, unread.stdout);
    assert.match(unread.stderr, /ghのない形/);
    assert.doesNotMatch(unread.stderr, /コマンドの文字がありません/);

    const none = spawnSync(process.execPath, [join(ROOT, HOOK)], { input: JSON.stringify({ tool_input: {} }), encoding: 'utf8', timeout: 60000 });
    assert.equal(none.status, 2, none.stdout);
    assert.match(none.stderr, /コマンドの文字がありません/);
    assert.match(none.stderr, /DEVELOPMENT\.md/);
    assert.doesNotMatch(none.stderr, /ghのない形/);
});

// 回り続けるジョブは、フックの持ち時間（設定の時間切れより短い）で止め、PRを止める。古いClaude Codeは、設定の`onFailure`を読まないため。
test('the hook stops the pull request when a check runs past its deadline', () => {
    const repo = repository();
    write(
        repo.branch,
        'scripts/checks.mjs',
        `export const JOBS = { slow: { dir: '.' } };
export const jobsFor = () => ['slow'];
export const logFileFor = () => process.env.RAN + '.log';
export const runJob = () => new Promise(() => setInterval(() => {}, 1000));
`,
    );
    commit(repo.branch, 'a check that runs on');
    const started = Date.now();
    const answer = runHook(repo, 'gh pr create', repo.branch, { env: { FLATMARKDOWN_VERIFY_DEADLINE: '1' } });
    assert.equal(answer.permissionDecision, 'deny');
    assert.match(answer.permissionDecisionReason, /時間/);
    // A deadline of one second, and a few seconds of git around it
    assert.ok(Date.now() - started < 8000, `${Date.now() - started} ms`);
});

// The marks and the log of the runs before, so that the next run of the hook runs the jobs again
function forget(repo) {
    rmSync(repo.ran, { force: true });
    rmSync(`${repo.ran}.log`, { force: true });
    for (const mark of readdirSync(repo.tmp).filter(name => name.startsWith('old-'))) rmSync(join(repo.tmp, mark));
}

// 土台は、PRを作るコマンドの`--base`と`-B`からだけ読む。ほかのコマンドの`-B`や、本文の中の`--base`は読まない（#88の見直し）。
test('the hook reads the base only from the command that makes the pull request', () => {
    const repo = repository();
    const onMain = [
        'git checkout -B feature && gh pr create --fill',
        'gh pr create --title t --body "use --base feature next time"',
        "gh pr create --body-file - <<'E'\nmerge into --base feature\nE",
        'gh pr create --base main --fill',
        'gh pr create -B main --fill',
        'gh pr create --base=main --fill',
        'gh api repos/o/r/pulls -f head=feature -f base=main',
    ];
    for (const command of onMain) {
        forget(repo);
        assert.deepEqual(runHook(repo, command).ran, ['old'], command);
    }
    // The base named in the command: the diff from it is empty, so no job runs
    git(repo.branch, 'push', '-q', 'origin', 'feature:other');
    forget(repo);
    assert.deepEqual(runHook(repo, 'gh pr create --base other --fill').ran, []);
});

// `--head`や`-H`で、今のブランチと違うブランチを挙げたら、PRを止める。検証するのは、このチェックアウトのコミットだけだからである（#88の見直し）。
test('the hook stops a pull request of a branch other than the one checked out', () => {
    const repo = repository();
    for (const command of ['gh pr create --head other --fill', 'gh pr create -H other --fill', 'gh pr create --head=o:other --fill', 'gh api repos/o/r/pulls -f head=other -f base=main']) {
        const answer = runHook(repo, command);
        assert.equal(answer.permissionDecision, 'deny', command);
        assert.match(answer.permissionDecisionReason, /other/, command);
        assert.deepEqual(answer.ran, [], command);
    }
    assert.deepEqual(runHook(repo, 'gh pr create --head feature --fill').ran, ['old']);
    forget(repo);
    assert.deepEqual(runHook(repo, 'gh pr create --head o:feature --fill').ran, ['old']);
    // The checkout of main makes a pull request of the branch feature: its commits are not there
    const fromMain = runHook(repo, 'gh pr create --head feature --base main --fill', repo.main);
    assert.equal(fromMain.permissionDecision, 'deny');
});

// gh apiでPRを作るとき、headが読めなければ（`--input`のファイル）、PRを止める。分からないときは止める側に倒す。
test('the hook stops a pull request through gh api when it cannot read the head', () => {
    const repo = repository();
    const answer = runHook(repo, 'gh api repos/o/r/pulls --input body.json');
    assert.equal(answer.permissionDecision, 'deny');
    assert.match(answer.permissionDecisionReason, /head/);
});

// このリポジトリの名を挙げたPRを、gitでないフォルダーから作るときは、検証できないので止める（#88の見直し）。
test('the hook stops a pull request of this repository made from a folder that is not a checkout', () => {
    const repo = repository();
    const notAGitFolder = join(repo.tmp, 'notes');
    mkdirSync(notAGitFolder);
    for (const command of ['gh pr create -R o/r --head feature --fill', 'gh api repos/o/r/pulls -f head=feature -f base=main']) {
        const answer = runHook(repo, command, notAGitFolder);
        assert.equal(answer.permissionDecision, 'deny', command);
    }
});

// pushしていないコミットがあれば、PRを止める。検証したコミットと、PRに入るコミットが違ってしまうため。同じコマンドで先にpushするなら、通す。
test('the hook stops the pull request when the branch has commits that are not pushed, unless the command pushes first', () => {
    const repo = repository();
    write(repo.branch, 'app.txt', 'three\n');
    git(repo.branch, 'add', '-A');
    git(repo.branch, 'commit', '-q', '-m', 'not pushed');

    const answer = runHook(repo);
    assert.equal(answer.permissionDecision, 'deny');
    assert.match(answer.permissionDecisionReason, /push/);
    assert.deepEqual(answer.ran, []);
    // A push that is not of this branch to origin, or that pushes nothing, does not count
    for (const command of [
        'git push origin other && gh pr create --fill',
        'git push --dry-run && gh pr create --fill',
        'git push -n origin feature && gh pr create --fill',
        'git stash push && gh pr create --fill',
        `git -C "${repo.main}" push; gh pr create --fill`,
        'git push upstream feature && gh pr create --fill',
        'git push origin --delete feature && gh pr create --fill',
        'echo git push && gh pr create --fill',
    ]) {
        const stopped = runHook(repo, command);
        assert.equal(stopped.permissionDecision, 'deny', command);
        assert.match(stopped.permissionDecisionReason, /push/, command);
    }
    for (const command of ['git push && gh pr create --fill', 'git push -u origin HEAD && gh pr create --fill', 'git push origin feature && gh pr create --fill']) {
        forget(repo);
        assert.deepEqual(runHook(repo, command).ran, ['old'], command);
    }

    git(repo.branch, 'push', '-q');
    forget(repo);
    assert.deepEqual(runHook(repo).ran, ['old']);
});

// mainから作り、同じ名前でpushしたブランチは、上流がorigin/mainのままでも、pushしたものとして扱う（#88の2回目の見直し）。
test('the hook takes a branch as pushed when origin has it, even if its upstream is main', () => {
    const repo = repository();
    git(repo.branch, 'switch', '-q', '-c', 'from-main', 'origin/main');
    assert.equal(git(repo.branch, 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/main');
    write(repo.branch, 'app.txt', 'three\n');
    git(repo.branch, 'add', '-A');
    git(repo.branch, 'commit', '-q', '-m', 'from main');
    git(repo.branch, 'push', '-q', 'origin', 'from-main');

    const answer = runHook(repo);
    assert.equal(answer.permissionDecision, undefined, answer.permissionDecisionReason);
    assert.deepEqual(answer.ran, ['old']);
});

// 名前を変えただけのファイルも、古い名前と新しい名前の両方で、ジョブを選ぶ。docs/へ移したファイルが、ジョブを選ばなくならないように（#88の見直し）。
test('a file that was only moved picks the jobs by its old name and its new name', () => {
    const repo = repository();
    write(
        repo.branch,
        'scripts/checks.mjs',
        stub(['old']).replace('export const jobsFor = files =>', "export const jobsFor = files => appendFileSync(process.env.RAN, files.join(' ') + '\\n') ??"),
    );
    commit(repo.branch, 'tell the files');
    // A file of main, moved as it is: git would show only its new name
    write(repo.main, 'README.md', 'a page of the app, long enough for git to see it moved\n'.repeat(5));
    commit(repo.main, 'a readme');
    git(repo.main, 'push', '-q', 'origin', 'main');
    git(repo.branch, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main');
    mkdirSync(join(repo.branch, 'docs'));
    git(repo.branch, 'mv', 'README.md', 'docs/README.md');
    commit(repo.branch, 'move the readme');
    assert.match(git(repo.branch, 'diff', '--name-status', 'origin/main...HEAD'), /^R100\tREADME\.md\tdocs\/README\.md$/m);

    const files = runHook(repo).ran[0].split(' ');
    assert.ok(files.includes('README.md'), files.join(' '));
    assert.ok(files.includes('docs/README.md'), files.join(' '));
});
