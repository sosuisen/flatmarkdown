//! Blank lines of an item body, written into a page as lines of one backslash (ADR 070 and
//! ADR 099 of PetaJournal). A blank line between two blocks would end the item in a page. A line
//! of one backslash is no blank line, so the item keeps it. Only the blank lines between two
//! paragraphs are written so: a paragraph takes such a line as one of its own lines, while it
//! would change the shape of other blocks.

use crate::ast::options;
use crate::page::{lines_with_breaks, source_lines};
use comrak::arena_tree::NodeEdge;
use comrak::nodes::{AstNode, NodeValue};
use comrak::{Arena, parse_document};
use std::ops::RangeInclusive;

/// The line that stands for a blank line in a page.
const BLANK: &str = "\\";

/// `body` as it is written into a page. A blank line between two top-level paragraphs is a
/// line of one backslash, and so are all the blank lines when there are more of them. So are the
/// blank lines at the start of the body when its first block is a paragraph. Every line of
/// backslashes gets one more, so that it is not read as a blank line.
///
/// A line of one backslash does not end a paragraph, so the two paragraphs are one paragraph in
/// the page, and the item does not split there. All other blank lines are written as they are:
/// those between a paragraph and another block, between two other blocks, inside a block, and
/// at the end. In a page, a blank line between two blocks ends the item.
///
/// The body is read again with the backslash lines. When the paragraphs around the blank lines
/// would not be one paragraph, or would not read as they did, the blank lines are kept. A line
/// of one backslash may make the paragraph after it into another block: `a`, a blank line and
/// `===` would be a setext heading, and `|-|` after it would be the delimiter row of a table.
/// It may also change what the paragraph after it reads: a link reference definition at its
/// start, as `[x]: /u`, would be text of the paragraph, and `[x]` would be no link.
///
/// A line may end with LF, CRLF, or a CR alone, as the parser reads them all as the end of a
/// line. Each line keeps its line break.
///
/// [`body_from_file`] does not look at the blocks, so any body comes back as it was, except
/// that a blank line of spaces that became a line of one backslash comes back empty.
pub fn body_to_file(body: &str) -> String {
    let blocks = blocks(body);
    let (lines, breaks): (Vec<&str>, Vec<&str>) = lines_with_breaks(body).into_iter().unzip();
    let mut lines: Vec<String> = lines.into_iter().map(escaped).collect();
    // The lines of the paragraph that the last joined run made
    let mut joined: Option<RangeInclusive<usize>> = None;
    for run in blank_runs(body, &blocks) {
        let Some(paragraph) = joined_paragraph(&run, &blocks, joined.as_ref()) else {
            continue;
        };
        if join(&mut lines, run, &paragraph) {
            joined = Some(paragraph);
        }
    }
    // Each line keeps its line break, as it is: a page reads any of them as the end of a line
    lines
        .iter()
        .zip(breaks)
        .map(|(line, line_break)| format!("{line}{line_break}"))
        .collect()
}

/// `line` with one more backslash when it is a line of backslashes, so that it is not read as
/// a blank line.
fn escaped(line: &str) -> String {
    if is_backslashes(line) {
        format!("{line}{BLANK}")
    } else {
        line.to_string()
    }
}

/// The lines that one paragraph takes when the blank lines of `run` are backslash lines: from
/// the paragraph before `run`, or from the start of the body, to the end of the paragraph after
/// `run`. `None` when `run` does not lie right between two paragraphs, nor right before the
/// first one. `joined` is the paragraph that the run before made, which the paragraph before
/// `run` may be the end of.
fn joined_paragraph(
    run: &RangeInclusive<usize>,
    blocks: &[Block],
    joined: Option<&RangeInclusive<usize>>,
) -> Option<RangeInclusive<usize>> {
    let paragraph = |test: &dyn Fn(&RangeInclusive<usize>) -> bool| {
        blocks
            .iter()
            .find(|block| block.paragraph && test(&block.lines))
            .map(|block| block.lines.clone())
    };
    let after = paragraph(&|lines| *lines.start() == run.end() + 1)?;
    let first = if *run.start() == 0 {
        0
    } else {
        let before = paragraph(&|lines| lines.end() + 1 == *run.start())?;
        match joined {
            Some(joined) if joined.end() == before.end() => *joined.start(),
            _ => *before.start(),
        }
    };
    Some(first..=*after.end())
}

