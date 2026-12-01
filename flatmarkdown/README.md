# flatmarkdown

Flat Markdown parser — outline format with block-delimited items.

Based on the Flat Markdown specification v0.2: https://github.com/sosuisen/flatmarkdown/blob/main/SPEC.md

## API

### Options

```rust
#[derive(Default)]
pub enum LinkResolution {
    #[default]
    Off,
    On { prefixes: Vec<String> },
}

#[derive(Default)]
pub struct BodyOptions {
    pub link_resolution: LinkResolution,
}
```

`link_resolution` (default: `Off`) — when `On`, enables link and hashtag resolution:

| Input | AST node |
|---|---|
| `[label](<prefix>page.md)`, or with `#id` | `wikilink` |
| `[#tag](<prefix>tag.md)` | `hashtag` |
| `#tag` in text | `hashtag` |

Relative links are matched when the URL starts with one of `prefixes` (for example `../` or `./`) and ends with `.md`. When more than one prefix matches, the longest one is used.

`BodyOptions::relative_page_links()` gives the options for pages that are `.md` files linked to each other by relative paths: the prefixes are `./` and `../`.
Every program that parses the same pages should take the same options, so that the same body always gives the same AST.
Pages laid out another way give their own prefixes.

When `Off`, these links remain as `link` nodes and `#tag` text remains as plain text.

### Functions

| Function | Description |
|---|---|
| `parse_page(input)` | Split a page into items with metadata, as a `Page` ([spec](https://github.com/sosuisen/flatmarkdown/blob/main/SPEC_AST.md)) |
| `parse_page_with(input, opts)` | Same, with explicit `BodyOptions` |
| `parse_body(input)` | Parse an item body to the AST, as a `Node` ([spec](https://github.com/sosuisen/flatmarkdown/blob/main/SPEC_AST.md)) |
| `parse_body_with(input, opts)` | Same, with explicit `BodyOptions` |
| `has_unclosed_block(body)` | Whether an item body ends inside a block that is not closed |
| `close_blocks(body)` | The body with the closing lines of the blocks it ends inside |
| `split_body(body, at)` | Split a body in two before a character, as Enter does. Both parts are closed |
| `body_to_file(body)` | The body as it is written into a page: its blank lines between blocks are lines of one backslash |
| `body_from_file(body)` | The body as it is read from a page: its lines of one backslash are blank lines again |

### Unclosed blocks

Some blocks open with a line and close with a line: fenced code blocks, math blocks, multiline quotes (`>>>`), multiline alerts (`>>> [!NOTE]`), and some HTML blocks, such as `<pre>` and `<!--`.
While such a block is not closed, it runs to the end of the page and takes the items after it.
A program that writes an item body into a page should check it with `has_unclosed_block` first.

`close_blocks` adds the closing lines after the body. A code block is closed with a fence of the same character and length.
`split_body` closes the part before the place. It copies the opening lines of the open blocks to the part after it. The opening line of a multiline alert is copied with its type and title.

### Blank lines in a body

A blank line between two blocks ends an item in a page.
So an editor that lets a user type a blank line inside an item body writes the body with `body_to_file`.
Each blank line before the first block or between two blocks becomes a line of one backslash.
Such a line does not end a paragraph, so the item keeps it.
Blank lines inside a block, such as a list or a code block, are kept. So are blank lines at the end.
Every line made only of backslashes gets one more backslash, also inside a code block.

`body_from_file` takes one backslash away from every line made only of backslashes. It does not look at the blocks.
So `body_from_file(&body_to_file(body))` is always `body`, except that a blank line of spaces comes back empty.

### JSON and HTML

The functions return the types of the [flatmarkdown-ast](https://crates.io/crates/flatmarkdown-ast) crate: a `Node` for an item body, and a `Page` for a page.

- `to_json()` of a `Node` or a `Page` writes the JSON of the specification.
- `ast_to_html` of the [flatmarkdown-ast2html](https://crates.io/crates/flatmarkdown-ast2html) crate renders a `Node` to HTML. This crate does not make HTML.

### Examples

```rust
use flatmarkdown::{parse_body, parse_body_with, parse_page, BodyOptions, LinkResolution};

// Split a page into items. Each top-level block is one item.
// A `<!-- @@ ID key="value" -->` line above a block is its metadata.
let page = parse_page("<!-- @@ 2026-09-27-15-00-16-W3N8ASY plan=\"2026-09-28\" -->\n- [ ] Task1\n\nParagraph");
assert_eq!(page.items.len(), 2);

// Parse one item body (link resolution off)
let ast = parse_body("Hello **world**");
let json = ast.to_json();

// With link resolution enabled
let opts = BodyOptions {
    link_resolution: LinkResolution::On { prefixes: vec!["../".into(), "./".into()] },
};
let ast = parse_body_with("#tag text", &opts);
```

