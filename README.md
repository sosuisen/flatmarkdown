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

## Development

See [DEVELOPMENT.md](DEVELOPMENT.md) for the version rule, the checks, and the release steps.

## License

MIT
