//! Every short line on the hand-written scanner of metadata lines (#58).
//!
//! `parse_metadata_line` and `parse_property` read `chars[i]` and `chars[i + 1]` by hand. That
//! they never read past the end rests on the conditions before them. A line of the few
//! characters they look at reaches most of their branches, so all short lines are tried.
//!
//! The other branches need longer lines: a value closed after `\"`, a value with `-->`, a
//! second element, and an ID of 27 characters. For those, a fixed head that leads into the
//! branch is put before every short tail.

use super::parse_metadata_line;
use crate::test_support::{all_strings, string_of};

/// The characters that the metadata scanner looks at, and one of each other kind.
const METADATA_CHARS: &[char] = &[' ', '@', '=', '"', '\\', '-', '>', 'a', '0'];

/// Scans `<!-- @` and `text`, with and without ` -->` after it: without it, only a text that
/// ends with `-->` itself is scanned further.
fn scan_metadata_lines(text: &str) {
    let _ = parse_metadata_line(&format!("<!-- @{text} -->"));
    let _ = parse_metadata_line(&format!("<!-- @{text}"));
}

// 決まった9種類の文字でできた6文字までのどの文字列も、メタデータ行として読むとpanicしない。すべての文字列を試す。
#[test]
fn metadata_scanner_takes_every_short_line_of_its_characters() {
    for text in all_strings(METADATA_CHARS, 6) {
        scan_metadata_lines(&text);
    }
}

/// The longest tail that is tried after a fixed head. One character shorter than the short
/// lines, so that each head adds about a ninth of their count to the time of `cargo test`.
const TAIL_LEN: usize = 5;

/// A well-formed ID. No line of the enumerated lengths holds one: it has 27 characters.
const ID: &str = "2026-09-26-18-14-47-32W15WT";

/// Scans every line of `head` and a tail of [`METADATA_CHARS`] after it.
fn scan_every_tail_after(head: &str) {
    for tail in all_strings(METADATA_CHARS, TAIL_LEN) {
        scan_metadata_lines(&format!("{head}{tail}"));
    }
}

// 値の始まり ` a="` のあとに、決まった9種類の文字の5文字までを付けたどの文字列も、メタデータ行として読むとpanicしない。`\"`と`\\`で閉じる値と、`-->`を含む値は、7文字以上が要るので、ここで試す。
#[test]
fn metadata_scanner_takes_every_short_tail_of_a_value() {
    scan_every_tail_after(" a=\"");
}

// プロパティ ` a=""` と空白のあとに、決まった9種類の文字の5文字までを付けたどの文字列も、メタデータ行として読むとpanicしない。2つ目の要素（`=`のないもの、キーに空白のあるもの、2つ目のプロパティ）は、7文字以上が要るので、ここで試す。
#[test]
fn metadata_scanner_takes_every_short_tail_after_a_property() {
    scan_every_tail_after(" a=\"\" ");
}

// 正しいIDのあとに、決まった9種類の文字の5文字までを付けたどの文字列も、メタデータ行として読むとpanicしない。IDは27文字なので、数え上げの長さでは作られない。
#[test]
fn metadata_scanner_takes_every_short_tail_after_an_id() {
    scan_every_tail_after(&format!(" {ID}"));
}

// 決まった9種類の文字の3文字までのあとに、空白と正しいIDを付けたどの文字列も、メタデータ行として読むとpanicしない。
#[test]
fn metadata_scanner_takes_every_short_head_before_an_id() {
    for head in all_strings(METADATA_CHARS, 3) {
        scan_metadata_lines(&format!("{head} {ID}"));
    }
}

// 正しいIDの1文字を、決まった9種類の文字のどれかに替えたどの文字列も、メタデータ行として読むとpanicしない。IDの形を調べる枝の、どの位置の誤りも試す。
#[test]
fn metadata_scanner_takes_every_id_with_one_character_replaced() {
    for position in 0..ID.len() {
        for &c in METADATA_CHARS {
            let mut id = ID.to_string();
            id.replace_range(position..=position, c.encode_utf8(&mut [0; 4]));
            scan_metadata_lines(&format!(" {id}"));
        }
    }
}

// 決まった9種類の文字でできた、より長い文字列も、メタデータ行として読むとpanicしない。
#[test]
fn metadata_scanner_takes_longer_lines_of_its_characters() {
    bolero::check!()
        .with_generator(bolero::produce::<Vec<u8>>().with().len(7usize..=24))
        .for_each(|indices| scan_metadata_lines(&string_of(METADATA_CHARS, indices)));
}
