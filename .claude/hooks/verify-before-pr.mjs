// A PreToolUse hook of Claude Code. Before a pull request is created, it runs the checks of the CI
// (scripts/checks.mjs) for the jobs that the branch changes. A failed check stops the creation.
// Copied from .claude/hooks/verify-before-pr.mjs of peta-journal, and then changed: which checkout
// and which files it checks, the newer of main and the branch, and how it runs and logs come from
// there. How it reads a command was written again after the review of PR #88. Left out: the other
// OSes, the steps on the screen or for the CI only, the beta jobs, and putting docs/plans.md back.
//
// Why a hook: the CI runs only after the pull request is made. The hook finds a failure before it
// is made, without waiting for the CI.
//
// - A command that makes a pull request is `gh pr create` (or `gh pr new`), a POST to `.../pulls`
//   through `gh api`, or the mutation createPullRequest through `gh api graphql`, however gh is
//   written: with its global flags, a path, quotes, or words before it (`env`, `sudo`, `time`, ...).
//   A command that may run gh in a way that cannot be read (`bash -c`, `eval`, `xargs`, a variable,
//   an alias of gh) is taken as one when the words of a pull request are in it. Words that are only
//   written (in quotes, in a here-document, in a comment) run nothing. README.md lists what the hook
//   cannot see, such as a script file that runs gh.
// - Only a pull request of this repository is checked: the one that the command names (`-R`,
//   `--repo`, GH_REPO, the path of gh api), or else the one of the folder where gh runs. That folder
//   is the folder of the session after each `cd` of the command, and its checkout is the one checked.
//   A pull request of this repository named from a folder that is no checkout is stopped.
// - The commits checked are those of the branch checked out, from the base of the command
//   (`--base`, or main) to HEAD. A pull request of another branch (`--head`) is stopped, and so is a
//   branch whose HEAD is not pushed, unless the same command pushes first: else the pull request
//   would hold other commits than the ones checked.
// - Every step of a picked job runs. A program that is not set up fails its step, and stops the
//   pull request: nothing is skipped (#63).
// - A job that passed on the same commit is not run again. The marks are in .git/flatmarkdown-verify/.
// - Claude Code lets the command run when a hook fails, unless the hook sets `onFailure: "block"`
//   (.claude/settings.json), or exits with 2. So every end but an answer exits with 2: an error, a
//   promise that never settles. A check that runs past DEADLINE is stopped with a "deny", before the
//   timeout of the setting, for a Claude Code too old to read `onFailure`.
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

// Claude Code takes only exit code 2 as a "no" from a hook that gives no answer. An answer exits
// with 0 (`answer`); any other end becomes 2
process.on('exit', code => {
    if (code === 0 || code === 2) return;
    process.stderr.write(`PRの前の検証が、答えを出さずに終わりました（終了コード${code}）。PRを止めます。\n`);
    process.exitCode = 2;
});
process.on('uncaughtException', e => {
    answer('deny', `PRの前の検証が、エラーで止まりました。直してから、PRを作り直してください。\n${e?.stack ?? e}`);
});

// How long the checks may run, in seconds: a minute less than the timeout in .claude/settings.json
const DEADLINE = Number(process.env.FLATMARKDOWN_VERIFY_DEADLINE || 1740);

function answer(decision, reason, context) {
    // On a pass, no decision is given: the usual permission rules still ask about the command
    const out = { hookSpecificOutput: { hookEventName: 'PreToolUse' } };
    if (decision) out.hookSpecificOutput.permissionDecision = decision;
    if (reason) out.hookSpecificOutput.permissionDecisionReason = reason;
    if (context) out.hookSpecificOutput.additionalContext = context;
    console.log(JSON.stringify(out));
    process.exit(0);
}

// --- Reading a command ---

