//! Every short line on the hand-written scanner of metadata lines (#58).
//!
//! `parse_metadata_line` and `parse_property` read `chars[i]` and `chars[i + 1]` by hand. That
//! they never read past the end rests on the conditions before them. A line of the few
//! characters they look at reaches each of their branches, so all short lines are tried.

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

// 決まった9種類の文字でできた、より長い文字列も、メタデータ行として読むとpanicしない。
#[test]
fn metadata_scanner_takes_longer_lines_of_its_characters() {
    bolero::check!()
        .with_generator(bolero::produce::<Vec<u8>>().with().len(7usize..=24))
        .for_each(|indices| scan_metadata_lines(&string_of(METADATA_CHARS, indices)));
}
