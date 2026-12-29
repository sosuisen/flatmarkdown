# Flat Markdown Specification v0.2

# Overview

- Flat Markdown is a note format for outliners. It uses Markdown delimited by blocks.
- The smallest unit in an outliner is a single list item.
- An outline is a nested document. A list item may contain another list.
- Markdown is designed for ordinary documents. It uses indentation to express an outline. Deep indentation makes items hard to read and write.
- Flat Markdown expresses an outline without indentation, so items are easy to read and write. Item boundaries match Markdown block boundaries, so items are easy to tell apart visually.

# Document (Page) Structure

```text
page
├── page-metadata?
└── item[]
    ├── item-metadata?
    │   ├── level
    │   ├── id?
    │   └── property[]
    └── body
```

`?` marks an optional element. `[]` marks a list of zero or more elements.

- **Page**
  - Consists of page metadata (page-metadata) and a list of items (item).
  - Page metadata
    - Optional.
    - The region enclosed by `---` at the top of the document is interpreted as YAML front matter and treated as page metadata.
    - Front matter is not an item.
  - Items
    - Outliner items. Written in Markdown.

- **Item**
  - Consists of item metadata (item-metadata) and a body.
  - Item metadata
    - Optional.
    - Written as a single-line HTML comment directly above the body.
    - Holds an indent level (level), an ID (id), and a list of properties (property).
    - The level is required. The ID is optional. The list of properties may be empty.
  - Body
    - Written in Markdown.
    - A line of a page may end with LF, CRLF, or a CR alone, as in CommonMark. Each CRLF and each CR alone is read as LF before anything else is read, inside front matter too. In the body of an item, every line ends with LF, and so does every line of the text that a function gives back.

# Parsing Rules

## Available Syntax

- GitHub Flavored Markdown and the following comrak extensions are available.
  - footnote
    - This includes the inline footnote `^[text]`.
  - alert
  - subtext
  - highlight
  - superscript
  - subscript
  - spoilered_text
  - shortcode
  - math
    - Only the code style `` $`formula`$ `` is math. `$formula$` and `$$formula$$` are plain text.
  - underline
  - wikilink
  - multiline_block_quotes
  - cjk_friendly_emphasis
- Hashtags (`#tag`) are also available. They are not a comrak extension. The Flat Markdown parser finds them itself. See "Tags".
- A task list item may hold any one character in its brackets, as in `- [>]`.
- See [example.md](example.md) for examples of each syntax.
- See [SPEC_AST.md](SPEC_AST.md) for the AST that the parser makes from each syntax.
- Footnotes
  - A footnote reference and its definition may be in different items. They are linked by label. Case is not distinguished: `[^Note]` and `[^note]:` are one footnote.
  - The parser gives an inline footnote a name that starts with `__inline_`. An author must not write such a name by hand, as in `[^__inline_1]`.

## Item Delimiters via Blocks

- Each block element at the shallowest level is treated as an outline item.
  - Blocks nested inside a block are simply part of the body of the outer block.
  - For example, a list parsed as a single `<ul>` or `<ol>` is one item, including any nested lists.
  - Multiple paragraphs inside a block quote are also one item.
- Block boundaries are decided by the Markdown parser.
  - A blank line often becomes a block boundary. However, a blank line is not a condition for an item boundary.
  - For example, a paragraph written directly after a heading with no blank line is still a separate block. So it is a separate item.
  - For example, two consecutive list items form a single list block, with or without a blank line between them. So they are one item.
- All items in a document keep their order in the outline.
- `top_level_blocks` and `split_into_blocks` of the flatmarkdown crate count and split the top-level blocks of one item body in the same way.

## Lines That Produce No Block

- Markdown has lines that the parser reads but that produce no block.
  - Link reference definitions (`[ref]: /url`). The parser only records them in its reference table and leaves no block.
  - Footnote definitions (`[^1]: text`). A referenced definition is a block for the Markdown parser. Flat Markdown still treats it as a line without a block, so that every footnote definition is handled the same way.
