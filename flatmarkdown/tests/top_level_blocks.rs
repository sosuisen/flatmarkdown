//! An item has one top-level block. These tests count the top-level blocks of an item body,
//! and split a body into them, as `parse_page` splits a page into items.

use flatmarkdown::{body_to_file, top_level_blocks};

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
