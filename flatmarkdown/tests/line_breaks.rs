//! A body with CRLF or a CR alone as its line breaks is read as the same body with LF (#81), so
//! the text that the nodes hold has LF as its line breaks.

use flatmarkdown::parse_body;
use serde_json::Value;

fn first_block(md: &str) -> Value {
    let ast: Value = serde_json::from_str(&parse_body(md).to_json()).unwrap();
    ast["children"][0].clone()
}

// CRLFやCRだけの改行のコードブロックの中身は、改行がLFになる。
#[test]
fn the_text_of_a_code_block_has_line_feeds() {
    assert_eq!(first_block("```\r\na\r\nb\r\n```")["literal"], "a\nb\n");
    assert_eq!(first_block("```\ra\rb\r```")["literal"], "a\nb\n");
}

// CRLFの改行のHTMLブロックの中身は、改行がLFになる。
#[test]
fn the_text_of_an_html_block_has_line_feeds() {
    assert_eq!(
        first_block("<pre>\r\nx\r\n</pre>")["literal"],
        "<pre>\nx\n</pre>"
    );
}

// インラインのコードの中のCRLFは、LFと同じく、1つの空白になる。
#[test]
fn a_crlf_in_inline_code_is_one_space() {
    let paragraph = first_block("`a\r\nb`");
    assert_eq!(paragraph["children"][0]["type"], "code");
    assert_eq!(paragraph["children"][0]["literal"], "a b");
}
