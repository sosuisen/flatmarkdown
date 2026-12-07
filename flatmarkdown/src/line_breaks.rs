//! The line breaks of the text given to the public functions. Every function first turns each
//! CRLF and each CR alone into LF, and then reads only LF (#81).
//!
//! Why: the Markdown parser does not read the three alike in every place. It ends front matter
//! at a `---` line with CRLF before one with LF, so front matter closed with LF could take the
//! items after it up to a later `---` line with CRLF. It also ends a footnote definition at a
//! blank line with a CR alone, where it would go on after a blank line with LF.

use std::borrow::Cow;

/// `text` with each CRLF and each CR alone as LF. Text without a CR is given back as it is.
pub(crate) fn normalized(text: &str) -> Cow<'_, str> {
    if text.contains('\r') {
        Cow::Owned(text.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(text)
    }
}

/// The place in `normalized(text)` of the place before the character `at` of `text`. A CRLF is
/// two characters of `text` and one of the normalized text: the place between its CR and its LF
/// is the place after its line break.
pub(crate) fn normalized_place(text: &str, at: usize) -> usize {
    let before: String = text.chars().take(at).collect();
    normalized(&before).chars().count()
}

#[cfg(test)]
mod tests {
    use super::*;

    // CRLFとCRだけの改行は、LFになる。CRのない文字列は、作り直さずにそのまま返る。
    #[test]
    fn crlf_and_a_lone_carriage_return_become_line_feeds() {
        assert_eq!(normalized("a\r\nb\rc\nd\r\r\n"), "a\nb\nc\nd\n\n");
        assert!(matches!(normalized("a\nb"), Cow::Borrowed("a\nb")));
    }

    // 位置は、正規化した文字列の位置に写る。CRLFのCRとLFの間は、改行の後ろになる。
    #[test]
    fn a_place_is_moved_to_the_same_place_of_the_normalized_text() {
        let text = "a\r\nb\rc";
        let places: Vec<usize> = (0..=7).map(|at| normalized_place(text, at)).collect();
        assert_eq!(places, [0, 1, 2, 2, 3, 4, 5, 5]);
    }
}
