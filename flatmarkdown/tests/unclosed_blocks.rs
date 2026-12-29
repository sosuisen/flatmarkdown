//! A block that opens with a line and closes with a line runs to the end of the page while it
//! is not closed. These tests check that such a block in an item body is found, and closed.

use flatmarkdown::{close_blocks, has_unclosed_block, split_body};

const FENCE: &str = "```";

// 開始記号だけのコードブロックは、閉じていない。閉じたコードブロックは、閉じている。
#[test]
fn a_code_block_without_its_closing_fence_is_unclosed() {
    assert!(has_unclosed_block(&format!("{FENCE}\nabc")));
    assert!(!has_unclosed_block(&format!("{FENCE}\nabc\n{FENCE}")));
}

/// A body for each kind of block that closes with a line, each without its closing line.
fn unclosed_bodies() -> Vec<String> {
    vec![
        "~~~\nabc".to_string(),
        format!("{FENCE}math\nx^2"),
        format!("````\nabc\n{FENCE}"),
        ">>>\nabc".to_string(),
        "<!--\nabc".to_string(),
        "<pre>\nabc".to_string(),
        "<script>\nabc".to_string(),
        "<?\nabc".to_string(),
        "<![CDATA[\nabc".to_string(),
        "<!DOCTYPE\nabc".to_string(),
        format!(">>>\n{FENCE}\nabc"),
        ">>>\n<!--\nabc".to_string(),
        ">>> [!NOTE]\nabc".to_string(),
        ">>> [!TIP] Title\nabc".to_string(),
        ">>>> [!WARNING]\nabc".to_string(),
        format!(">>> [!CAUTION]\n{FENCE}\nabc"),
    ]
}

// 行で開いて行で閉じるブロックは、どれも閉じていなければ見つかる。コードブロック、数式のブロック、複数行の引用、複数行のアラート、HTMLのブロックである。
#[test]
fn every_block_that_closes_with_a_line_is_found_unclosed() {
    for body in unclosed_bodies() {
        assert!(has_unclosed_block(&body), "{body:?}");
    }
}

// 開始記号は、本文のどの行にあってもよい。最後の行の```だけや、リストの後ろの0桁目の```も、閉じていない。
#[test]
fn an_opening_line_anywhere_in_the_body_is_found() {
    assert!(has_unclosed_block(&format!("abc\n{FENCE}")));
    assert!(has_unclosed_block(&format!(
        "- a\n  {FENCE}\n  abc\n{FENCE}"
    )));
}

// CRだけの改行も、行を分ける。CRだけで行を分けた本文も、閉じていれば閉じている。返す本文の改行はLFになる。性質テストが見つけた入力である（#59、#81）。
#[test]
fn a_lone_carriage_return_ends_a_line_of_a_body() {
    assert!(!has_unclosed_block("a\rb"));
    assert!(!has_unclosed_block(&format!("{FENCE}\ra\r{FENCE}")));
    assert!(has_unclosed_block(&format!("{FENCE}\ra")));
    assert_eq!(
        close_blocks(&format!("{FENCE}rust\ra")),
        format!("{FENCE}rust\na\n{FENCE}")
    );
    assert_eq!(
        split_body(&format!("{FENCE}rust\rab\r{FENCE}"), 9),
        (
            format!("{FENCE}rust\na\n{FENCE}"),
            format!("{FENCE}rust\nb\n{FENCE}")
        )
    );
}

// 分ける位置は、渡した本文の文字で数える。CRLFは2文字で、CRとLFの間の位置は、改行の後ろの位置と同じに分ける。分けた結果は、LFの本文を同じ所で分けたものと同じである（#81）。
#[test]
fn a_place_counts_the_characters_of_the_body_as_it_is_given() {
    let crlf = format!("{FENCE}\r\nab\r\n{FENCE}");
    let lf = format!("{FENCE}\nab\n{FENCE}");
    // Before `b`: the character 6 of the CRLF body, and 5 of the LF body
    assert_eq!(split_body(&crlf, 6), split_body(&lf, 5));
    // After the line break after `ab`, and between its CR and its LF
    assert_eq!(split_body(&crlf, 9), split_body(&lf, 7));
    assert_eq!(split_body(&crlf, 8), split_body(&lf, 7));
}

// 閉じたブロック、終了記号だけの本文、終了記号のない入れ物の中のブロック、空行で終わるHTMLのブロックは、閉じていないとしない。
#[test]
fn a_closed_block_and_a_lone_closing_line_are_not_unclosed() {
    for body in [
        "".to_string(),
        "abc".to_string(),
        format!("{FENCE}rust\nfn main() {{}}\n{FENCE}"),
        ">>>\nabc\n>>>".to_string(),
        format!(">>>\n{FENCE}\nabc\n{FENCE}\n>>>"),
        "<pre>abc</pre>".to_string(),
        "abc\n-->".to_string(),
        "abc\n</pre>".to_string(),
        format!("- a\n  {FENCE}\n  abc"),
        format!("> {FENCE}\n> abc"),
        "<div>\nabc".to_string(),
        "---\nabc".to_string(),
    ] {
        assert!(!has_unclosed_block(&body), "{body:?}");
    }
}

// 閉じていないコードブロックは、開始記号と同じ記号と長さの行で閉じる。
#[test]
fn a_code_block_is_closed_with_a_fence_of_its_own_kind() {
    assert_eq!(
        close_blocks(&format!("{FENCE}\nabc")),
        format!("{FENCE}\nabc\n{FENCE}")
    );
    assert_eq!(close_blocks("~~~~\nabc"), "~~~~\nabc\n~~~~");
}

