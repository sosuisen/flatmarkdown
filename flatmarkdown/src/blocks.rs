//! The blocks of an item body as a page reads them. An item has one top-level block, so a body
//! of more blocks is more items in a page. A block that opens with a line and closes with a
//! line, such as a fenced code block, runs to the end of the page while it is not closed, and
//! takes the items after it.

use crate::ast::options;
use crate::line_breaks::{normalized, normalized_place};
use crate::page::split_page;
use crate::parse_page;
use comrak::nodes::{AstNode, NodeValue};
use comrak::{Arena, parse_document};

/// The metadata line that is put before a body to read it as a page. It keeps a body that
/// starts with `---` from being front matter.
const BEFORE: &str = "<!-- @ -->";

/// The metadata line of the item that is put after a body to see whether the body takes it.
const AFTER: &str = "<!-- @ unclosed=\"after\" -->\nafter";

/// Whether `body` ends inside a block that is still open, such as a fenced code block without
/// its closing fence. Such a body takes the items after it when it is written into a page.
pub fn has_unclosed_block(body: &str) -> bool {
    // `body` is not normalized here: `parse_page` reads every line break of the page as LF. A CR
    // at the end of `body` and the LF after it are then one line break, not two, but the blank
    // line after the body is still there, so the page is read the same
    let page = parse_page(&format!("{BEFORE}\n{body}\n\n{AFTER}\n"));
    !page.items.last().is_some_and(|item| {
        item.body == "after"
            && item
                .properties
                .get("unclosed")
                .is_some_and(|v| v == "after")
    })
}

/// The number of top-level blocks of `body`: the number of items that `parse_page` makes of
/// `body` when it is written into a page. It is the length of [`split_into_blocks`].
///
/// `body` is taken in the form that is written into a page, as [`body_to_file`] gives it:
/// a blank line between two paragraphs is a line of one backslash. Such a line does not end a
/// paragraph. A blank line does, so a body with blank lines between paragraphs may count more
/// blocks than it is shown with. The body is not converted here.
///
/// A footnote definition is no block of its own: it is counted with the block before it, as
/// `parse_page` puts it into the item before it. An empty body, or one of whitespace only, has
/// no block. A body that starts with `---` is not front matter. An unclosed block, such as a
/// code block without its closing fence, takes the rest of the body as one block, as in a page.
///
/// [`body_to_file`]: crate::body_to_file
pub fn top_level_blocks(body: &str) -> usize {
    blocks(&normalized(body)).len()
}

/// `body` cut into its top-level blocks, in order, as `parse_page` cuts it into items when it
/// is written into a page. Read back as an item body, each part has one top-level block.
///
/// `body` is taken in the form that is written into a page, as for [`top_level_blocks`], and
/// so are the parts. A line of backslashes stays in the part of the block that reads it: a line
/// of one backslash between two blocks, as a page written before flatmarkdown 0.11.1 may have,
/// begins the paragraph after it. Blank lines at the start
/// and at the end of a part are left out, as `parse_page` leaves them out of an item, and so
/// are blank lines right after a metadata line. No other line is lost. A footnote definition or
/// a link reference definition stays in the part before it. A line that reads as an item
/// metadata line, such as `<!-- @ -->`, starts a part, and stays at the top of it.
///
/// Each part is closed with [`close_blocks`]. Only the last part can be unclosed: a block that
/// is not closed takes the rest of the body, so it gets its closing lines after it.
///
/// A table takes its header row from the last line of the paragraph above it. When that line
/// alone would be another block, such as the `*` of an empty list item, the part of the table
/// is two blocks when it is read again.
pub fn split_into_blocks(body: &str) -> Vec<String> {
    blocks(&normalized(body))
        .iter()
        .map(|part| close_blocks(part))
        .collect()
}

/// The top-level blocks of `body` as `parse_page` splits it into items, each with its
/// metadata line. The blocks are not closed.
fn blocks(body: &str) -> Vec<String> {
    let page = format!("{BEFORE}\n{body}\n");
    let lines: Vec<&str> = page.lines().collect();
    split_page(&page)
        .1
        .into_iter()
        // The line at 0 is BEFORE, which is no line of the body
        .map(|item| match item.meta_line {
            Some(line) if line > 0 && item.body.is_empty() => lines[line].to_string(),
            Some(line) if line > 0 => format!("{}\n{}", lines[line], item.body),
            _ => item.body,
        })
        // The item of BEFORE is empty when the body has no block before its first metadata line
        .filter(|part| !part.is_empty())
        .collect()
}

/// `body` with the closing lines of the blocks it ends inside, so that it takes no item after
/// it. A body that ends inside no block is given back as it is, with each CRLF and each CR alone
/// as LF, as every function of this crate reads them.
pub fn close_blocks(body: &str) -> String {
    let body = normalized(body);
    closed(&body, &open_blocks(&body))
}

/// Splits `body` before its character `at`, as Enter splits an item. When the place is inside
/// blocks, the part before it gets their closing lines, and the part after it gets their
/// opening lines: each part is a whole body that takes no item after it.
///
/// A place inside an opening line, such as between the backticks of a fence, leaves the
/// closing line of the block alone in the part after it, where it opens a block. That part is
/// closed too, so the promise holds for any place.
///
/// `at` counts the characters of `body` as it is given: a CRLF is two of them. The parts have
/// LF as their line breaks, and a place between the CR and the LF of a CRLF is the place after
/// that line break.
pub fn split_body(body: &str, at: usize) -> (String, String) {
    let at = normalized_place(body, at);
    let body = normalized(body);
    let place = body.char_indices().nth(at).map_or(body.len(), |(i, _)| i);
    let (before, after) = body.split_at(place);
    let open = open_blocks(before);
    let mut after_lines: Vec<&str> = open.iter().map(|block| block.opening.as_str()).collect();
    after_lines.push(after);
    (closed(before, &open), close_blocks(&after_lines.join("\n")))
}