/// Writes the blank lines of `run` in `lines` as backslash lines, when the page then reads
/// `paragraph` as one paragraph, with the content of the paragraphs it had before. Otherwise
/// `lines` is left as it was. Whether the backslash lines were written.
///
/// The page is read again, and not guessed from the lines: a backslash line may make the
/// paragraph after it into another block, such as a setext heading or a table, or make a link
/// reference definition at its start into text. The content is that of the page before this
/// run is written, so that only what this run changes is compared.
fn join(
    lines: &mut [String],
    run: RangeInclusive<usize>,
    paragraph: &RangeInclusive<usize>,
) -> bool {
    let unjoined = blocks(&lines.join("\n"));
    let kept: Vec<String> = lines[run.clone()].to_vec();
    for line in &mut lines[run.clone()] {
        *line = BLANK.to_string();
    }
    let one_paragraph = Block {
        lines: paragraph.clone(),
        paragraph: true,
        content: content_of_lines(&unjoined, paragraph),
    };
    let joins = blocks(&lines.join("\n")).contains(&one_paragraph);
    if !joins {
        lines[run].clone_from_slice(&kept);
    }
    joins
}

/// The content of the blocks of `blocks` that start in `lines`, one after the other.
fn content_of_lines(blocks: &[Block], lines: &RangeInclusive<usize>) -> String {
    blocks
        .iter()
        .filter(|block| lines.contains(block.lines.start()))
        .map(|block| block.content.as_str())
        .collect()
}

/// `body` as it is read from a page: each line of backslashes loses one, so that a line of one
/// backslash is a blank line again.
pub fn body_from_file(body: &str) -> String {
    lines_with_breaks(body)
        .into_iter()
        .flat_map(|(line, line_break)| {
            let line = if is_backslashes(line) {
                &line[BLANK.len()..]
            } else {
                line
            };
            [line, line_break]
        })
        .collect()
}

/// Whether `line` is one backslash or more, and nothing else.
fn is_backslashes(line: &str) -> bool {
    !line.is_empty() && line.chars().all(|c| c == '\\')
}

/// A top-level block of a body: its lines, 0-based, whether it is a paragraph, and what it reads
/// as (see [`content`]).
#[derive(PartialEq)]
struct Block {
    lines: RangeInclusive<usize>,
    paragraph: bool,
    content: String,
}

/// The top-level blocks of `body`, as `parse_page` reads them.
fn blocks(body: &str) -> Vec<Block> {
    let arena = Arena::new();
    let root = parse_document(&arena, &format!("{body}\n"), &options(false));
    root.children()
        .map(|node| Block {
            lines: line_range(node),
            paragraph: matches!(node.data.borrow().value, NodeValue::Paragraph),
            content: content(node),
        })
        .collect()
}

/// What `node` reads as: its text and its inline nodes, nested as they are, without its line
/// breaks. Two paragraphs joined with backslash lines read as the two one after the other, as
/// long as the backslash lines change nothing else. A link reference definition is no node, so
/// it is not in the content until it is read as text.
fn content<'a>(node: &'a AstNode<'a>) -> String {
    node.children()
        .flat_map(|child| child.traverse())
        .filter_map(|edge| match edge {
            NodeEdge::Start(inner) => match &inner.data.borrow().value {
                NodeValue::SoftBreak | NodeValue::LineBreak => None,
                // A line of backslashes reads otherwise at the end of a paragraph than inside
                // it, as its last backslash breaks the line there. Such lines are kept apart by
                // body_from_file, so the backslashes are left out of the comparison
                NodeValue::Text(text) => Some(text.replace('\\', "")),
                value => Some(format!("{value:?}(")),
            },
            NodeEdge::End(inner) => match &inner.data.borrow().value {
                NodeValue::SoftBreak | NodeValue::LineBreak | NodeValue::Text(_) => None,
                _ => Some(")".to_string()),
            },
        })
        .collect()
}

/// The runs of blank lines of `body` that are outside every block, the first first.
fn blank_runs(body: &str, blocks: &[Block]) -> Vec<RangeInclusive<usize>> {
    let mut runs: Vec<RangeInclusive<usize>> = Vec::new();
    for (index, line) in source_lines(body).into_iter().enumerate() {
        if !line.trim().is_empty() || blocks.iter().any(|block| block.lines.contains(&index)) {
            continue;
        }
        match runs.last_mut() {
            Some(run) if *run.end() + 1 == index => *run = *run.start()..=index,
            _ => runs.push(index..=index),
        }
    }
    runs
}

