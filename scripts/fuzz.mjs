// Fuzzes the property tests with cargo-bolero, a share of the targets at a time. The jobs of
// .github/workflows/fuzz.yml run it, and it runs the same on a developer's machine.
//
// Usage:
//   node scripts/fuzz.mjs list                  prints the targets, a line each
//   node scripts/fuzz.mjs run <k>/<n> [-T <t>]  fuzzes the k-th of n shares of the targets, each
//                                               target for <t> (1min without -T)
//
// The targets are not written by hand: `cargo bolero list` finds every test that uses bolero, so a
// new property is fuzzed without a change here. An empty list fails, and so does a share with no
// target: a job that fuzzed nothing must not pass.
//
// It needs a nightly toolchain and cargo-bolero (see "Property tests" in DEVELOPMENT.md). FUZZ_TOOLCHAIN
// names the toolchain, `nightly` without it; the workflow gives the nightly of a fixed date.
// Nothing is installed on the way: RUSTUP_AUTO_INSTALL=0.
//
// The memory limit of libFuzzer is left as it is (2048 MB): no option here changes it.

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

// How long each target is fuzzed, as `cargo bolero test -T` reads it (#86)
export const TIME = '1min';

// The targets in what `cargo bolero list` printed: a line of JSON each, among the lines of cargo.
// In the order of the package and the name, so that every job splits the same list the same way
export function targetsFrom(out) {
    return out
        .split('\n')
        .filter(line => line.startsWith('{'))
        .map(line => JSON.parse(line))
        .map(t => ({ package: t.package, test: t.test }))
        .sort((a, b) => a.package.localeCompare(b.package) || a.test.localeCompare(b.test));
}

// The k-th of n shares of the targets, from 1: every n-th target, so that the shares differ by one
// target at most. A share with no target fails
export function share(targets, k, n) {
    if (!Number.isInteger(n) || n < 1 || !Number.isInteger(k) || k < 1 || k > n) throw new Error(`no such share: ${k}/${n}`);
    const picked = targets.filter((_, i) => i % n === k - 1);
    if (picked.length === 0) throw new Error(`no target in share ${k}/${n} of ${targets.length} targets`);
    return picked;
}

// The program and the arguments that fuzz a target. The full name of a test in src/ has `::` in
// it, and goes as one argument: no shell reads it
export function commandFor(target, { toolchain, time }) {
    return ['cargo', [`+${toolchain}`, 'bolero', 'test', '-p', target.package, target.test, '-T', time]];
}

const env = () => ({ ...process.env, RUSTUP_AUTO_INSTALL: '0' });
const toolchain = () => process.env.FUZZ_TOOLCHAIN || 'nightly';
const ci = process.env.CI === 'true';

// Fails when cargo-bolero or the toolchain is not there, and says how to set them up
function needTools() {
    const r = spawnSync('cargo', [`+${toolchain()}`, 'bolero', '--version'], { cwd: ROOT, env: env(), encoding: 'utf8' });
    if (r.status === 0) return;
    console.error(`cargo +${toolchain()} bolero did not run. Set up: rustup toolchain install ${toolchain()}; cargo install cargo-bolero --locked`);
    process.exit(1);
}

// The targets of the workspace. The output of cargo goes to stderr as it comes
function listTargets() {
    const r = spawnSync('cargo', [`+${toolchain()}`, 'bolero', 'list', '--workspace'], {
        cwd: ROOT,
        env: env(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
        maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status !== 0) {
        console.error(`cargo bolero list failed with ${r.status}`);
        process.exit(1);
    }
    return targetsFrom(r.stdout);
}

function run(which, time) {
    const [k, n] = (which ?? '').split('/').map(Number);
    needTools();
    const targets = share(listTargets(), k, n);
    console.log(`share ${k}/${n}: ${targets.length} targets, ${time} each`);
    const failed = [];
    for (const target of targets) {
        const [program, args] = commandFor(target, { toolchain: toolchain(), time });
        if (ci) console.log(`::group::${target.package} ${target.test}`);
        console.log(`$ ${program} ${args.join(' ')}`);
        const started = Date.now();
        const r = spawnSync(program, args, { cwd: ROOT, env: env(), stdio: 'inherit' });
        const seconds = Math.round((Date.now() - started) / 1000);
        if (ci) console.log('::endgroup::');
        console.log(`${r.status === 0 ? 'passed' : 'FAILED'} in ${seconds} s: ${target.package} ${target.test}`);
        if (r.status !== 0) failed.push(target);
    }
    // Every target of the share runs, so that one failure does not hide another
    for (const target of failed) {
        console.error(`${ci ? '::error::' : ''}fuzzing failed: ${target.package} ${target.test} (the input is in __fuzz__/<test>/crashes/ next to the test)`);
    }
    if (failed.length > 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [command, ...args] = process.argv.slice(2);
    try {
        if (command === 'list' && args.length === 0) {
            needTools();
            for (const t of listTargets()) console.log(`${t.package} ${t.test}`);
        } else if (command === 'run' && (args.length === 1 || (args.length === 3 && args[1] === '-T'))) {
            run(args[0], args[2] ?? TIME);
        } else {
            console.error('usage: node scripts/fuzz.mjs list | run <k>/<n> [-T <time>]');
            process.exit(2);
        }
    } catch (e) {
        console.error(`${ci ? '::error::' : ''}${e.message}`);
        process.exit(1);
    }
}
