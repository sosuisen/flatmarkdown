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
//   A command that may run gh in a way that cannot be read (`bash -c`, `eval`, `xargs`, a variable)
//   is taken as one when the words of a pull request are in what it runs. Words that are only
//   written (in quotes, in a here-document, in a comment, such as a commit message) run nothing.
//   DEVELOPMENT.md lists what the hook cannot see, such as a script file or an alias of gh.
//   The command is read once from the start to the end, so a long one takes no longer than its length.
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
//   timeout of the setting, for a Claude Code too old to read `onFailure`. The programs of its steps
//   end with the hook (scripts/checks.mjs).
// - The handlers of the end are set before the command is read. An error of this reader stops a
//   command only when it has the word gh (`namesGh`): a pull request needs gh, and a broken reader
//   must not stop `git status` in every session (#92). An input with no command to look at (not
//   JSON, no command as a text) stops every command of Bash. Mending the hook (Edit is not
//   stopped) brings the commands back.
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

// The words of a pull request, in what a program that the hook cannot read runs
const PR_WORDS = /\bpr\s+(?:create|new)\b|createPullRequest/;
const PR_WORDS_ALL = new RegExp(PR_WORDS.source, 'g');
// The letters that no command needs, which may hide a word from this reader
const CONTROL = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/;
// A variable or a parameter: what it holds is set elsewhere, and may be anything
const VARIABLE = /\$[A-Za-z_{@*#?!0-9]/g;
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

// The simple commands of a shell command line, each with `runs`, the part with every quoted text,
// comment and here-document blanked, `text`, the same part as it was written but for its comments
// and the bodies of here-documents, `at`, where it starts, and `line`, what `readLine` gives
function commandParts(command, line = readLine(command)) {
    const parts = [];
    let start = 0;
    for (let i = 0; i <= line.runs.length; i++) {
        if (i < line.runs.length && !/[\n|;&()`]/.test(line.runs[i])) continue;
        parts.push({ runs: line.runs.slice(start, i), text: line.code.slice(start, i), at: start, line });
        start = i + 1;
    }
    return parts;
}

// Whether the part at `at` comes right after a substitution, `$(...)` or backquotes, that stands
// where the name of a command goes: `` `which gh` pr create ``, but not `echo $(date) pr create`
// and not a substitution in quotes
function afterNamingSubstitution(runs, at) {
    const close = at - 1;
    let open = -1;
    if (runs[close] === '`') {
        open = runs.lastIndexOf('`', close - 1);
    } else if (runs[close] === ')') {
        let depth = 0;
        for (let k = close; k >= 0; k--) {
            if (runs[k] === ')') depth++;
            else if (runs[k] === '(' && --depth === 0) {
                open = runs[k - 1] === '$' ? k - 1 : -1;
                break;
            }
        }
    }
    if (open < 0) return false;
    let from = open;
    while (from > 0 && !/[\n|;&()`]/.test(runs[from - 1])) from--;
    // Before it, only the words that run the command after them, or nothing
    return commandWords(shellWords(runs.slice(from, open))).words.length === 0;
}

// Reads a command line as the shell does, once from the start to the end. Gives:
// - `runs`: the command with the inside of each quoted text, each comment and the body of each
//   here-document turned into spaces, so that every place keeps its index. A command substitution,
//   `$(...)` or backquotes, runs wherever it is (in double quotes, in a here-document whose end word
//   is not quoted), so it is read with the same rules as the line, and kept
// - `code`: the command with only the comments and the bodies blanked
// - `ends`: the places that end a command of the line itself, outside every substitution
// - `bodies`: where each here-document whose body has the words of a pull request starts (`<<`)
function readLine(command) {
    const n = command.length;
    // By UTF-16 units, as the indexes of the string: `[...s]` would split by code points
    const runs = command.split('');
    const code = command.split('');
    const ends = new Uint8Array(n + 1);
    ends[n] = 1;
    const bodies = [];
    const pending = [];
    // A line break in a quoted text is blanked too: it ends no command. The breaks between the
    // lines of a comment or a body are not in what is blanked
    const blank = (out, from, to) => {
        for (let k = from; k < to; k++) out[k] = ' ';
    };
    // `$((...))` and `((...))`: arithmetic, where `<<` is a shift, not a here-document. From the
    // first parenthesis, gives the index after the one that closes it
    const skipArithmetic = i => {
        let depth = 0;
        let j = i;
        do {
            if (command[j] === '(') depth++;
            else if (command[j] === ')') depth--;
            j++;
        } while (j < n && depth > 0);
        return j;
    };

    // Code from `i` up to `stop` (`)` of `$(`, or a backquote). Gives the index of the stop, or n
    function readCode(i, stop, outer) {
        let depth = 0;
        while (i < n) {
            const c = command[i];
            if (c === stop && (stop === '`' || depth === 0)) return i;
            if (c === '\\') {
                // A backslash at the end of a line joins the lines
                runs[i] = ' ';
                if (command[i + 1] === '\n') {
                    runs[i + 1] = ' ';
                    code[i] = ' ';
                    code[i + 1] = ' ';
                }
                i += 2;
            } else if (c === '#' && (i === 0 || /[\s;&|()`]/.test(command[i - 1]))) {
                const end = command.indexOf('\n', i);
                const stop = end < 0 ? n : end;
                blank(runs, i, stop);
                blank(code, i, stop);
                i = stop;
            } else if (c === '$' && command[i + 1] === "'") {
                // $'...' takes `\'` as a quote in the text
                let j = i + 2;
                while (j < n && command[j] !== "'") j += command[j] === '\\' ? 2 : 1;
                blank(runs, i + 2, Math.min(j, n));
                i = j + 1;
            } else if (c === "'") {
                const end = command.indexOf("'", i + 1);
                const close = end < 0 ? n : end;
                blank(runs, i + 1, close);
                i = close + 1;
            } else if (c === '"') {
                i = readText(i + 1, '"', false) + 1;
            } else if (command.startsWith('$((', i)) {
                i = skipArithmetic(i + 1);
            } else if (command.startsWith('((', i) && (i === 0 || /[\s;&|(`]/.test(command[i - 1]))) {
                i = skipArithmetic(i);
            } else if (command.startsWith('$[', i)) {
                // The old form of arithmetic
                const end = command.indexOf(']', i);
                i = end < 0 ? n : end + 1;
            } else if (command.startsWith('$(', i)) {
                i = readCode(i + 2, ')', false) + 1;
            } else if (c === '`') {
                i = readCode(i + 1, '`', false) + 1;
            } else if (command.startsWith('<<', i) && command[i + 2] !== '<') {
                const word = command.slice(i + 2, i + 258).match(/^(-?)[ \t]*(\\?)(["']?)([\w.-]+)\3/);
                if (word) {
                    pending.push({ end: word[4], tabs: word[1] === '-', quoted: Boolean(word[2] || word[3]), at: i });
                    i += 2 + word[0].length;
                } else {
                    i += 2;
                }
            } else if (c === '\n' && pending.length > 0) {
                if (outer) ends[i] = 1;
                i = readBodies(i + 1);
            } else {
                if (c === '(') depth++;
                if (c === ')') depth--;
                if (outer && /[\n;&|()]/.test(c)) ends[i] = 1;
                i++;
            }
        }
        return n;
    }

    // Text up to `close` (a double quote, or the end of a line of a here-document) where only the
    // substitutions run. The text is blanked in `runs`, and in `code` too when it is a `body`. Gives
    // the index of the close, or n
    function readText(i, close, body) {
        let from = i;
        const flush = to => {
            blank(runs, from, to);
            if (body) blank(code, from, to);
        };
        while (i < n && command[i] !== close) {
            if (command[i] === '\\') {
                i += 2;
            } else if (command.startsWith('$((', i)) {
                i = skipArithmetic(i + 1);
            } else if (command.startsWith('$(', i)) {
                flush(i);
                i = readCode(i + 2, ')', false) + 1;
                from = i;
            } else if (command[i] === '`') {
                flush(i);
                i = readCode(i + 1, '`', false) + 1;
                from = i;
            } else {
                i++;
            }
        }
        flush(Math.min(i, n));
        return Math.min(i, n);
    }

    // The bodies of the here-documents of the line before, from `line`: one after another, each up to
    // its line of the end word. Gives the index after the last
    function readBodies(line) {
        for (const doc of pending.splice(0)) {
            let words = false;
            let closed = false;
            while (line < n) {
                const next = command.indexOf('\n', line);
                const stop = next < 0 ? n : next;
                const text = command.slice(line, stop);
                if ((doc.tabs ? text.replace(/^\t+/, '') : text) === doc.end) {
                    blank(runs, line, stop);
                    blank(code, line, stop);
                    line = stop + 1;
                    closed = true;
                    break;
                }
                words ||= PR_WORDS.test(text);
                if (doc.quoted) {
                    blank(runs, line, stop);
                    blank(code, line, stop);
                    line = stop + 1;
                } else {
                    line = readText(line, '\n', true) + 1;
                }
            }
            if (words) bodies.push(doc.at);
            // A body with no line of its end word runs to the end of the command, as in the shell.
            // It may be a `<<` read wrong, which hid commands: the words of a pull request in it are
            // taken as run
            if (words && !closed) open = true;
        }
        return line;
    }

    let open = false;
    readCode(0, undefined, true);
    return { runs: runs.join(''), code: code.join(''), ends, bodies, open };
}

// The first index of the sorted `list` that is `from` or more
function firstFrom(list, from) {
    let low = 0;
    let high = list.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (list[mid] < from) low = mid + 1;
        else high = mid;
    }
    return low;
}

// Whether a program that the hook cannot read, in the command of the line that starts at `at`, may
// be given the words of a pull request. It looks only at what is run, not at comments and the bodies
// of here-documents, and only at that command of the line, with the bodies that it reads: a commit
// message or a comment elsewhere that tells of `gh pr create` runs nothing. When the command uses a
// variable, the words may be set anywhere in the line, so the whole line is looked at. Each answer
// takes a search of lists made once, so that a long line is read at once
function opaqueReader(line) {
    const n = line.code.length;
    // The end of the command of the line that goes on at each place
    const endAt = new Int32Array(n + 1);
    endAt[n] = n;
    for (let k = n - 1; k >= 0; k--) endAt[k] = line.ends[k] ? k : endAt[k + 1];
    const words = [...line.code.matchAll(PR_WORDS_ALL)].map(m => [m.index, m.index + m[0].length]);
    const starts = words.map(([start]) => start);
    const variables = [...line.code.matchAll(VARIABLE)].map(m => m.index);
    const anywhere = words.length > 0;
    const within = (list, from, to) => {
        const k = firstFrom(list, from);
        return k < list.length && list[k] < to;
    };
    return at => {
        const end = endAt[at];
        if (within(variables, at, end)) return anywhere;
        const k = firstFrom(starts, at);
        return (k < words.length && words[k][1] <= end) || within(line.bodies, at, end);
    };
}

// The letters that a backslash tells in $'...'
const ESCAPES = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };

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
        } else if (c === '$' && text[i + 1] === "'") {
            // $'...': a backslash tells a letter
            let j = i + 2;
            let s = '';
            while (j < text.length && text[j] !== "'") {
                if (text[j] === '\\' && j + 1 < text.length) {
                    s += ESCAPES[text[j + 1]] ?? text[j + 1];
                    j += 2;
                } else {
                    s += text[j];
                    j++;
                }
            }
            add(s);
            i = j + 1;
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
// { how: 'pr' | 'api', repository, base, head, headKnown }.
// Only `pr create`, `pr new` and `api` are read. Any other word after gh makes no pull request as
// far as the hook can tell: a command of gh, a help topic, or an alias or an extension. A list of the
// commands of gh would run every job before each new command of a newer gh (2.46 has `cs` and
// `mintty`, a later one `agent-task`), and an alias may stand for any words, so its name tells
// nothing. The developer sets no alias of gh. DEVELOPMENT.md tells that the hook does not see a pull
// request made through one
// `gh pr create --help` is checked too: `-h` may be the value of a flag (`--title -h`), and a list of
// the flags that take one would be one more thing to keep up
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
    return undefined;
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

// What a part of a command does about a pull request: undefined for nothing, `{ how: 'maybe' }`, or
// what `readGh` gives, with the variables set before the command. `mayRun` is what `opaqueReader`
// gives
function readPart({ runs, text, at, line }, mayRun) {
    if (!runs.trim()) return undefined;
    const { env, words } = commandWords(shellWords(text));
    const name = programName(words[0]);
    // A substitution may name gh: `` `which gh` pr create ``
    if (words[0] === 'pr' && readGh(words) && afterNamingSubstitution(line.runs, at)) return { how: 'maybe', env };
    if (name === 'gh') {
        const read = readGh(words.slice(1));
        return read && { ...read, env };
    }
    if (OPAQUE.has(name) || words[0]?.startsWith('$')) {
        if (mayRun(at) || (name === 'xargs' && words.some(w => programName(w) === 'gh'))) return { how: 'maybe', env };
    }
    // gh after words that this hook does not know
    const k = words.findIndex((w, j) => j > 0 && programName(w) === 'gh');
    return k > 0 && readGh(words.slice(k + 1)) ? { how: 'maybe', env } : undefined;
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

// Whether a part before the pull request pushes `branch` to origin with `git push`. A push that may
// not, or that cannot be read, does not count: `git -C x push`, `git stash push`, a dry run, the
// tags, a delete, another remote, or another branch
function pushesFirst(parts, branch) {
    return parts.some(part => {
        if (!part.runs.trim()) return false;
        const { words } = commandWords(shellWords(part.text));
        return programName(words[0]) === 'git' && words[1] === 'push' && pushesBranch(words.slice(2), branch);
    });
}

// The options of git push that take a value
const PUSH_VALUE_FLAGS = ['--repo', '-o', '--push-option', '--receive-pack', '--exec'];

function pushesBranch(args, branch) {
    const names = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') {
            names.push(...args.slice(i + 1));
            break;
        }
        // --dry-run, --delete, --tags, and -n or -d among short flags
        if (/^--(?:dry-run|delete|tags)$/.test(a) || /^-[A-Za-z]*[nd]/.test(a)) return false;
        if (PUSH_VALUE_FLAGS.includes(a)) i++;
        else if (!a.startsWith('-')) names.push(a);
    }
    const [remote, ...specs] = names;
    if (remote !== undefined && remote !== 'origin') return false;
    // No refspec pushes the branch checked out
    if (specs.length === 0) return true;
    const local = ref => ref.replace(/^refs\/heads\//, '');
    return specs.some(spec => {
        const [from, to = from] = spec.replace(/^\+/, '').split(':');
        const source = local(from);
        return (source === 'HEAD' || source === branch) && (local(to) === branch || (to === from && source === 'HEAD'));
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

// What a command does about a pull request: undefined for nothing, or `{ parts, made, pr }`: the
// parts of the command, the index of the one that makes the pull request, and what `readPart` gives
// for it
export function pullRequestOf(command) {
    const line = readLine(command);
    const parts = commandParts(command, line);
    const mayRun = opaqueReader(line);
    if (line.open || (CONTROL.test(command) && PR_WORDS.test(command.replace(new RegExp(CONTROL.source, 'g'), '')))) {
        // A here-document that runs to the end with the words of a pull request, or a letter that no
        // command needs in those words: what the shell makes of it is not read
        return { parts, made: 0, pr: { how: 'maybe', env: {} } };
    }
    const made = parts.findIndex(part => readPart(part, mayRun) !== undefined);
    return made < 0 ? undefined : { parts, made, pr: readPart(parts[made], mayRun) };
}

// The word gh as the name of a program: alone, after a folder (`/usr/bin/gh`, `C:\bin\gh.exe`),
// with .exe, in any case (Windows finds GH.EXE). Not inside another word: `ghost`, `high`,
// `--weight`, `sigh-gh`, `gh_x`
const GH_WORD = /(?:^|[^\w-])gh(?:[^\w-]|$)/i;

// Whether a command may name gh. Used only when the reader above has thrown, so it leans on none of
// it: one test of the text. Quotes and backslashes may join the letters of gh (`g"h"`, `g'h'`,
// `g\h`) or part it from what is before (`\gh`, `C:\bin\gh.exe`), so the text is looked at with
// them taken away and with them as spaces. It errs on the side of stopping: a word taken for gh
// wrongly stops one command, a gh missed lets a pull request through unchecked. Still missed: gh
// held in a variable, written as `$'\x67h'` or a glob (`/usr/bin/g?`), and what DEVELOPMENT.md lists
export function namesGh(command) {
    // Both with the lines joined and without: bash joins a line that ends with a backslash
    // (`g\<newline>h`), and PowerShell does not, so gh on the next line runs there
    const joined = command.replace(/\\\r?\n/g, '');
    return [command, joined].flatMap(t => [t.replace(/["'\\]/g, ''), t.replace(/["'\\]/g, ' ')]).some(text => GH_WORD.test(text));
}

// Reads the input of the hook, and the command in it with `read`. Gives `{ input, found }`, with what
// `read` gives, or `{ exit, why, error }` when the command cannot be read: 2 to stop it, 0 to let it
// pass, and why: 'unread' when the reader threw, 'none' when there is no command to look at.
// A pull request needs gh, so an error of the reader stops only a command with the word gh: it must
// not stop `git status` in every session. Without a command to look at (not JSON, no command, not a
// text), the hook cannot tell, and stops (the developer decided, 2026-12-08, #92)
export function readInput(raw, read) {
    let input;
    try {
        input = JSON.parse(raw);
        if (typeof input?.tool_input?.command !== 'string') throw new TypeError('the input has no command as a text');
    } catch (error) {
        return { exit: 2, why: 'none', error };
    }
    const { command } = input.tool_input;
    try {
        return { input, found: read(command) };
    } catch (error) {
        return { exit: namesGh(command) ? 2 : 0, why: 'unread', error };
    }
}

// What the hook says when it stops a command that it cannot read, by the `why` of `readInput`
const UNREAD = {
    unread: 'PRの前のフックが、ghを含むコマンドを読めませんでした（読む部分の不具合）。PRかもしれないので止めます。ghのない形のコマンドは通ります。フック（.claude/hooks/verify-before-pr.mjs）を直すか、ghのない形で打ってください。',
    none: 'PRの前のフックへの入力に、コマンドの文字がありません（入力がJSONでないか、tool_input.commandが文字列でない）。PRかどうか分からないので、BashとPowerShellのコマンドを、すべて止めます。ghを外しても通りません。フックか、Claude Codeがフックに渡す入力の形が変わったおそれがあります。DEVELOPMENT.mdの、PRの前のフックの節（Mend the hook with Edit）のとおり、Editで.claude/hooks/verify-before-pr.mjsを直してください。Editは止まりません。',
};

// --- The checks ---

const lf = s => s.replace(/\r\n/g, '\n').trim();

// Checks the pull request that the command of the input on stdin makes, if any, and answers. `read`
// reads the command (`pullRequestOf`); the tests give one that throws
export async function main({ read = pullRequestOf } = {}) {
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

    // The code that runs. It is read first: a pull of the checkout while the hook runs must not hide
    // that this code is older than main
    const running = lf(readFileSync(fileURLToPath(import.meta.url), 'utf8'));

    const given = readInput(readFileSync(0, 'utf8'), read);
    if (given.exit === 0) process.exit(0);
    if (given.exit === 2) {
        process.stderr.write(`${UNREAD[given.why]}\n${given.error?.stack ?? given.error}\n`);
        process.exit(2);
    }
    const { input, found } = given;
    if (found === undefined) process.exit(0);
    const { parts, made, pr } = found;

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
    if (!pushesFirst(parts.slice(0, made), branch)) {
        try {
            execFileSync('git', ['fetch', '-q', 'origin', branch], { cwd: root, stdio: 'ignore' });
        } catch {
            // Offline, or not pushed: the last fetched state is used
        }
        // The branch of the same name on origin is what gh takes for the head. The upstream may be
        // another one: a branch made from origin/main keeps it as its upstream
        const pushed = commit(root, `refs/remotes/origin/${branch}`) ?? commit(root, '@{u}');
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
}

// The tests load this file with `?module` to call its functions. Run as a hook, it has no query, and
// always checks
if (new URL(import.meta.url).search !== '?module') await main();
