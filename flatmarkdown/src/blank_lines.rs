//! Blank lines of an item body, written into a page as lines of one backslash (ADR 070 of
//! PetaJournal). A blank line between two blocks would end the item in a page. A line of one
//! backslash is no blank line, so the item keeps it.

use crate::ast::options;
use comrak::nodes::{AstNode, NodeValue};
use comrak::{Arena, parse_document};
use std::ops::RangeInclusive;

/// The line that stands for a blank line in a page.
const BLANK: &str = "\\";

/// `body` as it is written into a page: each blank line between its blocks, or before its
/// first block, is a line of one backslash. Every line of backslashes gets one more, so that it
/// is not read as a blank line.
///
/// A line of one backslash may change the blocks after it, as it does not end a paragraph.
/// [`body_from_file`] does not look at the blocks, so any body comes back as it was.
pub fn body_to_file(body: &str) -> String {
    let mut lines: Vec<String> = body
        .split('\n')
        .map(|line| {
            if is_backslashes(line) {
                format!("{line}{BLANK}")
            } else {
                line.to_string()
            }
        })
        .collect();
    let blocks = blocks(body);
    let paragraph_at = |test: &dyn Fn(&Block) -> bool| {
        blocks
            .iter()
            .find(|block| block.paragraph && test(block))
            .map(|block| block.lines.clone())
    };
    // The first line and the last line of the paragraphs joined last
    let mut joined: Option<(usize, usize)> = None;
    for run in blank_runs(body, &blocks) {
        let Some(after) = paragraph_at(&|block| *block.lines.start() == run.end() + 1) else {
            continue;
        };
        let first = if *run.start() == 0 {
            0
        } else {
            let Some(before) = paragraph_at(&|block| *block.lines.end() + 1 == *run.start()) else {
                continue;
            };
            match joined {
                Some((first, last)) if last == *before.end() => first,
                _ => *before.start(),
            }
        };
        let kept: Vec<String> = lines[run.clone()].to_vec();
        for line in &mut lines[run.clone()] {
            *line = BLANK.to_string();
        }
        let page = blocks_of(&lines.join("\n"));
        let one_paragraph = Block {
            lines: first..=*after.end(),
            paragraph: true,
        };
        if page.contains(&one_paragraph) {
            joined = Some((first, *after.end()));
        } else {
            lines.splice(run, kept);
        }
    }
    lines.join("\n")
}

/// `body` as it is read from a page: each line of backslashes loses one, so that a line of one
/// backslash is a blank line again.
pub fn body_from_file(body: &str) -> String {
    body.split('\n')
        .map(|line| {
            if is_backslashes(line) {
                &line[BLANK.len()..]
            } else {
                line
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Whether `line` is one backslash or more, and nothing else.
fn is_backslashes(line: &str) -> bool {
    !line.is_empty() && line.chars().all(|c| c == '\\')
}

/// A top-level block of a body: its lines, 0-based, and whether it is a paragraph.
#[derive(PartialEq)]
struct Block {
    lines: RangeInclusive<usize>,
    paragraph: bool,
}

/// The top-level blocks of `body`, as `parse_page` reads them.
fn blocks(body: &str) -> Vec<Block> {
    blocks_of(body)
}

/// The top-level blocks of `text`.
fn blocks_of(text: &str) -> Vec<Block> {
    let arena = Arena::new();
    let root = parse_document(&arena, &format!("{text}\n"), &options(false));
    root.children()
        .map(|node| Block {
            lines: line_range(node),
            paragraph: matches!(node.data.borrow().value, NodeValue::Paragraph),
        })
        .collect()
}

/// The runs of blank lines of `body` that are outside every block, the first first.
fn blank_runs(body: &str, blocks: &[Block]) -> Vec<RangeInclusive<usize>> {
    let mut runs: Vec<RangeInclusive<usize>> = Vec::new();
    for (index, line) in body.split('\n').enumerate() {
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