- These lines belong to no block. However, they must not be lost after parsing.
- These lines are appended to the body of the previous item.
  - Reference definitions and footnote definitions are normally written after the paragraph that uses them. Keeping them in the previous item lets the reference resolve even when the item body is parsed alone.
  - A footnote reference and its definition may also be in different items. A reference without a definition and a definition without a reference are both kept when the body is parsed alone, so they can be linked by label across items.
  - When the lines sit between a metadata line and its block, they are prepended to the body of that metadata's item. Metadata belongs to the block after it, not to the item before it.
  - When the lines are at the start of the document and there is no previous item, they are prepended to the body of the next block. When the next line is a metadata line, the lines form one item with omitted metadata.
- Example

```markdown
See [site][s].

[s]: https://example.com

Paragraph 2

[^1]: unreferenced
```

- The document above becomes two items.
  - The body of the first item is three lines: `See [site][s].`, a blank line, and `[s]: https://example.com`. `[site][s]` becomes a link even when the body is parsed alone.
  - The body of the second item is three lines: `Paragraph 2`, a blank line, and `[^1]: unreferenced`.

# Metadata

## Position

- Metadata is written as a single-line comment directly above a block at the shallowest level (an outline item).

```markdown
<!-- @ 2026-09-26-18-14-47-32W15WT -->

# Heading 1

Paragraph 1

<!-- @@ 2026-09-26-18-15-30-6VZSYB4 -->


<!-- @@ 2026-09-27-15-00-16-W3N8ASY plan="2026-09-28" -->
- [ ] Task1
```

- Blank lines between a metadata line and its body are ignored (the blank line above `Heading 1` in the example).
- A block without a metadata line is treated as an item whose metadata is omitted (`Paragraph 1` in the example).
- If only blank lines follow a metadata line until the next metadata line or the end of the document, that metadata line is treated as one item with an empty string as its body (the blank lines between `2026-09-26-18-15-30-6VZSYB4` and `2026-09-27-15-00-16-W3N8ASY` in the example).

## Syntax

```markdown
<!-- @@ ID key1="value1" key2="value2" -->
```

- A metadata line starts with `<!-- @` at the beginning of the line and ends with `-->`. No leading whitespace is allowed.
- A metadata line is complete on a single line. A comment spanning multiple lines is not metadata.
- Elements are separated by one or more half-width spaces. A tab is not a separator.
- One or more half-width spaces stand before `-->`. Without a space there, the line is not a metadata line.
- Whitespace after `-->` is allowed, because it cannot be seen in an editor.
- The only required element is one or more consecutive `@` characters.
- The number of `@` characters indicates the indent level. The shallowest level is `@`. An item indented one step to the right is `@@`.
- A line may have at most 4294967295 (`u32::MAX`) `@` characters. A line with more is not a metadata line.
- An item whose metadata is omitted is treated the same as `@`. In other words, when ordinary Markdown is interpreted under the Flat Markdown rules, every item is at the shallowest level.
- ID
  - Optional element. Used for cross-references and synchronization.
  - Placed directly after the `@` characters.
  - The format is HMTID. https://github.com/sosuisen/hmtid
    - A 27-character ID separated by hyphens, including the date and time: `YYYY-MM-DD-hh-mm-ss-XXXXXXX`.
    - The date and time part is digits. The tail is 7 characters of Crockford's Base32 (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`). It has no lower case, and no `I`, `L`, `O`, or `U`.
    - A line whose ID does not have this form is not a metadata line.