/// A block that a body ends inside: the line that opened it, and a line that closes it.
struct OpenBlock {
    opening: String,
    closing: String,
}

/// `body` with the closing lines of `open`, the innermost first.
fn closed(body: &str, open: &[OpenBlock]) -> String {
    open.iter().rev().fold(body.to_string(), |text, block| {
        format!("{text}\n{}", block.closing)
    })
}

/// The blocks that `body` ends inside, the outermost first.
fn open_blocks(body: &str) -> Vec<OpenBlock> {
    if !has_unclosed_block(body) {
        return Vec::new();
    }
    let lines: Vec<&str> = body.lines().collect();
    let arena = Arena::new();
    // A page has a line break after the body. Without it, a line such as `<pre` at the end is
    // read as a paragraph, and not as the HTML block it is in the page
    let root = parse_document(&arena, &format!("{body}\n"), &options(false));
    // An open block takes everything after it, so it is the last block of the body. The parser
    // moves the referenced footnote definitions after it, even those inside it
    let Some(last) = root
        .reverse_children()
        .find(|node| !matches!(node.data.borrow().value, NodeValue::FootnoteDefinition(_)))
    else {
        return Vec::new();
    };
    let value = last.data.borrow().value.clone();
    let quote = match value {
        NodeValue::MultilineBlockQuote(quote) => {
            let marks = ">".repeat(quote.fence_length);
            OpenBlock {
                opening: marks.clone(),
                closing: marks,
            }
        }
        // The type and the title are copied with the marks, as the info string of a fence is.
        // `alert.multiline` is always true here. `has_unclosed_block` holds only when a fence, an
        // HTML block or a `>>>` at the top level (or inside a top-level `>>>`) stays open past the
        // blank line and the line at column 0 after the body. That block takes the rest of the
        // body, so it is the last block, and a one-line alert (`> [!NOTE]`) never is. The guard
        // stays as it reads; cargo-mutants skips its mutant to `true` as equivalent (#89)
        NodeValue::Alert(alert) if alert.multiline => OpenBlock {
            opening: first_line(last, &lines).trim_start().to_string(),
            closing: ">".repeat(alert.fence_length),
        },
        _ => return open_block(last, &lines).into_iter().collect(),
    };
    // A block inside it can be open too. A `>>>` inside it closes it, so no quote is inside
    // another: two levels at most. A `>>>` closes an alert even inside a code block, but the
    // code block is closed too, so that a split part keeps its code in a code block
    let mut open = vec![quote];
    open.extend(
        last.last_child()
            .and_then(|inner| open_block(inner, &lines)),
    );
    open
}

/// `node` as an open block, or `None` when it is closed or is no block that closes with a line.
fn open_block<'a>(node: &'a AstNode<'a>, lines: &[&str]) -> Option<OpenBlock> {
    let first_line = first_line(node, lines);
    match &node.data.borrow().value {
        NodeValue::CodeBlock(code) if code.fenced && !code.closed => Some(OpenBlock {
            opening: first_line.trim_start().to_string(),
            closing: char::from(code.fence_char)
                .to_string()
                .repeat(code.fence_length),
        }),
        NodeValue::HtmlBlock(html) => {
            let (opening, closing) = html_marks(html.block_type, first_line)?;
            // The block ends at the first line with its closing text, in any case, as `</PRE>`
            let literal = html.literal.to_ascii_lowercase();
            (!literal.contains(closing.as_str())).then_some(OpenBlock { opening, closing })
        }
        _ => None,
    }
}

/// The line of `lines` that `node` starts on.
fn first_line<'s>(node: &AstNode<'_>, lines: &[&'s str]) -> &'s str {
    lines
        .get(node.data.borrow().sourcepos.start.line.saturating_sub(1))
        .copied()
        .unwrap_or("")
}

/// The text that opens an HTML block of `block_type` on its `first_line`, and the text that
/// ends it, for the kinds that end with a text and not with a blank line.
fn html_marks(block_type: u8, first_line: &str) -> Option<(String, String)> {
    let first = first_line.trim_start();
    let marks = |opening: &str, closing: &str| Some((opening.to_string(), closing.to_string()));
    match block_type {
        1 => {
            let lower = first.to_ascii_lowercase();
            let tag = ["pre", "script", "style", "textarea"]
                .into_iter()
                .find(|tag| lower.starts_with(&format!("<{tag}")))?;
            // The tag with its attributes, without the text after it on the line
            let opening = first.find('>').map_or(first, |end| &first[..=end]);
            Some((opening.to_string(), format!("</{tag}>")))
        }
        2 => marks("<!--", "-->"),
        3 => marks("<?", "?>"),
        4 => {
            let name_end = first
                .char_indices()
                .skip(2)
                .find(|(_, c)| !c.is_ascii_alphabetic())
                .map_or(first.len(), |(i, _)| i);
            Some((first[..name_end].to_string(), ">".to_string()))
        }
        5 => marks("<![CDATA[", "]]>"),
        _ => None,
    }
}
