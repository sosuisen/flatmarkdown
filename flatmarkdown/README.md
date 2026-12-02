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
| `body_to_file(body)` | The body as it is written into a page: its blank lines between two paragraphs are lines of one backslash |
| `body_from_file(body)` | The body as it is read from a page: its lines of one backslash are blank lines again |
| `top_level_blocks(body)` | The number of top-level blocks of a body: the number of items it is in a page |
| `split_into_blocks(body)` | A body cut into its top-level blocks, as a page cuts it into items. Each part is closed |

### Unclosed blocks

Some blocks open with a line and close with a line: fenced code blocks, math blocks, multiline quotes (`>>>`), multiline alerts (`>>> [!NOTE]`), and some HTML blocks, such as `<pre>` and `<!--`.
While such a block is not closed, it runs to the end of the page and takes the items after it.
A program that writes an item body into a page should check it with `has_unclosed_block` first.

`close_blocks` adds the closing lines after the body. A code block is closed with a fence of the same character and length.
`split_body` closes the part before the place. It copies the opening lines of the open blocks to the part after it. The opening line of a multiline alert is copied with its type and title.

### Blank lines in a body

A blank line between two blocks ends an item in a page.
So an editor that lets a user type a blank line inside an item body writes the body with `body_to_file`.
Each blank line between two paragraphs becomes a line of one backslash, however many there are.
Such a line does not end a paragraph, so the two paragraphs are one paragraph in the page, and the item keeps them.
Blank lines before the first block become lines of one backslash too, when that block is a paragraph.

All other blank lines are written as they are: those between a paragraph and another block, between two other blocks, inside a block, such as a list or a code block, and at the end.
A blank line between two blocks ends the item there, so a page splits such a body into one item per block.

`body_to_file` reads the body again with the lines of one backslash.
When the paragraphs around them would not be one paragraph, or would not read as they did, the blank lines are kept.
For example, in `"a\n\n==="` a line of one backslash would make a setext heading, and in `"a\n\n|-|"` a table.
In `"a\n\n[x]: /u\nb"` the link reference definition would be text of the paragraph, and `[x]` would be no link.
The paragraphs are compared by their text and their inline nodes, without line breaks and backslashes.

Every line made only of backslashes gets one more backslash, also inside a code block.

`body_from_file` takes one backslash away from every line made only of backslashes. It does not look at the blocks.
So `body_from_file(&body_to_file(body))` is always `body`, except that a blank line of spaces that became a line of one backslash comes back empty.

### Top-level blocks

An item has one top-level block. A body of more blocks is more items when it is written into a page.
`top_level_blocks` counts the blocks of a body, and `split_into_blocks` cuts the body into them.
Both write the body into a page and split it with the same code as `parse_page`, so they always agree with it.
`top_level_blocks(body)` is the length of `split_into_blocks(body)`.

Both take the body as it is written into a page, the result of `body_to_file`: a blank line between two paragraphs is a line of one backslash.
They do not convert it.
A blank line still ends a paragraph, so `"para one\n\npara two"` is two blocks, and `body_to_file` of it is one.

- A footnote definition or a link reference definition is no block of its own. It goes with the block before it, as in a page.
- An empty body, or a body of whitespace only, has no block.
- A body that starts with `---` is not front matter.
- A block that is not closed takes the rest of the body, as in a page. `split_into_blocks` closes it with `close_blocks`, so every part is closed.
- A line of one backslash between two blocks, as a page written before 0.11.1 may have, begins the paragraph after it, so it stays in the part of that block.
  Blank lines at the start and at the end of a part are left out, as `parse_page` leaves them out of an item. No other line is lost.
- A line that reads as an item metadata line, such as `<!-- @ -->`, starts a part, as it starts an item in a page. It stays at the top of the part.

Read back as an item body, each part is one block.
One case is not: a table takes its header row from the last line of the paragraph above it.
When that line alone would be another block, such as the `*` of an empty list item, the part of the table is two blocks.

```rust
use flatmarkdown::{body_to_file, split_into_blocks, top_level_blocks};

assert_eq!(top_level_blocks("para one\n\npara two"), 2);
assert_eq!(top_level_blocks(&body_to_file("para one\n\npara two")), 1);
assert_eq!(split_into_blocks("# Heading\nPara"), ["# Heading", "Para"]);
```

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