- Properties
  - Optional elements. Zero or more may be listed.
  - Written in `key="value"` form. Placed after the ID, or after the `@` characters when there is no ID.
  - A key must not contain whitespace, `=`, or `"`.
  - A value is enclosed in double quotes. This allows a value to contain spaces. Metadata is not meant to be written by hand, so a few extra symbols are acceptable.
  - A `"` inside a value is escaped as `\"`. A `\` is escaped as `\\`. No other escape exists: a `\` before any other character makes the line invalid.
  - A value must not contain `-->`.
  - When the same key is written twice in one metadata line, only the last value is kept.
  - The meaning of each key is defined by the application. Examples include the collapsed state of an item, task details, or any other key-value pair.
- Metadata can be written by hand, but it is designed for automatic input or input through a GUI.

## Invalid Metadata

- The following comments are not metadata. They are treated as body text.
  - A comment that does not start with `<!-- @`.
  - A comment that starts with `<!-- @` but does not follow the syntax above.
  - A comment spanning multiple lines.

# Characteristics of Flat Markdown

- Visual clarity
  - Item boundaries are the same as Markdown block boundaries. Anyone who can read Markdown can tell items apart naturally.
  - When a metadata line sits at the top of an item, the start of the item is even clearer.
- Compatibility
  - Ordinary Markdown documents, such as blog posts, can be handled by an outliner.
  - Because it is standard Markdown, it can be edited and displayed by any Markdown tool. Metadata is an HTML comment, so it does not get in the way of display.
- Ease of data conversion
  - Compatible with the many tools that publish Markdown data to web pages and other formats.
  - Splitting items can be left to the Markdown parser. There is no need to write a custom parser.
  - If you prefer to express outline items as a Markdown list tree, a tool that converts Flat Markdown into a Markdown list tree is easy to build.
- No-indentation philosophy
  - The first idea that comes to mind for expressing an outliner tree in Markdown is a Markdown list tree. It was not adopted.
  - When editing items by hand, it is easy to miscount the leading spaces in a list tree, and every line needs the same number of spaces. Moreover, deep indentation pushes items off the screen on narrow displays such as smartphones. This is inconvenient.
  - Markdown is a general-purpose markup language. It is not necessarily suited to expressing outliner items. However, Markdown has value as an intermediate language in the modern era.
  - Removing indentation solves all of these problems.
  - Removing indentation also brought new advantages.
    - First, the document diff is small when the indentation changes. Only the number of `@` characters in the metadata line changes.
    - When adding metadata to items, a Markdown list tree looks quite confusing. With block delimiters, item boundaries remain clearly distinguishable even after metadata lines are added.
  - The background assumes outliners with namespaces and page units, such as Roam Research and Logseq.
    - Because pages have hierarchy, indentation does not become as deep as in outliners with a single large tree, such as Workflowy.
    - With shallow indentation, the problems of having no visual indentation in Markdown are mitigated.

# Flat Markdown in PetaJournal

## Metadata

- journal-server writes a metadata line for every item. An ID is always assigned.
- The order of properties is not defined by the specification, but journal-server serializes them in a fixed order.

## Task List Interpretation

- For items starting with a GFM task list `- [ ]`, PetaJournal treats the entire item as a task and replaces the bullet with a checkbox.

## Blank Lines in a Body

- A blank line in the middle of a body is written as a line of one backslash only when the blocks before and after it are both paragraphs. A blank line at the start of a body is written as a line of one backslash only when the first block is a paragraph (ADR 070 and ADR 099 of PetaJournal). Such a line does not end a paragraph, so the item does not split.
- When a line of one backslash would change the paragraph after it into another block, such as a setext heading or a table, or would change what the paragraphs read, such as a link reference definition at the start of the paragraph after it that would be text, the blank line is written as it is.
- A line of spaces is a blank line too. When it is written as a line of one backslash, its spaces are not kept. All other blank lines, such as those between a paragraph and another block, inside a list or a code block, and at the end of a body, are written as they are.
- A line made only of backslashes gets one more backslash when it is written, and loses one when it is read. This is also so inside a code block.
- A line may end with LF, CRLF, or a CR alone; all are read as LF. The lines that are written and read end with LF.
- `body_to_file` and `body_from_file` do this.

## Embedding

Embedding format for media, including images:

```markdown
![alt](img.png#w=300&h=240)
![alt](video.mp4#w=640&autoplay)
![alt](https://youtube.com/watch?v=xxx#w=640&start=30)
![alt](doc.pdf#page=3&w=800)
```

The server-side parser adds an embed node to the AST and returns it. Rendering is the responsibility of the frontend.

The part after `#` is split at `&` into properties. See `embed` in [SPEC_AST.md](SPEC_AST.md) for the exact rules.

## Tags

- Can be placed anywhere in the item body. `#tagname`
- Page tags are set as properties in the Front Matter.
- Only the following characters are valid:
  - Unicode alphanumeric characters
    - Based on Rust's char::is_alphanumeric()
    - Kanji: タグ, 日記 — Letter (Lo) → included
    - Hiragana: たぐ — Letter (Lo) → included
    - Katakana: タグ — Letter (Lo) → included
    - Full-width digits: １２３ — Digit (Nd) → included
    - Half-width alphanumerics: abc, 123 — included
    - Punctuation is not included.
  - Three symbols: `-` `_` `/`
  - `/` is not allowed at the beginning or end of a tag name.
    - `#/a` is not a tag.
    - In `#a/`, the tag is `a`. The `/` at the end is plain text.
  - Tag names are written in NFC. The parser does not normalize the text. A combining character ends the tag.
- Tag start conditions
  - `#` at the start of a run of plain text, or following a half-width space (U+0020).
    - A run of plain text starts at the beginning of a line, and also right after inline markup. So `#tag` in `**b**#tag` is a tag, without a space.
    - In `foo#bar` and `C#`, the `#` follows another character of the same text. It is not a tag.
    - A full-width space or a tab before `#` does not start a tag.
    - ==Note: Logseq does not require a half-width space, so this is not compatible.==
  - Can be escaped with a backslash. `\#`
    - `\#` is the only way to write a `#` that is not a tag. The character reference `&#35;` becomes `#` first, so `&#35;tag` is a tag.
  - No tag is made in code, in math, or inside the label of a link or a Wikilink.
- Tag end conditions
  - The rule is simply: the tag ends at any character that is not an allowed character.
    - In `#mytag。next`, the tag is mytag.
    - Japanese punctuation, (), [], etc. naturally terminate the tag.
    - Whitespace characters and the end of the string also terminate the tag.
- Tag semantics
  - Behavior is the same as Logseq. That is, a tag name is equivalent to a Wikilink, and the link target is a page.

## Handling in Markdown Files

Conversion rule: `Tag <---> Markdown link`

- When link resolution is ON
  - `#tagname <---> [#tagname](relative path to the tag page)`
  - The link target is the page whose full path is the tag name. The relative path is built the same way as in "Handling in Markdown Files" under "Wikilink Syntax".
  - Example: `#test` written in `journals/2026-10-12.md` becomes `[#test](../docs/test.md)`.
  - When reading, a Markdown link whose label is `#` followed by the full path of the page is turned back into a tag.
- When link resolution is OFF
  - No conversion

# Wikilink Syntax

- Link to a page
  - Wikilink syntax `[[full path of page name]]`
  - With a label `[[full path of page name|label]]`
- Link to a block
  - `[[full path of page name#id]]`
  - With a label `[[full path of page name#id|label]]`
  - `[[#id]]` is also a Wikilink. It has no page name, only the ID.
- Page names
  - The whitespace around the page name is dropped. This holds for every kind of whitespace, also the full-width space.
  - A Wikilink without a page name is not a Wikilink. `[[]]`, `[[ ]]`, and `[[|label]]` stay plain text.
  - A `#` without a page name and without an ID is no name either. `[[#]]` and `[[#|label]]` stay plain text.
  - A `#` at the end is a part of the page name. `[[C#]]` links to the page `C#`. `[[##]]` stays plain text, because a name of only `#` is no name.
- Labels
  - An empty label is no label. `[[page|]]` is the same as `[[page]]`.

## Handling in Markdown Files

- Conversion rule: `Wikilink <---> Markdown link`

- When link resolution is ON
  - When exporting to Markdown, convert Wikilinks to Markdown links before saving.
  - This is because general Markdown tools cannot handle Wikilinks.
  - In other words, write Wikilinks in the app, but serialize data as Markdown links.
  - The target of the Markdown link is the path of the target file relative to the file being written.
    - This lets the exported file work on its own in a general Markdown tool.
    - Files live in several folders such as `docs/` and `journals/`, so a fixed form like `../full path.md` cannot be resolved.
  - `[[full path of page name]] <---> [full path of page name](relative path)`
  - `[[full path of page name|label]] <---> [label](relative path)`
  - `[[full path of page name#id|label]] <---> [label](relative path#id)`
  - When the relative path contains a character that is not allowed in a Markdown link target, such as a space, wrap it in `<` and `>`. Example: `[My Page](<../My Page.md>)`
  - Example: with files placed as `docs/<full path>.md` and `journals/<date>.md`, `[[Projects/oecha/prd]]` written in `docs/Projects/oecha/index.md` becomes `[Projects/oecha/prd](prd.md)`. `[[2026-10-12]]` in the same file becomes `[2026-10-12](../../../journals/2026-10-12.md)`.
  - When reading, the relative path is resolved from the location of the file and turned back into the full path of the page.
    - When the label equals the full path, the result is a Wikilink without a label.
    - A link that does not resolve to a page file (an external URL, a file that is not a page, and so on) is kept as a Markdown link.
  - Text inside code blocks and inline code is never converted in either direction.
- When link resolution is OFF
  - No conversion

## Link Resolution in the Parser

- The rules above are for the application that reads and writes the Markdown files. In PetaJournal, this is journal-server. It knows where each file is, so it can make and resolve a path relative to the file.
- The flatmarkdown parser does not know where a file is. Its link resolution works on prefixes instead.
  - The caller gives a list of prefixes, such as `./` and `../`.
  - A Markdown link whose target starts with one of the prefixes and ends with `.md` becomes a Wikilink, or a tag. The prefix and `.md` are removed, and the rest is the page path.
  - When more than one prefix matches, the longest one is used.
  - A link whose label is `#` followed by the page path becomes a tag: `[#test](../test.md)` is the tag `#test`.
    - The page path must follow the rules of a tag name. `[#a b](<../a b.md>)` becomes a Wikilink with the label `#a b`, because `#a b` cannot be written as a tag.
    - A link with a `#id` fragment becomes a Wikilink, not a tag.
  - Every other link is kept as a Markdown link. This includes an external URL, a file that is not `.md`, and a path without a prefix such as `prd.md`.
  - A link to a `.md` file without a name, such as `[x](../.md)`, is kept as a Markdown link.
  - A link with an escaped `\#` in its page path is kept as a Markdown link.
  - The parser does not check the page path. `..` stays as it is: the page path of `../../journals/2026-10-12.md` with the prefix `../` is `../journals/2026-10-12`.
- So the parser alone does not turn a path relative to a file back into the full path of a page. An application that needs the full path must resolve the path itself, before or after it calls the parser.
- When link resolution is OFF, which is the default of the parser, no link is converted. The parser does not make tags from `#tag` either.
- See "Body Preprocessing" in [SPEC_AST.md](SPEC_AST.md) for the exact rules.

## Path Handling

- Obsidian allows omitting the folder path when there is no other file with the same name.
- Using full paths like Logseq seems simpler and better.
  - Therefore, when a folder changes, all links are rewritten.
  - This also makes conversion between Wikilinks and Markdown links easier.