/// The lines of `node`, 0-based.
fn line_range<'a>(node: &'a AstNode<'a>) -> RangeInclusive<usize> {
    let pos = node.data.borrow().sourcepos;
    pos.start.line.saturating_sub(1)..=pos.end.line.saturating_sub(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;
    use std::mem::{Discriminant, discriminant};

    /// A top-level block with its kind: the kind of its node, as `Paragraph` or `Heading`.
    struct KindedBlock {
        lines: RangeInclusive<usize>,
        kind: Discriminant<NodeValue>,
    }

    /// The top-level blocks of `text` with their kinds, in the order of their lines. Footnote
    /// definitions are left out: the parser moves them to the end, even from inside a block.
    fn kinded_blocks(text: &str) -> Vec<KindedBlock> {
        let arena = Arena::new();
        let root = parse_document(&arena, &format!("{text}\n"), &options(false));
        root.children()
            .filter(|node| !matches!(node.data.borrow().value, NodeValue::FootnoteDefinition(_)))
            .map(|node| KindedBlock {
                lines: line_range(node),
                kind: discriminant(&node.data.borrow().value),
            })
            .collect()
    }

    /// What the whole of `text` reads as: its text without backslashes, and the URL of each link,
    /// in order. Line breaks and the shapes of the blocks are left out. The backslashes are left
    /// out, as a line of backslashes reads otherwise at the end of a paragraph than inside it.
    fn reading(text: &str) -> String {
        let arena = Arena::new();
        let root = parse_document(&arena, &format!("{text}\n"), &options(false));
        root.descendants()
            .filter_map(|node| match &node.data.borrow().value {
                NodeValue::Text(text) => Some(text.replace('\\', "")),
                NodeValue::Link(link) => Some(format!("<{}>", link.url)),
                _ => None,
            })
            .collect()
    }

    /// Whether the lines of `body` from `from` up to `to`, `to` not included, are all blank.
    fn blank_between(body: &[&str], from: usize, to: usize) -> bool {
        body[from..to].iter().all(|line| line.trim().is_empty())
    }

    /// Lines of the top-level blocks, of their marks, of text, and blank lines. A few are two
    /// lines, so that a paragraph that starts with a definition comes often.
    fn any_line() -> impl Strategy<Value = &'static str> {
        prop::sample::select(vec![
            "",
            "",
            "",
            " ",
            "a",
            "b c",
            "\\",
            "\\\\",
            "# h",
            "===",
            "=",
            "--",
            "---",
            "***",
            "- a",
            "1. a",
            "- [ ] t",
            "> a",
            ">>>",
            "> [!NOTE]",
            "```",
            "    x",
            "<div>",
            "<!-- @ -->",
            "|a|",
            "|-|",
            "x|y",
            "[x]: /u",
            // A paragraph that starts with a link reference definition
            "[x]: /u\n[x]",
            "[x]: /u\nb",
            "[x]",
            "see [x]",
            "*a",
            "b*",
            "[^1]: n",
            "a[^1]",
            "$$",
            "-# s",
        ])
    }

    proptest! {
        // どの本文でも、ページに書く形の最上位のブロックは、元の本文のブロックのうち、空行だけを挟んで続く段落の組を1つにまとめたものと、種類も順序も同じである（ADR 099）。
        #[test]
        fn the_blocks_of_the_page_are_those_of_the_body_with_joined_paragraphs(
            lines in prop::collection::vec(any_line(), 0..14),
        ) {
            let body = lines.join("\n");
            // An element may be two lines
            let lines: Vec<&str> = body.split('\n').collect();
            let paragraph = discriminant(&NodeValue::Paragraph);
            let original = kinded_blocks(&body);
            let page = kinded_blocks(&body_to_file(&body));

            let mut taken = 0;
            for block in &page {
                let joined: Vec<&KindedBlock> = original
                    .iter()
                    .filter(|o| block.lines.contains(o.lines.start()))
                    .collect();
                let (Some(first), Some(last)) = (joined.first(), joined.last()) else {
                    return Err(TestCaseError::fail(format!("a new block at {:?}", block.lines)));
                };
                prop_assert_eq!(block.kind, first.kind);
                prop_assert_eq!(block.lines.end(), last.lines.end());
                // Blank lines at the start of the body join the first paragraph
                let start = *block.lines.start();
                prop_assert!(
                    start == *first.lines.start()
                        || (start == 0 && block.kind == paragraph
                            && blank_between(&lines, 0, *first.lines.start()))
                );
                for pair in joined.windows(2) {
                    prop_assert_eq!(pair[0].kind, paragraph);
                    prop_assert_eq!(pair[1].kind, paragraph);
                    prop_assert!(blank_between(&lines, pair[0].lines.end() + 1, *pair[1].lines.start()));
                }
                taken += joined.len();
            }
            prop_assert_eq!(taken, original.len());
        }

        // どの本文でも、ページに書く形は、元の本文と同じ文とリンクを読む。参照の定義が段落の文になったり、リンクが消えたりしない。
        #[test]
        fn the_page_reads_the_same_text_and_links_as_the_body(
            lines in prop::collection::vec(any_line(), 0..14),
        ) {
            let body = lines.join("\n");
            prop_assert_eq!(reading(&body_to_file(&body)), reading(&body));
        }
    }
}