// 閉じていない複数行のアラートは、開始と同じ長さの`>`の行で閉じる。
#[test]
fn a_multiline_alert_is_closed_with_marks_of_its_own_length() {
    assert_eq!(
        close_blocks(">>> [!NOTE]\nline one"),
        ">>> [!NOTE]\nline one\n>>>"
    );
}

// 参照された脚注の定義があっても、閉じていない引用は閉じる。パーサーが脚注の定義を文書の最後に移すためである。
#[test]
fn a_quote_is_closed_even_with_a_referenced_footnote_definition() {
    for body in [">>>\na[^1]\n[^1]: n", "a[^1]\n[^1]: n\n\n>>>\nb"] {
        assert_eq!(close_blocks(body), format!("{body}\n>>>"));
    }
}

// どの種類のブロックも、補った本文はもう閉じている。補うのは本文の後ろだけである。
#[test]
fn every_unclosed_block_is_closed_by_adding_lines_after_it() {
    for body in unclosed_bodies() {
        let closed = close_blocks(&body);
        assert!(closed.starts_with(&body), "{closed:?}");
        assert!(!has_unclosed_block(&closed), "{closed:?}");
    }
}

// 複数行の引用の中のブロックが閉じていれば、補うのは引用の終了記号だけである。HTMLのタグは大文字でも閉じる。
#[test]
fn a_quote_with_a_closed_block_inside_gets_only_its_own_closing() {
    for inner in [
        format!("{FENCE}\nabc\n{FENCE}"),
        "<!--\nabc\n-->".to_string(),
        "<PRE>\nabc\n</PRE>".to_string(),
    ] {
        let body = format!(">>>\n{inner}");
        assert_eq!(close_blocks(&body), format!("{body}\n>>>"));
    }
}

// ブロックの外で分けると、前と後ろはそのまま分かれる。位置は文字で数える。
#[test]
fn a_body_split_outside_a_block_is_split_as_it_is() {
    assert_eq!(
        split_body("日本語", 1),
        ("日".to_string(), "本語".to_string())
    );
}

// コードブロックの中で分けると、前の部分は閉じ、後ろの部分には情報文字列ごと開始行が写される。
#[test]
fn a_code_block_split_in_two_is_closed_and_opened_again() {
    let (before, after) = split_body(&format!("{FENCE}rust\ncode\n{FENCE}"), 10);
    assert_eq!(before, format!("{FENCE}rust\nco\n{FENCE}"));
    assert_eq!(after, format!("{FENCE}rust\nde\n{FENCE}"));
}

// HTMLのブロックの中で分けると、後ろの部分には、開始行のうち開始の記号の部分が写される。属性も写される。
#[test]
fn an_html_block_split_in_two_is_opened_again_with_its_opening_text() {
    assert_eq!(
        split_body("<!DOCTYPE html\nab\n>", 16),
        (
            "<!DOCTYPE html\na\n>".to_string(),
            "<!DOCTYPE\nb\n>".to_string()
        )
    );
    assert_eq!(
        split_body("<pre class=\"x\">\nab\n</pre>", 17),
        (
            "<pre class=\"x\">\na\n</pre>".to_string(),
            "<pre class=\"x\">\nb\n</pre>".to_string()
        )
    );
}

// 複数行の引用の中のコードブロックで分けると、前は内側から閉じ、後ろは外側から開く。
#[test]
fn a_code_block_in_a_quote_split_in_two_closes_and_opens_both() {
    let body = format!(">>>\n{FENCE}\nab\n{FENCE}\n>>>");
    let (before, after) = split_body(&body, 9);
    assert_eq!(before, format!(">>>\n{FENCE}\na\n{FENCE}\n>>>"));
    assert_eq!(after, format!(">>>\n{FENCE}\nb\n{FENCE}\n>>>"));
}

// 複数行のアラートの中で分けると、前の部分は閉じ、後ろの部分には種類と題ごと開始行が写される。
#[test]
fn a_multiline_alert_split_in_two_is_opened_again_with_its_type_and_title() {
    assert_eq!(
        split_body(">>> [!TIP] Title\nab\n>>>", 18),
        (
            ">>> [!TIP] Title\na\n>>>".to_string(),
            ">>> [!TIP] Title\nb\n>>>".to_string()
        )
    );
}

// 複数行のアラートの中のコードブロックで分けると、前は内側から閉じ、後ろは外側から開く。
#[test]
fn a_code_block_in_a_multiline_alert_split_in_two_closes_and_opens_both() {
    let body = format!(">>> [!NOTE]\n{FENCE}\nab\n{FENCE}\n>>>");
    let (before, after) = split_body(&body, 17);
    assert_eq!(before, format!(">>> [!NOTE]\n{FENCE}\na\n{FENCE}\n>>>"));
    assert_eq!(after, format!(">>> [!NOTE]\n{FENCE}\nb\n{FENCE}\n>>>"));
}

// どこで分けても、前の部分と後ろの部分は、どちらも閉じている。どの種類のブロックでも同じである。
#[test]
fn both_parts_of_a_split_are_closed_wherever_it_is() {
    for body in unclosed_bodies().iter().map(|b| close_blocks(b)) {
        for at in 0..=body.chars().count() {
            let (before, after) = split_body(&body, at);
            assert!(!has_unclosed_block(&before), "{body:?} at {at}: {before:?}");
            assert!(!has_unclosed_block(&after), "{body:?} at {at}: {after:?}");
        }
    }
}
