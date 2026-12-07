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
The CI runs it too, after `cargo test`.
A line no test reaches is either removed, or given a test of the behaviour that needs it.
`flatmarkdown-ast2html-wasm` is not measured: its code runs only in wasm, and the tests of the npm package run it.
The `cov` alias in `.cargo/config.toml` holds the crates, the floor, and the reasons.

Before a pull request, run the mutation test. The CI does not run it.
Each mutant builds the workspace again and runs all its tests, about 2 seconds a mutant on a fast machine.
The workspace has about 500 mutants. Run them in parts on Linux, one part after another, such as in 16 shards of about 32 mutants, each in a minute or two:

```sh
cargo mutants --list | wc -l       # how many mutants

# One of 16 shards; run 0/16 to 15/16. Each shard replaces mutants.out/.
systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 -p OOMPolicy=continue \
  cargo mutants --shard 0/16

# The mutants of one file
systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 -p OOMPolicy=continue \
  cargo mutants -f flatmarkdown/src/page.rs

# Only the changed code
git diff main...HEAD > /tmp/pr.diff
systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 -p OOMPolicy=continue \
  cargo mutants --in-diff /tmp/pr.diff
```

`systemd-run` caps the memory of cargo and the tests at 4 GB.
The timeout of cargo-mutants does not guard the memory: a mutant that stops a loop from moving on can fill all the memory of the machine in seconds.
A mutant of `read_footnote_label` once made a test grow to 14 GB in 13 seconds.
Under the cap, only that test is killed, and the mutant counts as caught.
macOS and Windows have no such cap; there, run few mutants at a time and watch the memory of the tests.

The result is in `mutants.out/`, which git ignores; `mutants.out/missed.txt` lists the mutants no test caught.
A missed mutant is either removed with its code, or caught by a new or a stronger test.
`.cargo/mutants.toml` holds the settings: every mutant runs the tests of the whole workspace, the timeout is twice the time of the tests, and `flatmarkdown-ast2html-wasm` is skipped, as `cargo cov` skips it.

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
