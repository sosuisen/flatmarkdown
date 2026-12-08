# flatmarkdown

The Rust crates for Flat Markdown, an outline format with block-delimited items.

Flat Markdown is defined in [SPEC.md](SPEC.md) ([日本語](SPEC_ja.md)).
[example.md](example.md) ([日本語](example_ja.md)) shows the syntax of each extension.

## Crates

| Crate | What it does |
|---|---|
| [flatmarkdown](flatmarkdown/) | Parses a page or an item body into the AST |
| [flatmarkdown-ast](flatmarkdown-ast/) | The AST as Rust types. Reads and writes the JSON AST with serde. It has no Markdown parser |
| [flatmarkdown-ast2html](flatmarkdown-ast2html/) | Renders the AST to HTML. It has no Markdown parser |
| [flatmarkdown-ast2html-wasm](flatmarkdown-ast2html-wasm/) | The WebAssembly build of `flatmarkdown-ast2html`. It is the source of the npm package [flatmarkdown-ast2html](https://www.npmjs.com/package/flatmarkdown-ast2html), and is not on crates.io |

`flatmarkdown` builds its AST with the types of `flatmarkdown-ast`, and returns them.
`flatmarkdown-ast` writes the JSON from them.
So the types are the only place where the shape of the AST is written in Rust.

`flatmarkdown` and `flatmarkdown-ast2html` both depend on `flatmarkdown-ast` only.
They do not depend on each other. Only the tests of `flatmarkdown-ast2html` use the parser.

``rust
let html = flatmarkdown_ast2html::ast_to_html(&flatmarkdown::parse_body("Hello **world**"));
``

The AST is defined in [SPEC_AST.md](SPEC_AST.md) ([日本語](SPEC_AST_ja.md)).
The same AST as TypeScript types is the npm package [flatmarkdown-ast](https://www.npmjs.com/package/flatmarkdown-ast). Its source is the [flatmarkdown-ast-ts](https://github.com/sosuisen/flatmarkdown-ast-ts) repository.

## Versions

All crates always have the same version.
The version is written once, in the `Cargo.toml` at the top of the repository.
The npm package `flatmarkdown-ast2html` has this version too. Its `package.json` repeats the version, and a test compares the two.
The AST made by `flatmarkdown` x.y.z can be read by `flatmarkdown-ast` x.y.z, and rendered by `flatmarkdown-ast2html` x.y.z.

A change of the AST goes into one pull request: the parser, the specification, the types, and the renderer.

A new kind of node is a breaking change, because `Node` of `flatmarkdown-ast` is not `#[non_exhaustive]`.
The version then goes up, for example from 0.4 to 0.5.

## Development

Run these at the top of the repository. They cover all crates.

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets
cargo test --workspace
```

[SPEC.md](SPEC.md) is the source of truth for the format.
[SPEC_AST.md](SPEC_AST.md) is the source of truth for the AST.
The types of `flatmarkdown-ast` hold what the specification defines, and nothing more.
When the AST changes, change the specification first, and then the types and the parser.

GitHub Actions runs the same commands on every pull request and on `main`.
It also runs `cargo package`, to build each published crate from its packaged files.
A third job builds the npm package and runs its tests. See the [README of flatmarkdown-ast2html-wasm](flatmarkdown-ast2html-wasm/README.md) to do the same on your machine.
A change of only `docs/` does not start it. A change of a Markdown file elsewhere does: `SPEC.md` and `example.md` can be the data of a test, and the README of a crate is its doctest.
The commands of the CI are written in one place, `scripts/checks.mjs`; see "Checks before a pull request" below.

The crates need Rust 1.88 or later. This is `rust-version` in the top `Cargo.toml`.
The CI also builds the workspace with Rust 1.88, so that the declared version stays true.
When you raise `rust-version`, change the version of the `msrv` job in `.github/workflows/ci.yml` too. The `msrv` job of `scripts/checks.mjs` reads the version from `Cargo.toml`, and the `guard` job fails while the two differ.

### Checks before a pull request

`scripts/checks.mjs` holds the checks of each job of the CI, in one place.
Each job of `.github/workflows/ci.yml` sets up its tools and then runs `node scripts/checks.mjs run <job>`.
Run the same on your machine:

```sh
node scripts/checks.mjs run rust     # fmt, clippy, test, clippy with facet, package, coverage
node scripts/checks.mjs run npm      # builds the npm package and runs its tests
node scripts/checks.mjs run msrv     # cargo +1.88.0 check
node scripts/checks.mjs run guard    # the tests of the checks and of the hook (node --test)
node scripts/checks.mjs jobs <file>...  # the jobs that a change of the files picks
```

A step needs these, besides Rust with rustfmt and clippy and Node.js:

- `rust`: cargo-llvm-cov and `llvm-tools-preview` (see "Coverage and mutation testing")
- `npm`: wasm-pack and the target `wasm32-unknown-unknown` (`rustup target add wasm32-unknown-unknown`)
- `msrv`: the toolchain of the release of `rust-version` (`rustup toolchain install 1.88.0`; a toolchain installed as `1.88` has another name, and is not used)

A step whose program is not there fails, and says what is missing and how to set it up. No step is skipped, and no step installs anything.

Claude Code runs the hook `.claude/hooks/verify-before-pr.mjs` (set in `.claude/settings.json`) before a Bash or PowerShell command that makes a pull request: `gh pr create` or `gh pr new`, a POST to `.../pulls` or the mutation `createPullRequest` through `gh api`.
It reads gh however it is written: with global flags (`gh -R o/r pr create`), a path or quotes (`/usr/bin/gh`, `"gh"`), words before it (`env`, `sudo`, `time`, `timeout`, `nohup`, `command`, `exec`, `!`), in `{ }`, `if`, `$( )` or backquotes, after a comment or a line continued with `\`.
A command that may run gh in a way the hook cannot read through, such as `bash -c "..."`, `eval`, `xargs`, `find -exec` or a variable (`$c`), counts as one when the words of a pull request (`pr create`, `pr new`, `createPullRequest`) are in what it runs: its own words and the here-documents it reads, or the whole command when it uses a variable.
A command with a control letter (such as NUL) and the words of a pull request counts as one too, and so does a here-document that has those words and no line of its end word (it runs to the end of the command, and may be a `<<` read wrong).
Words that are only written, in quotes, a here-document or a comment, count as nothing. So a commit message made with `"$(cat <<'EOF' ... EOF)"` that tells of `gh pr create` runs no check, even on a working tree with changes.
`gh pr create --help` (or `-h`) runs the checks too: `-h` may be the value of a flag (`--title -h`), so the hook does not tell the help apart.
gh named by a substitution at the name of a command (`` `which gh` pr create ``, `$(which gh) pr create`) counts as one; `echo $(date) pr create` does not.
Some commands that make no pull request count as one, as the hook takes the side of running the checks: `xargs -a list.txt gh issue view`, `bash -c` with a variable in a command whose commit message tells of `gh pr create`, or `sh -c '...' <<'EOF'` with `pr create` in the body. On a working tree with changes they are stopped. Then type the commands one by one.
The hook runs the jobs that the commits of the branch pick, and stops the pull request when a step fails:

- A change of only `docs/` picks no job. A change of only `scripts/` and `.claude/` picks `guard`. Any other change, and a change of `scripts/checks.mjs` or `.github/workflows/ci.yml`, picks every job. A file that was moved counts by its old name and by its new name.
- The checks run on the branch checked out, from the base of the command (`--base` or `-B` of that command only; `main` without it) to HEAD. So the hook stops a pull request when
  - the working tree has changes that are not committed,
  - HEAD is not pushed to the branch of the same name on origin (or to the upstream, when origin has no such branch), unless the same command first runs `git push` of this branch to origin (`git push`, `git push origin HEAD`, `git push -u origin <branch>`; not a dry run, `git -C`, another remote or another branch). The pull request gets the pushed commits, and the hook checks HEAD,
  - `--head` (or `head=` of `gh api`) names another branch, or `gh api` gives no head that the hook can read,
  - the command names this repository from a folder that is not a checkout of it.
- The output of the steps goes to a log in `.git/flatmarkdown-verify/`; `node scripts/checks.mjs log` prints its path. A job that passed on a commit is not run again for it.
- The newer of `main` and the branch is used for the files of the checks (`.claude/hooks/`, `.claude/settings.json`, `scripts/`). When `main` changed them after the branch left it, the hook stops until the branch takes `main` in.
- A hook that fails or runs out of time stops the pull request too: the setting has `"onFailure": "block"` (Claude Code 2.1.295 or later), and the hook exits with 2 on any end but an answer. The hook stops its checks after 29 minutes, a minute before the timeout of 30 minutes. The step that runs then is stopped with what it started (cargo, rustc), and so it is when Claude Code stops the hook: each step runs in a process group of its own, which is stopped as a whole. On Windows, `taskkill /t` stops the tree of the step instead; this was not tried on Windows. A hook that is killed at once (SIGKILL) cannot stop them, and the programs of the step go on; how Claude Code stops a hook is not told in its documents.
- When the reader of the hook throws on a command, the hook stops the command (exit code 2) only when it has the word `gh`, and lets any other command pass: a pull request needs gh, and an error of the reader must not stop `git status` in every session (the developer decided, #92). The word is looked for in the text, without the reader: `gh` alone or after a folder (`/usr/bin/gh`, `C:\bin\gh.exe`), with `.exe`, in any case, or broken by quotes or a backslash (`"gh"`, `\gh`, `g"h"`, `g'h'`, `g\h`). Not in another word: `ghost`, `high`, `--weight`, `sigh-gh`. It misses gh in a variable, in `$'\x67h'` or in a glob. When the hook has no command to look at (an input that is not JSON, no `command`, or one that is not a text), it stops every Bash and PowerShell command. Mend the hook with Edit, which the hook does not stop, and the commands run again.

The hook does not see a pull request made
- by a script file that runs gh (`./make-pr.sh`), by a function or an alias of the shell, or by `Start-Process gh` of PowerShell,
- by an alias of gh (`gh alias set`) or an extension of gh. The hook reads only `gh pr create`, `gh pr new` and `gh api`, and lets any other word after gh pass: the commands of gh change with its releases, so a list of them would run every job before a command of a newer gh, and an alias may stand for any words. No alias of gh is used for this repository,
- by another program than gh: `curl` or another client of the API, `hub`, the web page of GitHub,
- by a Claude Code session that started before the hook was on its checkout, or with `disableAllHooks` or `--settings '{"disableAllHooks": true}'`.
The CI checks such a pull request after it is made.

The `rust` job took about 100 seconds from a cold build on a Linux PC, and `guard` about 20 seconds (2026-12-08). The hook may run for 30 minutes, for slower machines and the first build of the coverage.

`scripts/verification.test.mjs` guards the checks: the floor of the coverage, the crates it measures, the checks of each job and their order, the folders that pick no job, that the CI and the hook use the same list, that no job or step of the CI has `continue-on-error` or `if:`, the setting of the hook as it is (no `disableAllHooks`, `onFailure`, the timeout), and the rules of the fuzzing (see "Fuzzing on `main`": not on a pull request or a schedule, three jobs, a minute each target, no list written by hand, the memory limit of libFuzzer). A change that lowers them fails there, and needs the consent of the developer.

Clippy warnings do not fail the build.
Only the lints in `[workspace.lints]` of the top `Cargo.toml` are errors: `unsafe_code`, `unused_must_use`, `dbg_macro`, `todo`, and `unimplemented`.

### Property tests

Some tests check a property on many inputs with [bolero](https://github.com/camshaft/bolero):

- `flatmarkdown/tests/unclosed_block_properties.rs` and `flatmarkdown/tests/page_properties.rs` check how bodies are closed and split, and that a page is read as the items it was written with.
- `flatmarkdown/tests/parse_properties.rs` checks that `parse_page` and `parse_body` take any text without a panic, that `Page::from_json` reads the JSON of a page back as the same page, and that the level of each item is 1 or more and fits in an `i32`. Its inputs are any text, any bytes, and pages made of the lines of Flat Markdown.
- `flatmarkdown-ast2html/tests/properties.rs` checks the escaping and the tags of the HTML. Its inputs are Markdown given to `parse_body`, and ASTs made at random, with `"`, `<` and `&` in their strings.

The generators of Flat Markdown text that the tests of `flatmarkdown` share are in `flatmarkdown/tests/common/mod.rs`.
The scanners of metadata lines and of hashtags are also given every line of up to six characters of the few characters that they look at (`flatmarkdown/src/page/metadata_scanner_tests.rs` and the tests in `flatmarkdown/src/hashtags.rs`).
Some branches of the scanner of metadata lines need longer lines: a value closed after `\"`, a value with `-->`, a second element, and an ID.
For those, every tail of up to five characters is put after a fixed head, such as ` a="`, and every ID with one character replaced is tried.
These tests try every line, without random inputs, and take less than a second each.
Longer lines of the same characters are made at random.

`cargo test` runs each test with random inputs for about one second.
A failing input is shrunk and printed with its `BOLERO_RANDOM_SEED`.
The inputs saved in `__fuzz__/<test>/corpus/` and `__fuzz__/<test>/crashes/` next to the test file are run too.
For a test in `src/`, `<test>` is the path of its module and its name, joined by `__`, such as `hashtags__tests__hashtag_scanner_splits_longer_texts_of_its_characters_into_parts_that_join_back`.

To run them longer, give the time of each test in milliseconds:

```sh
BOLERO_RANDOM_TEST_TIME_MS=150000 cargo test -p flatmarkdown --test unclosed_block_properties
BOLERO_RANDOM_TEST_TIME_MS=150000 cargo test -p flatmarkdown --test parse_properties
```

[cargo-bolero](https://crates.io/crates/cargo-bolero) fuzzes one test, guided by coverage.
It needs a nightly toolchain, and runs on Linux, macOS, or WSL, not on Windows.
It builds with the `fuzz` profile of the top `Cargo.toml`.

```sh
cargo install cargo-bolero --locked
rustup toolchain install nightly
cargo +nightly bolero test -p flatmarkdown closing_leaves_no_block_open_in_any_text -T 5min
cargo +nightly bolero test -p flatmarkdown a_page_is_read_as_the_items_it_was_written_with -T 3min
cargo +nightly bolero test -p flatmarkdown page_of_flat_markdown_lines_reads_back_from_its_json -T 5min
cargo +nightly bolero test -p flatmarkdown any_bytes_parse_as_a_body -T 5min
cargo +nightly bolero test -p flatmarkdown page::metadata_scanner_tests::metadata_scanner_takes_longer_lines_of_its_characters -T 2min
cargo +nightly bolero test -p flatmarkdown hashtags::tests::hashtag_scanner_splits_longer_texts_of_its_characters_into_parts_that_join_back -T 2min
cargo +nightly bolero test -p flatmarkdown-ast2html the_html_of_any_ast_has_balanced_tags_and_the_text_of_the_ast -T 2min
```

Give the package and the full name of one test, without the name of its file.
For a test in `src/`, the full name starts with the path of its module, as `cargo test` prints it.
`-T` is how long it runs; without it, it runs until you stop it.
The corpus grows by megabytes a minute, so git ignores every `__fuzz__/`, in `src/` too (see `.gitignore`).
When the fuzzer finds a failing input, add it as an example test.

#### Fuzzing on `main`

The workflow `.github/workflows/fuzz.yml` fuzzes every property with cargo-bolero, a minute each, when a commit that changes code reaches `main`: the files under `src/` and `tests/` of the crates, a `Cargo.toml`, `Cargo.lock`, `scripts/fuzz.mjs` and the workflow itself.
It can also be started by hand (Actions → Fuzz → Run workflow).
It does not run on a pull request and on a schedule, and it is not a required check: a failure does not stop a merge, and shows as a failed run of Fuzz on `main`.

`scripts/fuzz.mjs` lists the targets with `cargo bolero list`, so a new property is fuzzed with no change to the workflow.
It splits them into three shares, one for each job, and fuzzes the targets of a share one after another.
An empty list, or a share with no target, fails.
Each job took about 13 minutes on GitHub Actions (2026-12-08): 10 minutes of fuzzing, and the rest to set up and build.
Run the same on your machine (a share takes about 11 minutes, with the first build of each crate):

```sh
node scripts/fuzz.mjs list                # the targets
node scripts/fuzz.mjs run 1/3             # the first of three shares, a minute each target
node scripts/fuzz.mjs run 2/3 -T 10s      # shorter
```

It uses `cargo +nightly`; set `FUZZ_TOOLCHAIN` to use another toolchain, as the workflow does with the nightly of a fixed date.

The corpus (`__fuzz__/<test>/corpus/`) is kept in the cache of GitHub Actions, and the next run goes on from it.
GitHub removes a cache that is not used for 7 days; the fuzzing then starts from nothing.
The memory limit of libFuzzer is left at its default, 2048 MB.

When a target fails (a panic, a timeout, or out of memory), the job fails after the other targets of its share have run, and the input is kept as an artifact of the run, `fuzz-crashes-<share>`.
To make it an example test:

1. Download the artifact (`gh run download <run> -n fuzz-crashes-<share>`), and put the file at the same path in your checkout. The artifact keeps the path: `<crate>/tests/__fuzz__/<test>/crashes/` for a test in `tests/`, and the folder `__fuzz__/` next to the file of the test for a test in `src/`, such as `flatmarkdown/src/__fuzz__/hashtags__tests__<name>/crashes/`.
2. Run the test. It runs the saved inputs, fails on the input, and prints the value that the test was given.
   - A test in `tests/`: `cargo test -p <package> --test <file> <test>`, such as `cargo test -p flatmarkdown --test parse_properties any_text_parses_as_a_body`.
   - A test in `src/`: `cargo test -p <package> --lib <full name>`, such as `cargo test -p flatmarkdown --lib hashtags::tests::<name>`.
3. Write an example test with that value, fix the code, and remove the file.

The nightly of the workflow is fixed, at `nightly-2026-12-07`. To move to a newer one, change both places in `.github/workflows/fuzz.yml` to the same date: `FUZZ_TOOLCHAIN` under `env:` and `toolchain:` of `dtolnay/rust-toolchain`. The `guard` job fails while the two differ.
Try the new nightly on your machine first: `rustup toolchain install nightly-<date>`, then `FUZZ_TOOLCHAIN=nightly-<date> node scripts/fuzz.mjs run 1/3 -T 10s`.

### Coverage and mutation testing

Setup, once:

```sh
rustup component add llvm-tools-preview
cargo install cargo-llvm-cov --locked
cargo install cargo-mutants --locked
```

After a change, read the coverage for the lines no test reaches:

```sh
cargo cov            # a table per file
cargo cov --html     # target/llvm-cov/html/index.html, line by line
```

`cargo cov` measures `flatmarkdown`, `flatmarkdown-ast`, and `flatmarkdown-ast2html`, and fails when less than 90% of the lines are covered.
The lines are counted over the three crates together, because the tests of one crate run the code of another.
The CI runs it too, at the end of the `fmt, clippy, test, package` job.
A line no test reaches is either removed, or given a test of the behaviour that needs it.
`flatmarkdown-ast2html-wasm` is not measured: its code runs only in wasm, and the tests of the npm package run it.
The `cov` alias in `.cargo/config.toml` holds the crates, the floor, and the reasons.

Before a pull request, run the mutation test. The CI does not run it.
Each mutant builds the workspace again and runs all its tests, which take about 7 seconds with the property tests; a mutant that fails a test early takes less.
The workspace has about 530 mutants, which took about 55 minutes in all (2026-12-08). Run them on Linux in 32 shards of about 17 mutants, one shard after another, each in about two minutes.
Each shard writes to a folder of its own, so that the results of all shards stay:

```sh
cargo mutants --list | wc -l       # how many mutants

# All mutants, one shard after another. Do not run the shards at the same time.
rm -rf mutants.out/shards
for k in $(seq 0 31); do
  mkdir -p "mutants.out/shards/$k"
  systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 -p OOMPolicy=continue \
    cargo mutants --shard "$k/32" -o "mutants.out/shards/$k"
done
cat mutants.out/shards/*/mutants.out/missed.txt     # the mutants no test caught
cat mutants.out/shards/*/mutants.out/timeout.txt    # the mutants that timed out

# The mutants of one file
systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 -p OOMPolicy=continue \
  cargo mutants -f flatmarkdown/src/page.rs

# Only the code changed since origin/main
git fetch origin
git diff origin/main...HEAD > /tmp/pr.diff
systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 -p OOMPolicy=continue \
  cargo mutants --in-diff /tmp/pr.diff
```

To run a single shard, run the two lines in the loop with its number in place of `$k`. cargo-mutants needs the folder of `-o` to be there already.

`systemd-run` caps the memory of cargo and the tests at 4 GB.
The timeout of cargo-mutants does not guard the memory: a mutant that stops a loop from moving on can fill all the memory of the machine in seconds.
A mutant of `read_footnote_label` once made a test grow to 14 GB in 13 seconds.
Under the cap, only that test is killed, and the mutant counts as caught.
macOS and Windows have no such cap; there, run few mutants at a time and watch the memory of the tests.

git ignores `mutants.out/`. A run of one file or of the changed code writes its result there, and `mutants.out/missed.txt` lists the mutants no test caught. Such a run first moves the last `mutants.out/`, with the results of the shards in it, to `mutants.out.old/`.
A missed mutant is either removed with its code, or caught by a new or a stronger test.
An equivalent mutant, one that changes no result, is skipped by name in `exclude_re` of `.cargo/mutants.toml`, with the reason why it is equivalent; a new one needs the consent of the developer, and `scripts/verification.test.mjs` fails when the list changes.
`.cargo/mutants.toml` holds the settings: every mutant runs the tests of the whole workspace, and `flatmarkdown-ast2html-wasm` is skipped, as `cargo cov` skips it.
cargo-mutants stops a mutant's tests after 20 seconds, its least timeout; the tests take about 7 seconds.

## Release

1. Set `version` in the `Cargo.toml` at the top of the repository. Set the same version in `flatmarkdown-ast` of `[workspace.dependencies]` in that file, in `flatmarkdown-ast2html` of `flatmarkdown-ast2html-wasm/Cargo.toml`, and in `flatmarkdown-ast2html-wasm/package.json`. Set it in the heading of `docs/workspace.svg` too. If the public functions or the dependencies changed, update the rest of that diagram. Merge the change into `main`.
2. Run `cargo publish --dry-run -p flatmarkdown-ast`.
3. Run `cargo publish -p flatmarkdown-ast`.
4. Run `cargo publish --dry-run -p flatmarkdown`, and then `cargo publish -p flatmarkdown`.
5. Run `cargo publish --dry-run -p flatmarkdown-ast2html`, and then `cargo publish -p flatmarkdown-ast2html`.
6. In `flatmarkdown-ast2html-wasm`, run `npm publish --dry-run`, and then `npm publish`. Both build the package and run its tests first.

`flatmarkdown-ast` goes first, because the other two depend on it.

Publish all three crates and the npm package every time, even when only one of them changed.
A published version cannot be deleted or replaced.

`flatmarkdown-ast2html-wasm` itself is not published to crates.io. Its `Cargo.toml` has `publish = false`.

## License

MIT
