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
A change of only Markdown files or `docs/` does not start it.

The crates need Rust 1.88 or later. This is `rust-version` in the top `Cargo.toml`.
The CI also builds the workspace with Rust 1.88, so that the declared version stays true.
When you raise `rust-version`, change the version of the `msrv` job in `.github/workflows/ci.yml` too.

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
