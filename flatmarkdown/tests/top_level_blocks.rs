//! An item has one top-level block. These tests count the top-level blocks of an item body,
//! and split a body into them, as `parse_page` splits a page into items.

use flatmarkdown::{body_to_file, has_unclosed_block, split_into_blocks, top_level_blocks};
use proptest::prelude::*;

const FENCE: &str = "```";

// 空行で区切った2つの段落は、ページに書く形では空行が`\`の行になるので、1つのブロックである。
#[test]
fn two_paragraphs_with_a_blank_line_are_one_block_in_the_file_form() {
    assert_eq!(top_level_blocks(&body_to_file("para one\n\npara two")), 1);
}

// 段落の直後のリストは、空行がなくても別のブロックである。
#[test]
fn a_list_right_after_a_paragraph_is_a_second_block() {
    assert_eq!(top_level_blocks("para\n- item"), 2);
}

// 見出しの直後の段落は、空行がなくても別のブロックである。
#[test]
fn a_paragraph_right_after_a_heading_is_a_second_block() {
    assert_eq!(top_level_blocks("# heading\npara"), 2);
}

// 脚注の定義は、ブロックとして数えない。parse_pageが前の項目に含めるためである。
#[test]
fn a_footnote_definition_is_not_counted() {
    assert_eq!(top_level_blocks(&body_to_file("a[^1]\n\n[^1]: note")), 1);
    assert_eq!(top_level_blocks("a[^1]\n[^1]: note\n- item"), 2);
}

// 複数行のアラートの後ろに段落と次のアラートが続くと、3つのブロックである。
#[test]
fn an_alert_a_paragraph_and_another_alert_are_three_blocks() {
    assert_eq!(top_level_blocks(">>> [!NOTE]\na\n>>>\nb\n>>>"), 3);
}

// 中に空行のある複数行のアラートは、1つのブロックである。
#[test]
fn an_alert_with_a_blank_line_inside_is_one_block() {
    assert_eq!(
        top_level_blocks(&body_to_file(">>> [!NOTE]\na\n\nb\n>>>")),
        1
    );
}

// 長い`>>>>`の引用の中のアラートは、外の引用と合わせて1つのブロックである。
#[test]
fn an_alert_inside_a_longer_quote_is_one_block() {
    assert_eq!(top_level_blocks(">>>>\n>>> [!NOTE]\na\n>>>\n>>>>"), 1);
}

// 中に空行のあるコードブロックは、1つのブロックである。
#[test]
fn a_code_block_with_blank_lines_inside_is_one_block() {
    let body = format!("{FENCE}\na\n\n\nb\n{FENCE}");
    assert_eq!(top_level_blocks(&body_to_file(&body)), 1);
}

// 空の本文と、空白と改行だけの本文は、0個のブロックである。
#[test]
fn an_empty_or_blank_body_has_no_block() {
    assert_eq!(top_level_blocks(""), 0);
    assert_eq!(top_level_blocks(" \n\t\n"), 0);
}

// `---`で始まる本文は、フロントマターではなく、区切り線、見出し、段落の3つのブロックである。
#[test]
fn a_body_that_starts_with_three_dashes_is_not_front_matter() {
    assert_eq!(top_level_blocks("---\ntitle: x\n---\npara"), 3);
}

// 閉じていないコードブロックは、本文の終わりまでの1つのブロックである。その前のブロックは別に数える。
#[test]
fn an_unclosed_code_block_runs_to_the_end_of_the_body() {
    assert_eq!(top_level_blocks(&format!("para\n{FENCE}\na\n\n# b")), 2);
}

// 見出しの直後の段落や、段落の直後のリストは、別の部分に分かれる。
#[test]
fn splits_a_body_at_each_top_level_block() {
    assert_eq!(split_into_blocks("# heading\npara"), ["# heading", "para"]);
    assert_eq!(split_into_blocks("para\n- item"), ["para", "- item"]);
}

// ブロックが1つの本文は、そのまま1つの部分になる。ページに書く形の`\`の行も残る。
#[test]
fn a_body_of_one_block_is_one_part_as_it_is() {
    let body = body_to_file("para one\n\npara two");
    assert_eq!(split_into_blocks(&body), [body.as_str()]);
}

// ブロックの間の`\`の行は、後ろのブロックの部分に入る。parse_pageが、その行を後ろの段落の行として読むためである。flatmarkdown 0.11.0までは、見出しと段落の間の空行もこの行として書いていた。
#[test]
fn a_backslash_line_between_blocks_goes_with_the_block_after_it() {
    let body = "# heading\n\\\npara";
    assert_eq!(split_into_blocks(body), ["# heading", "\\\npara"]);
}

// ブロックの間の空行は、どの部分にも入らない。parse_pageが、項目の前後の空行を捨てるためである。
#[test]
fn a_blank_line_between_blocks_is_left_out() {
    assert_eq!(split_into_blocks("\na\n\n \nb\n\n"), ["a", "b"]);
}

// 脚注の定義は、前のブロックの部分に入る。
#[test]
fn a_footnote_definition_goes_with_the_block_before_it() {
    assert_eq!(
        split_into_blocks("a[^1]\n[^1]: note\n- item"),
        ["a[^1]\n[^1]: note", "- item"]
    );
}

// 空の本文と、空白と改行だけの本文は、空の列になる。
#[test]
fn an_empty_or_blank_body_splits_into_nothing() {
    assert!(split_into_blocks("").is_empty());
    assert!(split_into_blocks(" \n\t\n").is_empty());
}