// The words of a pull request, anywhere in a command that runs something the hook cannot read
const PR_WORDS = /\bpr\s+(?:create|new)\b|createPullRequest/;
// The commands of gh itself (gh 2.x). Another word after gh is an alias or an extension, which may
// make a pull request
const GH_COMMANDS = new Set([
    'accessibility',
    'agent-task',
    'alias',
    'api',
    'attestation',
    'auth',
    'browse',
    'cache',
    'co',
    'codespace',
    'completion',
    'config',
    'copilot',
    'extension',
    'ext',
    'gist',
    'gpg-key',
    'help',
    'issue',
    'label',
    'licenses',
    'org',
    'pr',
    'preview',
    'project',
    'release',
    'repo',
    'ruleset',
    'run',
    'search',
    'secret',
    'ssh-key',
    'status',
    'variable',
    'version',
    'workflow',
]);
// The words that run the command after them, with the options of each that take a value
const PREFIXES = {
    '!': [],
    '{': [],
    if: [],
    then: [],
    else: [],
    elif: [],
    do: [],
    while: [],
    until: [],
    command: [],
    builtin: [],
    exec: ['-a'],
    time: [],
    nohup: [],
    env: ['-u', '-C', '-S', '--unset', '--chdir', '--split-string'],
    sudo: ['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '--user', '--group'],
    doas: ['-u', '-C'],
    nice: ['-n', '--adjustment'],
    ionice: ['-c', '-n', '-p'],
    timeout: ['-s', '-k', '--signal', '--kill-after'],
    stdbuf: ['-i', '-o', '-e'],
    setsid: [],
    unbuffer: [],
};
// The commands that run another command given as text or from their input, which the hook cannot
// read through
const OPAQUE = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'cmd', 'eval', 'source', '.', 'xargs', 'parallel', 'watch', 'script', 'su']);

