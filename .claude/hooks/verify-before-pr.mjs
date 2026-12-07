// A PreToolUse hook of Claude Code. Before a pull request is created, it runs the checks of the CI
// (scripts/checks.mjs) for the jobs that the branch changes. A failed check stops the creation.
// Copied from .claude/hooks/verify-before-pr.mjs of peta-journal: how it tells a command that makes
// a pull request, which checkout and which files it checks, the newer of main and the branch, and
// how it runs and logs. Left out: the other OSes, the steps on the screen or for the CI only, the
// beta jobs, and putting docs/plans.md back.
//
// Why a hook: the CI runs only after the pull request is made. The hook finds a failure before it
// is made, without waiting for the CI.
//
// - Only a pull request of this repository is checked: the one that the command names (`-R`,
//   `--repo`, GH_REPO, the path of gh api), or else the one of the folder where gh runs. That folder
//   is the folder of the session after each `cd` of the command, and its checkout is the one checked.
// - The changes are those of the commits since the base branch (`--base`, or main).
// - Every step of a picked job runs. A program that is not set up fails its step, and stops the
//   pull request: nothing is skipped (#63).
// - A job that passed on the same commit is not run again. The marks are in .git/flatmarkdown-verify/.
// - A hook that throws lets the command run: Claude Code does not take a crash as a "no". So an
//   error in the checks answers "deny", and the pull request waits until it is fixed.
// - The newer of main and the branch is used, for every file of the checks (VERIFICATION).
//   Claude Code runs this script from the checkout where it started, which must be on main. So a
//   branch made before the hook still gets it. When main changed a file of the checks after the
//   branch left it, the hook stops until the branch takes main in. Then the branch has the newest
//   files, and its hook and its list of checks run. So a job that the branch adds runs too.

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// `gh pr create`, or a pull request made through the REST API: a POST to `.../pulls`. gh api
// sends a POST when it is given fields, unless the method says otherwise. A GET of the list of
// pull requests is not one, with a query (`pulls?head=...`) or without.
// Only a part of the command that runs gh counts: the same words in a quoted text (a commit
// message, a pattern of grep) or in the body of a here-document run nothing
function createsPr({ runs, text }) {
    if (/^gh\s+pr\s+create\b/.test(runs)) return true;
    if (!/^gh\s+api\b/.test(runs) || !/\/pulls(?=["'\s]|$)/.test(text)) return false;
    const method = text.match(/(?:-X|--method)[\s=]*["']?(\w+)/)?.[1]?.toUpperCase();
    if (method) return method === 'POST';
    return /\s(?:-f|-F|--field|--raw-field|--input)(?=[\s=])/.test(text);
}

// Where the pull request of the part `made` of a command goes: the folder where gh runs, and the
// repository on GitHub, as `owner/name` in lower case. The repository is the one that the command
// names, or else the one of the folder. Undefined when there is none: gh fails then
function targetOf(parts, made, cwd) {
    const folder = folderOf(parts.slice(0, made), cwd);
    return { folder, repository: namedRepository(parts[made]) ?? repositoryOf(folder) };
}

// The folder where a command runs: the folder of the session, moved by each `cd` or `pushd` before
// it. A folder that is not there is passed over, as `cd` fails and the rest is not run
function folderOf(parts, cwd) {
    let folder = cwd;
    for (const { runs, text } of parts) {
        if (!/^(?:cd|pushd)\s+\S/.test(runs)) continue;
        let to = text
            .trim()
            .replace(/^(?:cd|pushd)\s+/, '')
            .replace(/^(["'])(.*)\1$/, '$2');
        if (to.startsWith('~')) to = homedir() + to.slice(1);
        // Git Bash on Windows writes C:\x as /c/x
        if (process.platform === 'win32') to = to.replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:');
        const next = resolve(folder, to);
        if (existsSync(next)) folder = next;
    }
    return folder;
}

// The repository that a command names: `-R` or `--repo` of gh pr create, the path of gh api, or
// GH_REPO, in the command or around it. A path with `{owner}/{repo}` names that of the folder
function namedRepository({ runs, text }) {
    const flag = text.match(/\s(?:-R|--repo)[\s=]+["']?([^\s"']+)/)?.[1];
    const path = /^gh\s+api\b/.test(runs) ? text.match(/repos\/([^/\s"'{}]+\/[^/\s"'{}]+)\/pulls/)?.[1] : undefined;
    const env = text.match(/^\s*(?:[A-Za-z_]\w*=\S*\s+)*?GH_REPO=["']?([^\s"']+)/)?.[1] ?? process.env.GH_REPO;
    return nameOf(flag ?? path ?? env);
}

// The repository that gh takes for a folder: the remote chosen by `gh repo set-default`, else the
// first of upstream, github and origin, else the first remote. The URL is read as written: git
// would give the one that `insteadOf` makes of it
function repositoryOf(folder) {
    const config = key => {
        const r = spawnSync('git', ['config', '--get', key], { cwd: folder, encoding: 'utf8' });
        return r.status === 0 ? r.stdout.trim() : undefined;
    };
    const listed = spawnSync('git', ['remote'], { cwd: folder, encoding: 'utf8' });
    if (listed.status !== 0) return undefined;
    const remotes = listed.stdout
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean);
    for (const remote of remotes) {
        const resolved = config(`remote.${remote}.gh-resolved`);
        if (resolved === 'base') return nameOf(config(`remote.${remote}.url`));
        if (resolved) return nameOf(resolved);
    }
    const remote = ['upstream', 'github', 'origin'].find(r => remotes.includes(r)) ?? remotes[0];
    return remote === undefined ? undefined : nameOf(config(`remote.${remote}.url`));
}

// `owner/name` in lower case, from `owner/name`, `host/owner/name` or the URL of a remote
function nameOf(given) {
    const name = given
        ?.replace(/\.git$/, '')
        .split(/[/:\\]/)
        .filter(Boolean)
        .slice(-2);
    return name?.length === 2 ? name.join('/').toLowerCase() : undefined;
}

// The simple commands of a shell command line. `runs` is the command with its leading variable
// assignments left out and every quoted text blanked, so it starts with what runs; `text` is the
// same part as it was written, quotes and all, for the arguments of gh api
function commandParts(command) {
    const blanked = blankTexts(command);
    const parts = [];
    let start = 0;
    for (let i = 0; i <= blanked.length; i++) {
        if (i < blanked.length && !/[\n|;&()]/.test(blanked[i])) continue;
        const runs = blanked.slice(start, i);
        const lead = runs.match(/^\s*(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S)*\s+)*/)[0].length;
        parts.push({ runs: runs.slice(lead), text: command.slice(start, i) });
        start = i + 1;
    }
    return parts;
}

// The command with the inside of each quoted text and the body of each here-document turned into
// spaces, so that every place keeps its index. A command substitution `$(...)` inside double
// quotes still runs, so it is kept
function blankTexts(command) {
    const out = [...command];
    const blank = (from, to) => {
        for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
    };
    const heredocs = [];
    let i = 0;
    while (i < command.length) {
        const c = command[i];
        if (c === '\\') {
            i += 2;
        } else if (c === "'") {
            const end = command.indexOf("'", i + 1);
            const close = end < 0 ? command.length : end;
            blank(i + 1, close);
            i = close + 1;
        } else if (c === '"') {
            let j = i + 1;
            let from = j;
            while (j < command.length && command[j] !== '"') {
                if (command[j] === '\\') {
                    j += 2;
                } else if (command.startsWith('$(', j)) {
                    blank(from, j);
                    // From the parenthesis after `$`, up to the one that closes it
                    j++;
                    let depth = 0;
                    do {
                        if (command[j] === '(') depth++;
                        else if (command[j] === ')') depth--;
                        j++;
                    } while (j < command.length && depth > 0);
                    from = j;
                } else {
                    j++;
                }
            }
            blank(from, Math.min(j, command.length));
            i = j + 1;
        } else if (command.startsWith('<<', i) && command[i + 2] !== '<') {
            const word = command.slice(i + 2).match(/^(-?)\s*(["']?)(\w+)\2/);
            if (word) {
                heredocs.push({ end: word[3], tabs: word[1] === '-' });
                i += 2 + word[0].length;
            } else {
                i += 2;
            }
        } else if (c === '\n' && heredocs.length > 0) {
            // The bodies start on the next line, one after another, each up to its line of the end word
            let line = i + 1;
            for (const { end, tabs } of heredocs.splice(0)) {
                while (line < command.length) {
                    const next = command.indexOf('\n', line);
                    const stop = next < 0 ? command.length : next;
                    const body = command.slice(line, stop);
                    blank(line, stop);
                    line = stop + 1;
                    if ((tabs ? body.replace(/^\t+/, '') : body) === end) break;
                }
            }
            // On to the line break after the last body: the bodies are done, so it is passed next
            i = line - 1;
        } else {
            i++;
        }
    }
    return out.join('');
}

const lf = s => s.replace(/\r\n/g, '\n').trim();
// The code that runs. It is read first: a pull of the checkout while the hook runs must not hide
// that this code is older than main
const running = lf(readFileSync(fileURLToPath(import.meta.url), 'utf8'));

const input = JSON.parse(readFileSync(0, 'utf8'));
const command = input.tool_input?.command ?? '';
const parts = commandParts(command);
const made = parts.findIndex(createsPr);
if (made < 0) process.exit(0);

// From here on, an error stops the pull request. Before here, it would stop every command
process.on('uncaughtException', e => {
    answer('deny', `PRの前の検証が、エラーで止まりました。直してから、PRを作り直してください。\n${e?.stack ?? e}`);
});

// The checkout of this hook. Its repository is the one that the checks are for
const HOOK_ROOT = resolve(fileURLToPath(import.meta.url), '..', '..', '..');
const target = targetOf(parts, made, input.cwd ?? process.cwd());
const ours = repositoryOf(HOOK_ROOT);
// A pull request of another repository is not checked against this one. When this checkout has no
// remote to tell, every pull request is checked
if (target.repository === undefined || (ours !== undefined && target.repository !== ours)) process.exit(0);

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function answer(decision, reason, context) {
    // On a pass, no decision is given: the usual permission rules still ask about the command
    const out = { hookSpecificOutput: { hookEventName: 'PreToolUse' } };
    if (decision) out.hookSpecificOutput.permissionDecision = decision;
    if (reason) out.hookSpecificOutput.permissionDecisionReason = reason;
    if (context) out.hookSpecificOutput.additionalContext = context;
    console.log(JSON.stringify(out));
    process.exit(0);
}

let root;
try {
    root = git(target.folder, 'rev-parse', '--show-toplevel');
} catch {
    process.exit(0); // not in a repository: nothing to check
}

if (git(root, 'status', '--porcelain')) {
    answer('deny', '検証の前に、作業ツリーの変更をコミットしてください。検証は、PRに入るコミットに対して行います。');
}

const base = command.match(/(?:--base|-B)[\s=]+["']?([\w./-]+)/)?.[1] ?? 'main';
try {
    execFileSync('git', ['fetch', '-q', 'origin', base], { cwd: root, stdio: 'ignore' });
} catch {
    // Offline: the last fetched base is used
}
// The files of the checks: the hook, its setting, the list of checks, and the tests that guard it
const VERIFICATION = ['.claude/hooks/', '.claude/settings.json', 'scripts/'];
const HOOK = '.claude/hooks/verify-before-pr.mjs';
// Set when the hook of main hands the work to the newer hook of the branch
const HANDED = 'FLATMARKDOWN_VERIFY_HANDED';

if (!process.env[HANDED]) {
    // This script is read from the checkout where Claude Code started, on main. A checkout not
    // pulled would run an old hook, so the hook stops until it is pulled
    try {
        execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: HOOK_ROOT, stdio: 'ignore' });
    } catch {
        // Offline: the last fetched main is used
    }
    let onMain;
    try {
        // Quiet: before the hook is on main, git says so on stderr, and that is not an error
        onMain = lf(execFileSync('git', ['show', `origin/main:${HOOK}`], { cwd: HOOK_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    } catch {
        onMain = undefined; // not on main yet
    }
    if (onMain !== undefined && onMain !== running) {
        answer('deny', `検証のスクリプトが、origin/mainと違います（${HOOK}）。${HOOK_ROOT}でmainをpullしてから、PRを作り直してください。`);
    }

    // The files of the checks that main changed after the branch left it
    const fork = git(root, 'merge-base', 'origin/main', 'HEAD');
    const newerOnMain = git(root, 'diff', '--name-only', fork, 'origin/main', '--', ...VERIFICATION)
        .split('\n')
        .filter(Boolean);
    if (newerOnMain.length > 0) {
        answer('deny', `mainの検証のファイルが、このブランチより新しくなっています（${newerOnMain.join('、')}）。mainを取り込んでから、PRを作り直してください。`);
    }

    // The branch changed the hook: its hook is the newer one, and does the work
    const branchHook = join(root, HOOK);
    if (lf(readFileSync(branchHook, 'utf8')) !== running) {
        const r = spawnSync(process.execPath, [branchHook], {
            input: JSON.stringify(input),
            encoding: 'utf8',
            env: { ...process.env, [HANDED]: '1' },
        });
        if (r.status !== 0) {
            answer('deny', `このブランチのフック（${HOOK}）が失敗しました。\n${(r.stderr ?? '').slice(-2000)}`);
        }
        process.stdout.write(r.stdout);
        process.exit(0);
    }
}

// The list of checks of the branch. It is the newest: main has none newer (above)
const { JOBS, jobsFor, runJob, logFileFor, reportOf } = await import(pathToFileURL(join(root, 'scripts', 'checks.mjs')).href);

const files = git(root, 'diff', '--name-only', `origin/${base}...HEAD`).split('\n').filter(Boolean);
const jobs = jobsFor(files);
if (jobs.length === 0) process.exit(0);

const head = git(root, 'rev-parse', 'HEAD');
// Each step writes its output here as it comes (`node scripts/checks.mjs log` prints the path)
const logFile = logFileFor(root);
const marks = dirname(logFile);
mkdirSync(marks, { recursive: true });

const lines = [];
for (const name of jobs) {
    const mark = join(marks, `${name}-${head}`);
    const kept = existsSync(mark) ? JSON.parse(readFileSync(mark, 'utf8')) : undefined;
    if (Array.isArray(kept?.ran)) {
        lines.push(reportOf(name, kept));
        continue;
    }
    appendFileSync(logFile, `\n### ${name}\n`);
    const result = await runJob(name, { root, log: s => appendFileSync(logFile, s) });
    if (result?.failed) {
        answer(
            'deny',
            [
                `CIと同じ検証が、${name}（${JOBS[name].dir}）で失敗しました。直してから、PRを作り直してください。`,
                `失敗した段: ${result.failed.step}`,
                `全体のログ: ${logFile}`,
                '',
                result.failed.tail,
            ].join('\n'),
        );
    }
    // A result in another shape is not a pass, and leaves no mark: the job runs again next time
    if (!Array.isArray(result?.ran)) throw new Error(`${name}の結果の形が違います: ${JSON.stringify(result)}`);
    writeFileSync(mark, JSON.stringify({ ran: result.ran }));
    lines.push(reportOf(name, result));
}

answer(undefined, undefined, ['CIと同じ検証の、ジョブごとの結果です。', ...lines].join('\n'));