// `---`で始まる本文は、フロントマターとして読まれず、区切り線から分かれる。
#[test]
fn a_body_that_starts_with_three_dashes_splits_from_the_thematic_break() {
    assert_eq!(
        split_into_blocks("---\ntitle: x\n---\npara"),
        ["---", "title: x\n---", "para"]
    );
}

// 閉じていないブロックは、本文の終わりまでの最後の部分になり、その部分は閉じられる。
#[test]
fn an_unclosed_block_is_the_last_part_and_is_closed() {
    assert_eq!(
        split_into_blocks(&format!("para\n{FENCE}\na\n\n# b")),
        ["para".to_string(), format!("{FENCE}\na\n\n# b\n{FENCE}")]
    );
    assert_eq!(
        split_into_blocks(">>> [!NOTE]\na\n>>>\nb\n>>>"),
        [">>> [!NOTE]\na\n>>>", "b", ">>>\n>>>"]
    );
}

// 項目のメタデータとして読める行は、parse_pageと同じく新しい部分を始め、その部分の先頭に残る。後ろにブロックがなければ、その行だけの部分になる。
#[test]
fn a_metadata_line_starts_a_part_and_stays_in_it() {
    let body = "para\n<!-- @ x=\"1\" -->\nnext";
    assert_eq!(
        split_into_blocks(body),
        ["para", "<!-- @ x=\"1\" -->\nnext"]
    );
    assert_eq!(top_level_blocks(body), 2);
    assert_eq!(
        split_into_blocks("para\n<!-- @ x=\"1\" -->"),
        ["para", "<!-- @ x=\"1\" -->"]
    );
}

// 段落の最後の行を見出し行にとる表は、別の部分になる。見出し行がそれだけで別のブロックになる部分は、読み直すと2つのブロックである。parse_pageの分け方のままにするためである。
#[test]
fn a_table_that_takes_the_last_line_of_a_paragraph_is_split_as_parse_page_splits_it() {
    assert_eq!(split_into_blocks("para\n|a|\n|-|"), ["para", "|a|\n|-|"]);
    assert_eq!(split_into_blocks("para\n*\n|-|"), ["para", "*\n|-|"]);
    assert_eq!(top_level_blocks("*\n|-|"), 2);
}

/// Lines that start or end blocks, and lines of any of the marks of Markdown.
// CRだけの改行でも、空行はブロックを分け、メタデータ行はブロックを始める。どの改行も、数える前にLFにするためである（#81）。
#[test]
fn a_lone_carriage_return_ends_a_line_of_a_body_whose_blocks_are_counted() {
    assert_eq!(top_level_blocks("a\r\rb"), 2);
    assert_eq!(top_level_blocks("a\r<!-- @ -->\rb"), 2);
}

// CRだけやCRLFの改行の本文も、ブロックに分けられ、分けた部分の改行はLFになる（#81）。
#[test]
fn a_body_of_any_line_break_is_split_into_blocks_with_line_feeds() {
    assert_eq!(split_into_blocks("a\r\rb"), ["a", "b"]);
    assert_eq!(split_into_blocks("a\r\n\r\nb"), ["a", "b"]);
    assert_eq!(
        split_into_blocks("a\r<!-- @ -->\rb"),
        ["a", "<!-- @ -->\nb"]
    );
}

fn any_line() -> impl Strategy<Value = String> {
    let marked = prop::sample::select(vec![
        "",
        "\\",
        " ",
        FENCE,
        "~~~",
        "    x",
        "<div>",
        "</div>",
        "<pre>",
        "<!--",
        "-->",
        "- a",
        "  - b",
        "1. a",
        "> a",
        ">>>",
        ">>> [!NOTE]",
        "---",
        "===",
        "# h",
        "|a|",
        "|-|",
        "[x]: /u",
        "[^1]: n",
        "a[^1]",
        "$$",
        "- [ ] t",
    ])
    .prop_map(str::to_string);
    prop_oneof![marked, "[a-z \\\\`<>|#*=:/\\[\\]-]{1,6}"]
}

/// Whether a line of `part` can be the delimiter row of a table, such as `|-|`. The header row
/// of a table is the line above it, which may be the last line of a paragraph in a page.
fn has_delimiter_row(part: &str) -> bool {
    part.lines()
        .any(|line| line.contains('-') && line.chars().all(|c| matches!(c, '|' | '-' | ':' | ' ')))
}

proptest! {
    // どの本文も、分けた各部分は1つのブロックで、閉じている。部分の数は、数えたブロックの数と同じである。表の区切り行のある部分は、1つのブロックかを確かめない。
    #[test]
    fn each_part_is_one_closed_block(lines in prop::collection::vec(any_line(), 0..12)) {
        let body = lines.join("\n");
        let parts = split_into_blocks(&body);

        prop_assert_eq!(parts.len(), top_level_blocks(&body));
        for part in &parts {
            if !has_delimiter_row(part) {
                prop_assert_eq!(top_level_blocks(part), 1, "{:?} of {:?}", part, body);
            }
            prop_assert!(!has_unclosed_block(part), "{:?} of {:?}", part, body);
        }
    }

    // どの本文も、分けると、空白でない行がすべて同じ順に部分に残る。
    #[test]
    fn splitting_loses_no_line_with_text(lines in prop::collection::vec(any_line(), 0..12)) {
        let body = lines.join("\n");
        let joined = split_into_blocks(&body).join("\n");
        let mut kept = joined.lines();

        for line in body.lines().filter(|line| !line.trim().is_empty()) {
            prop_assert!(kept.any(|k| k == line), "{:?} of {:?}", line, body);
        }
    }
}