// The simple commands of a shell command line. `runs` is the part with every quoted text, comment
// and here-document blanked, and `text` is the same part as it was written
function commandParts(command) {
    const blanked = blankTexts(command);
    const parts = [];
    let start = 0;
    for (let i = 0; i <= blanked.length; i++) {
        if (i < blanked.length && !/[\n|;&()`]/.test(blanked[i])) continue;
        parts.push({ runs: blanked.slice(start, i), text: command.slice(start, i) });
        start = i + 1;
    }
    return parts;
}

// The command with the inside of each quoted text, each comment and the body of each here-document
// turned into spaces, so that every place keeps its index. A command substitution, `$(...)` or
// backquotes, inside double quotes still runs, so it is kept. A backslash at the end of a line joins
// the lines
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
            if (command[i + 1] === '\n') out[i + 1] = ' ';
            out[i] = ' ';
            i += 2;
        } else if (c === '#' && (i === 0 || /[\s;&|()`]/.test(command[i - 1]))) {
            const end = command.indexOf('\n', i);
            const stop = end < 0 ? command.length : end;
            blank(i, stop);
            i = stop;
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
                } else if (command[j] === '`') {
                    blank(from, j);
                    const end = command.indexOf('`', j + 1);
                    j = end < 0 ? command.length : end + 1;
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

// The words of a part of a command, as the shell passes them on: quotes and backslashes taken away.
// A comment ends them. A quote that is not closed runs to the end
function shellWords(text) {
    const words = [];
    let word;
    let i = 0;
    const add = s => (word = (word ?? '') + s);
    while (i < text.length) {
        const c = text[i];
        if (/\s/.test(c)) {
            if (word !== undefined) words.push(word);
            word = undefined;
            i++;
        } else if (c === '#' && word === undefined) {
            break;
        } else if (c === '\\') {
            if (text[i + 1] !== '\n') add(text[i + 1] ?? '');
            i += 2;
        } else if (c === "'") {
            const end = text.indexOf("'", i + 1);
            const close = end < 0 ? text.length : end;
            add(text.slice(i + 1, close));
            i = close + 1;
        } else if (c === '"') {
            let j = i + 1;
            let s = '';
            while (j < text.length && text[j] !== '"') {
                if (text[j] === '\\' && '"\\$`'.includes(text[j + 1])) {
                    s += text[j + 1];
                    j += 2;
                } else {
                    s += text[j];
                    j++;
                }
            }
            add(s);
            i = j + 1;
        } else {
            add(c);
            i++;
        }
    }
    if (word !== undefined) words.push(word);
    return words;
}

// The words from the command that runs, past the assignments and the words that run the command
// after them (`env X=1`, `sudo -u me`, `timeout 60`). `env` holds the variables set on the way
function commandWords(given) {
    const env = {};
    let words = given;
    let i = 0;
    for (;;) {
        while (i < words.length && /^[A-Za-z_]\w*=/.test(words[i])) {
            const at = words[i].indexOf('=');
            env[words[i].slice(0, at)] = words[i].slice(at + 1);
            i++;
        }
        const word = words[i];
        if (word === undefined || !Object.hasOwn(PREFIXES, word)) break;
        i++;
        while (i < words.length && words[i].startsWith('-') && words[i] !== '-') {
            // `env -S "gh pr create"` splits its value into the command it runs
            const split = word === 'env' && words[i].match(/^(?:-S|--split-string)(?:=?(.+))?$/);
            if (split) {
                const value = split[1] ?? words[i + 1] ?? '';
                words = [...words.slice(0, i), ...shellWords(value), ...words.slice(i + (split[1] === undefined ? 2 : 1))];
                break;
            }
            if (PREFIXES[word].includes(words[i])) i++;
            i++;
        }
        // The duration of timeout
        if (word === 'timeout' && i < words.length) i++;
    }
    return { env, words: words.slice(i) };
}

// The name of a program, without its folder and the .exe of Windows
const programName = word => word?.split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase();

// The value of a flag of `args`: `--base x`, `--base=x`, `-B x`, `-Bx`, or undefined. The search
// stops at `--`
function flagValue(args, long, short) {
    for (let i = 0; i < args.length && args[i] !== '--'; i++) {
        const a = args[i];
        if (a === long || a === short) return args[i + 1];
        if (a.startsWith(`${long}=`)) return a.slice(long.length + 1);
        if (short && a.startsWith(short) && a.length > 2) return a.slice(2).replace(/^=/, '');
    }
    return undefined;
}

// What `gh <args>` does about a pull request: undefined for nothing, or
// { how: 'pr' | 'api' | 'maybe', repository, base, head, headKnown }
function readGh(args) {
    let i = 0;
    // The global flags before the command
    while (i < args.length && args[i].startsWith('-')) i += args[i] === '-R' || args[i] === '--repo' ? 2 : 1;
    const globalRepository = flagValue(args.slice(0, i), '--repo', '-R');
    const sub = args[i];
    const rest = args.slice(i + 1);
    if (sub === undefined) return undefined;
    if (sub === 'pr') {
        let j = 0;
        while (j < rest.length && rest[j].startsWith('-')) j += rest[j] === '-R' || rest[j] === '--repo' ? 2 : 1;
        if (rest[j] !== 'create' && rest[j] !== 'new') return undefined;
        return {
            how: 'pr',
            repository: flagValue(rest, '--repo', '-R') ?? globalRepository,
            base: flagValue(rest, '--base', '-B'),
            head: flagValue(rest, '--head', '-H'),
            headKnown: true,
        };
    }
    if (sub === 'api') return readApi(rest, globalRepository);
    return GH_COMMANDS.has(sub) ? undefined : { how: 'maybe' };
}

// The flags of gh api that take a value
const API_VALUE_FLAGS = ['-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '--input', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview'];

// What `gh api <args>` does about a pull request. gh api sends a POST when it is given fields or
// an input, unless the method says otherwise. A GET of the list of pull requests, with a query
// (`pulls?head=...`) or without, makes none
function readApi(args, globalRepository) {
    let path;
    let method;
    let input = false;
    const fields = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        let flag;
        let value;
        if (a.startsWith('--') && a.includes('=')) {
            flag = a.slice(0, a.indexOf('='));
            value = a.slice(a.indexOf('=') + 1);
        } else if (/^-[A-Za-z]./.test(a) && API_VALUE_FLAGS.includes(a.slice(0, 2))) {
            flag = a.slice(0, 2);
            value = a.slice(2).replace(/^=/, '');
        } else if (API_VALUE_FLAGS.includes(a)) {
            flag = a;
            value = args[++i] ?? '';
        } else if (a.startsWith('-')) {
            continue;
        } else {
            path ??= a;
            continue;
        }
        if (flag === '-X' || flag === '--method') method = value.toUpperCase();
        if (['-f', '-F', '--field', '--raw-field'].includes(flag)) fields.push(value);
        if (flag === '--input') input = true;
    }
    if (path === undefined) return undefined;
    const [where, query] = path.replace(/^\//, '').split('?');
    const at = where.replace(/\/$/, '');
    // A query of GraphQL from a file may be the mutation too
    if (at === 'graphql') {
        const creates = fields.some(f => f.includes('createPullRequest') || /^query=@/.test(f));
        return creates ? { how: 'api', repository: globalRepository, headKnown: false } : undefined;
    }
    const pulls = at.match(/^repos\/([^/]+)\/([^/]+)\/pulls$/);
    if (!pulls) return undefined;
    const post = method ? method === 'POST' : query === undefined && (fields.length > 0 || input);
    if (!post) return undefined;
    const field = name => fields.find(f => f.startsWith(`${name}=`))?.slice(name.length + 1);
    return {
        how: 'api',
        repository: pulls[1].startsWith('{') ? globalRepository : `${pulls[1]}/${pulls[2]}`,
        base: field('base'),
        head: field('head'),
        headKnown: field('head') !== undefined,
    };
}

// What a part of a command does about a pull request: undefined for nothing, or what `readGh` gives,
// with the variables set before the command
function readPart({ runs, text }, command) {
    if (!runs.trim()) return undefined;
    const { env, words } = commandWords(shellWords(text));
    const name = programName(words[0]);
    if (name === 'gh') {
        const read = readGh(words.slice(1));
        return read && { ...read, env };
    }
    if (OPAQUE.has(name) || words[0]?.startsWith('$')) {
        if (PR_WORDS.test(command) || (name === 'xargs' && words.some(w => programName(w) === 'gh'))) return { how: 'maybe', env };
    }
    // gh after words that this hook does not know
    const at = words.findIndex((w, k) => k > 0 && programName(w) === 'gh');
    const later = at > 0 ? readGh(words.slice(at + 1)) : undefined;
    return later && later.how !== 'maybe' ? { how: 'maybe', env } : undefined;
}

// The folder where a command runs: the folder of the session, moved by each `cd` or `pushd` before
// it. A folder that is not there is passed over, as `cd` fails and the rest is not run
function folderOf(parts, cwd) {
    let folder = cwd;
    for (const part of parts) {
        if (!part.runs.trim()) continue;
        const { words } = commandWords(shellWords(part.text));
        if (!['cd', 'pushd'].includes(words[0]) || words[1] === undefined) continue;
        let to = words[1];
        if (to.startsWith('~')) to = homedir() + to.slice(1);
        // Git Bash on Windows writes C:\x as /c/x
        if (process.platform === 'win32') to = to.replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:');
        const next = resolve(folder, to);
        if (existsSync(next)) folder = next;
    }
    return folder;
}

// Whether a part before the pull request pushes with git
function pushesFirst(parts) {
    return parts.some(part => {
        if (!part.runs.trim()) return false;
        const { words } = commandWords(shellWords(part.text));
        return programName(words[0]) === 'git' && words.includes('push');
    });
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

// --- The checks ---

const lf = s => s.replace(/\r\n/g, '\n').trim();
// The code that runs. It is read first: a pull of the checkout while the hook runs must not hide
// that this code is older than main
const running = lf(readFileSync(fileURLToPath(import.meta.url), 'utf8'));

const input = JSON.parse(readFileSync(0, 'utf8'));
const command = input.tool_input?.command ?? '';
const parts = commandParts(command);
const made = parts.findIndex(part => readPart(part, command) !== undefined);
if (made < 0) process.exit(0);
const pr = readPart(parts[made], command);

// Unref: a check that leaves nothing to run ends the process, and the exit code says so
setTimeout(() => {
    answer('deny', `PRの前の検証が、持ち時間（${DEADLINE}秒）を過ぎても終わりませんでした。PRを止めます。ログを見て、止まった段を確かめてください。`);
}, DEADLINE * 1000).unref();

// The checkout of this hook. Its repository is the one that the checks are for
const HOOK_ROOT = resolve(fileURLToPath(import.meta.url), '..', '..', '..');
const folder = folderOf(parts.slice(0, made), input.cwd ?? process.cwd());
const named = nameOf(pr.repository ?? pr.env.GH_REPO ?? process.env.GH_REPO);
const repository = named ?? repositoryOf(folder);
const ours = repositoryOf(HOOK_ROOT);
// A pull request of another repository is not checked against this one. When this checkout has no
// remote to tell, every pull request is checked
if (repository === undefined || (ours !== undefined && repository !== ours)) process.exit(0);

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const commit = (cwd, ref) => {
    try {
        return git(cwd, 'rev-parse', '-q', '--verify', `${ref}^{commit}`);
    } catch {
        return undefined;
    }
};

let root;
try {
    root = git(folder, 'rev-parse', '--show-toplevel');
} catch {
    // gh makes a pull request of the branch it is told, from anywhere
    answer('deny', `このリポジトリ（${repository}）へのPRを、gitのチェックアウトでないフォルダー（${folder}）から作ろうとしています。PRにするブランチのチェックアウトで打ってください。`);
}

if (git(root, 'status', '--porcelain')) {
    answer('deny', '検証の前に、作業ツリーの変更をコミットしてください。検証は、PRに入るコミットに対して行います。');
}

let branch;
try {
    branch = git(root, 'symbolic-ref', '-q', '--short', 'HEAD');
} catch {
    answer('deny', 'このチェックアウトは、ブランチの上にありません。PRにするブランチをチェックアウトしてから、PRを作り直してください。');
}
if (!pr.headKnown && pr.how === 'api') {
    answer('deny', 'gh apiのPRのheadが、コマンドから読めません（-f head=<ブランチ>で渡してください）。検証するブランチが分からないので、PRを止めます。');
}
if (pr.head !== undefined && pr.head.split(':').pop() !== branch) {
    answer('deny', `PRのhead（${pr.head}）が、このチェックアウトのブランチ（${branch}）と違います。検証するのは、このチェックアウトのコミットです。${pr.head}のチェックアウトで、PRを作り直してください。`);
}
if (!pushesFirst(parts.slice(0, made))) {
    try {
        execFileSync('git', ['fetch', '-q', 'origin', branch], { cwd: root, stdio: 'ignore' });
    } catch {
        // Offline, or not pushed: the last fetched state is used
    }
    const pushed = commit(root, '@{u}') ?? commit(root, `refs/remotes/origin/${branch}`);
    if (pushed !== commit(root, 'HEAD')) {
        answer('deny', `このブランチ（${branch}）のHEADが、pushされていません。PRに入るのはpushしたコミットで、検証するのは手元のHEADなので、食い違います。pushしてから（またはPRを作るコマンドの前にgit pushを付けて）、PRを作り直してください。`);
    }
}

const base = pr.base ?? 'main';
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
        onMain = lf(git(HOOK_ROOT, 'show', `origin/main:${HOOK}`));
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

// Without renames: a file moved into docs/ would show only by its new name, and pick no job
const files = git(root, 'diff', '--name-only', '--no-renames', `origin/${base}...HEAD`).split('\n').filter(Boolean);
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
