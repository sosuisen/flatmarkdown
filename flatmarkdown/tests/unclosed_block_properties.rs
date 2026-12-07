//! The promises of `close_blocks` and `split_body`, checked with bolero on many bodies (#59).
//!
//! `cargo test` runs each property for about one second with random inputs, shrinks a failing
//! input, and replays the inputs saved in `tests/__fuzz__/<test>/corpus` and `crashes`.
//! `cargo bolero test` fuzzes the same tests, guided by coverage. See the README.
//!
//! Most random strings have none of the lines that open or close a block, so each property
//! runs on bodies made of such lines too: [`Body`] in `common/mod.rs`.
//!
//! In the one second of `cargo test`, the tests on any text make almost only bodies that end
//! inside no block, so they find little there. They are kept for the longer runs and for
//! `cargo bolero test`: its fuzzing, guided by coverage, finds the lines that open blocks.

mod common;

use bolero::{TypeGenerator, check};
use common::Body;
use flatmarkdown::{close_blocks, has_unclosed_block, split_body};

/// A place to split a body at, counted in characters as `split_body` counts it.
#[derive(Debug, TypeGenerator)]
enum At {
    /// A place in the body, or just after its end
    InBody(u16),
    /// Any place, most often far after the end of the body
    Any(usize),
}

impl At {
    fn place(&self, body: &str) -> usize {
        match self {
            At::InBody(at) => usize::from(*at) % (body.chars().count() + 2),
            At::Any(at) => *at,
        }
    }
}

/// The promise of `close_blocks`: the body it gives back ends inside no block.
fn closing_leaves_no_block_open(body: &str) {
    let closed = close_blocks(body);
    assert!(!has_unclosed_block(&closed), "{body:?} gave {closed:?}");
}

/// A body that ends inside no block comes back from `close_blocks` as it is, with its line
/// breaks as LF.
fn closing_keeps_a_closed_body(body: &str) {
    if !has_unclosed_block(body) {
        assert_eq!(close_blocks(body), with_lf(body));
    }
}

/// `text` with each CRLF and each CR alone as LF, as every function reads it (#81).
fn with_lf(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// `close_blocks` gives back the same body the second time.
fn closing_twice_is_closing_once(body: &str) {
    let once = close_blocks(body);
    assert_eq!(close_blocks(&once), once, "{body:?}");
}

/// The promise of `split_body`: both parts end inside no block, at any place. It does not
/// panic either, even at a place after the end of the body.
fn both_parts_of_a_split_are_closed(body: &str, at: usize) {
    let (before, after) = split_body(body, at);
    assert!(!has_unclosed_block(&before), "{body:?} at {at}: {before:?}");
    assert!(!has_unclosed_block(&after), "{body:?} at {at}: {after:?}");
}

// ブロックを開く行と閉じる行でできた、どの本文も、close_blocksを通すと閉じている。
#[test]
fn closing_leaves_no_block_open_in_a_body_of_block_lines() {
    check!()
        .with_type::<Body>()
        .for_each(|body| closing_leaves_no_block_open(&body.text()));
}

// どの文字列も、close_blocksを通すと閉じている。
#[test]
fn closing_leaves_no_block_open_in_any_text() {
    check!()
        .with_type::<String>()
        .for_each(|body| closing_leaves_no_block_open(body));
}

// ブロックを開く行と閉じる行でできた本文のうち、閉じている本文は、close_blocksを通しても、改行がLFになるだけで、そのまま返る。
#[test]
fn closing_keeps_a_closed_body_of_block_lines() {
    check!()
        .with_type::<Body>()
        .for_each(|body| closing_keeps_a_closed_body(&body.text()));
}

// どの文字列も、閉じていれば、close_blocksを通しても、改行がLFになるだけで、そのまま返る。
#[test]
fn closing_keeps_any_closed_text() {
    check!()
        .with_type::<String>()
        .for_each(|body| closing_keeps_a_closed_body(body));
}

// ブロックを開く行と閉じる行でできた、どの本文も、close_blocksを2回通すと、1回通したときと同じになる。
#[test]
fn closing_a_body_of_block_lines_twice_is_closing_it_once() {
    check!()
        .with_type::<Body>()
        .for_each(|body| closing_twice_is_closing_once(&body.text()));
}

// どの文字列も、close_blocksを2回通すと、1回通したときと同じになる。
#[test]
fn closing_any_text_twice_is_closing_it_once() {
    check!()
        .with_type::<String>()
        .for_each(|body| closing_twice_is_closing_once(body));
}

// ブロックを開く行と閉じる行でできた、どの本文も、どの位置で分けても、2つの部分はどちらも閉じている。本文の長さより後ろの位置でもpanicしない。
#[test]
fn both_parts_of_a_body_of_block_lines_are_closed_wherever_it_is_split() {
    check!().with_type::<(Body, At)>().for_each(|(body, at)| {
        let body = body.text();
        both_parts_of_a_split_are_closed(&body, at.place(&body));
    });
}

// どの文字列も、どの位置で分けても、2つの部分はどちらも閉じている。本文の長さより後ろの位置でもpanicしない。
#[test]
fn both_parts_of_any_text_are_closed_wherever_it_is_split() {
    check!()
        .with_type::<(String, At)>()
        .for_each(|(body, at)| both_parts_of_a_split_are_closed(body, at.place(body)));
}

/// The place in `with_lf(text)` of the place before the character `at` of `text`: the
/// characters before it, with their line breaks as LF. The place between the CR and the LF of a
/// CRLF is the place after the line break.
fn lf_place(text: &str, at: usize) -> usize {
    let before: String = text.chars().take(at).collect();
    with_lf(&before).chars().count()
}

// 改行が混ざった本文を分けた結果は、改行をLFにした本文を、同じ所で分けた結果と同じである。CRLFのCRとLFの間の位置は、改行の後ろの位置になる（#81）。
#[test]
fn a_body_is_split_as_the_same_body_with_line_feeds_at_the_same_place() {
    check!().with_type::<(Body, At)>().for_each(|(body, at)| {
        let text = body.text();
        let at = at.place(&text);
        assert_eq!(
            split_body(&text, at),
            split_body(&with_lf(&text), lf_place(&text, at)),
            "{text:?} at {at}"
        );
    });
}

// 改行が混ざった本文を、ブロックの外のどの位置で分けても、2つの部分をつなぐと、改行をLFにした本文になる（#81）。
#[test]
fn the_parts_of_a_body_split_outside_its_blocks_make_the_body_with_line_feeds() {
    check!().with_type::<(Body, At)>().for_each(|(body, at)| {
        let text = body.text();
        let at = at.place(&text);
        let lf = with_lf(&text);
        let cut = lf
            .char_indices()
            .nth(lf_place(&text, at))
            .map_or(lf.len(), |(i, _)| i);
        let (head, tail) = lf.split_at(cut);
        // Inside a block, the parts get closing and opening lines
        if has_unclosed_block(head) || has_unclosed_block(tail) {
            return;
        }
        let (before, after) = split_body(&text, at);
        assert_eq!(before + &after, lf, "{text:?} at {at}");
    });
}
