//! A blank line in an item body would end the item in a page. In the file, a blank line between
//! two paragraphs is written as a line of one backslash, and read back as a blank line (ADR 070
//! and ADR 099 of PetaJournal). Other blank lines are written as they are.

use flatmarkdown::{body_from_file, body_to_file, parse_page, top_level_blocks};
use proptest::prelude::*;

// 段落の途中の空行は、ファイルでは`\`だけの行になる。
#[test]
fn a_blank_line_inside_a_paragraph_is_written_as_a_backslash_line() {
    assert_eq!(body_to_file("a\n\nb"), "a\n\\\nb");
}

// ファイルの`\`だけの行は、読むと空行に戻る。
#[test]
fn a_backslash_line_is_read_as_a_blank_line() {
    assert_eq!(body_from_file("a\n\\\nb"), "a\n\nb");
}

const FENCE: &str = "```";

// 1文字以上の`\`だけの行は、書くと`\`が1つ増え、読むと1つ減る。空行の`\`と区別するためである。
#[test]
fn a_line_of_backslashes_gets_one_more_when_written_and_one_less_when_read() {
    let body = "\\\na\n\\\\";
    let file = "\\\\\na\n\\\\\\";

    assert_eq!(body_to_file(body), file);
    assert_eq!(body_from_file(file), body);
}

// CRだけやCRLFの改行の本文でも、段落の間の空行は`\`だけの行になる。改行はLFになり、読むと、改行をLFにした本文に戻る。ページに書いても1つの項目のままである。
#[test]
fn a_blank_line_between_lines_of_any_line_break_is_written_as_a_backslash_line() {
    for (body, file) in [
        ("a\r\rb", "a\n\\\nb"),
        ("a\r\n\r\nb", "a\n\\\nb"),
        ("a\r\n\rb", "a\n\\\nb"),
        ("\\\r\ra", "\\\\\n\\\na"),
    ] {
        assert_eq!(body_to_file(body), file, "{body:?}");
        assert_eq!(body_from_file(file), with_lf(body), "{body:?}");
        let page = parse_page(&format!("<!-- @ -->\n{file}\n"));
        assert_eq!(page.items.len(), 1, "{body:?}");
    }
}

// 空白やタブだけの行も空行として`\`だけの行になり、中の空白は残らない。
#[test]
fn a_line_of_spaces_is_written_as_a_backslash_line() {
    assert_eq!(body_to_file("a\n \t \nb"), "a\n\\\nb");
}

// 本文の先頭の空行は`\`だけの行になり、末尾の空行は変わらない。
#[test]
fn blank_lines_at_the_start_are_written_and_those_at_the_end_are_kept() {
    assert_eq!(body_to_file("\n\na\n\n"), "\\\n\\\na\n\n");
}

// 見出しと段落のように、段落とほかのブロックの間の空行は、空行のまま書く。ページでは項目の区切りになる（ADR 099）。
#[test]
fn a_blank_line_between_a_heading_and_a_paragraph_is_kept() {
    assert_eq!(body_to_file("# H1\n\nPara"), "# H1\n\nPara");
}

// `\`だけの行にすると後ろの段落の形が変わる空行は、空行のまま書く。`===`や`--`はsetext見出しの下線に、`|-|`は表の区切りの行になるためである。先頭の空行でも同じである。
#[test]
fn a_blank_line_that_would_change_the_paragraph_after_it_is_kept() {
    for body in [
        "a\n\n===",
        "a\n\n=",
        "a\n\n--",
        "a\n\n|-|",
        "a\n\n\n===",
        "\n===",
        "\n\n--",
        "\n|-|",
    ] {
        assert_eq!(body_to_file(body), body, "{body:?}");
    }
}

// `|`を含む行で始まる段落でも、区切りの行がなければ表にならないので、空行は`\`だけの行になる。
#[test]
fn a_blank_line_before_a_paragraph_with_a_pipe_is_written_as_a_backslash_line() {
    assert_eq!(body_to_file("a\n\nx|y"), "a\n\\\nx|y");
    assert_eq!(body_to_file("a\n\n|x|y|\nz"), "a\n\\\n|x|y|\nz");
}

// 段落と段落の間の空行は、いくつあってもすべて`\`だけの行になる。
#[test]
fn all_blank_lines_between_two_paragraphs_are_written_as_backslash_lines() {
    assert_eq!(body_to_file("a\n\n\n \nb"), "a\n\\\n\\\n\\\nb");
}

// 段落が3つ続き、2つ目と3つ目の間だけ`\`の行で形が変わるときは、1つ目と2つ目だけがつながる。
#[test]
fn only_the_paragraphs_whose_shape_stays_are_joined() {
    assert_eq!(body_to_file("a\n\nb\n\n==="), "a\n\\\nb\n\n===");
    assert_eq!(body_to_file("a\n\n===\n\nb"), "a\n\n===\n\\\nb");
}

// 3つ以上の段落も、間の空行がすべて`\`だけの行になり、ページでは1つの段落になる。
#[test]
fn three_paragraphs_are_joined_into_one() {
    let file = body_to_file("a\n\nb\n\nc");

    assert_eq!(file, "a\n\\\nb\n\\\nc");
    assert_eq!(top_level_blocks(&file), 1);
}

// ほかのブロックを挟んだ段落の組は、それぞれの組の中でつながる。
#[test]
fn paragraphs_on_each_side_of_another_block_are_joined_on_each_side() {
    assert_eq!(
        body_to_file("a\n\nb\n\n# h\n\nc\n\nd"),
        "a\n\\\nb\n\n# h\n\nc\n\\\nd"
    );
}

// 参照の定義で始まる段落の前の空行は、空行のまま書く。`\`の行の後ろでは定義が段落の文になり、`[x]`がリンクでなくなるためである。空行が1つでも2つでも同じである。
#[test]
fn a_blank_line_before_a_link_reference_definition_is_kept() {
    for body in ["[x]\n\n[x]: /u\nb", "[x]\n\n\n[x]: /u\nb"] {
        assert_eq!(body_to_file(body), body, "{body:?}");
    }
}

// 本文の先頭の空行の後ろの段落が参照の定義で始まるときは、空行のまま書く。
#[test]
fn a_blank_line_at_the_start_before_a_link_reference_definition_is_kept() {
    for body in ["\n[x]: /u\n[x]", "\n\n[x]: /u\n[x]"] {
        assert_eq!(body_to_file(body), body, "{body:?}");
    }
}

// 3つの段落の2つ目が参照の定義で始まるときは、1つ目と2つ目の間は空行のまま、2つ目と3つ目はつながる。段落の先頭の定義は、後ろに`\`の行が来ても定義のままである。
#[test]
fn a_link_reference_definition_in_the_middle_paragraph_joins_only_the_last_two() {
    assert_eq!(
        body_to_file("[x]\n\n[x]: /u\nb\n\nc"),
        "[x]\n\n[x]: /u\nb\n\\\nc"
    );
}

// 使われていない参照の定義の前の空行も、空行のまま書く。`\`の行の後ろでは、定義が段落の文として見えてしまうためである。
#[test]
fn a_blank_line_before_an_unused_link_reference_definition_is_kept() {
    let body = "a\n\n[x]: /u\nb";
    assert_eq!(body_to_file(body), body);
}

// 後ろに文の続かない参照の定義は、ブロックを作らないので、前後の空行は空行のまま書く。
#[test]
fn blank_lines_around_a_link_reference_definition_alone_are_kept() {
    for body in ["a\n\n[x]: /u", "a\n\n[x]: /u\n\nb", "\n[x]: /u\n\nb"] {
        assert_eq!(body_to_file(body), body, "{body:?}");
    }
}

// 脚注の定義は段落ではないので、その前の空行は空行のまま書く。定義の後ろに文が続いても同じである。
#[test]
fn a_blank_line_before_a_footnote_definition_is_kept() {
    for body in [
        "a[^1]\n\n[^1]: n",
        "a[^1]\n\n[^1]: n\nb",
        "\n[^1]: n\na[^1]",
    ] {
        assert_eq!(body_to_file(body), body, "{body:?}");
    }
}

// `\`の行でつなぐと、段落をまたいで強調ができるときも、空行のまま書く。段落の読み方が変わるためである。
#[test]
fn a_blank_line_that_would_let_emphasis_span_two_paragraphs_is_kept() {
    let body = "*a\n\nb*";
    assert_eq!(body_to_file(body), body);
}

/// One example of each kind of top-level block, by name.
const BLOCKS: [(&str, &str); 16] = [
    ("paragraph", "para"),
    ("ATX heading", "# heading"),
    ("setext heading", "heading\n==="),
    ("ordered list", "1. item"),
    ("bullet list", "- item"),
    ("task list", "- [ ] task"),
    ("quote", "> quote"),
    ("multiline quote", ">>>\nquote\n>>>"),
    ("alert", "> [!NOTE]\n> note"),
    ("multiline alert", ">>> [!NOTE]\nnote\n>>>"),
    ("fenced code block", "```\ncode\n```"),
    ("indented code block", "    code"),
    ("HTML block", "<div>html</div>"),
    ("table", "|a|\n|-|\n|1|"),
    ("thematic break", "---"),
    ("comment line", "<!-- @ -->"),
];

// どの種類のブロックの組でも、間の空行が`\`だけの行になるのは、前も後ろも段落のときだけである。空行が1つでも2つでも同じである。ページのブロックの数は、段落の組では1つになり、ほかの組では元の本文と同じである。
#[test]
fn a_blank_line_between_two_blocks_is_a_backslash_line_only_between_two_paragraphs() {
    for (before_name, before) in BLOCKS {
        for (after_name, after) in BLOCKS {
            for blank_lines in 1..=2 {
                let body = format!("{before}\n{}{after}", "\n".repeat(blank_lines));
                let paragraphs = before_name == "paragraph" && after_name == "paragraph";
                let (file, blocks) = if paragraphs {
                    (
                        format!("{before}\n{}{after}", "\\\n".repeat(blank_lines)),
                        1,
                    )
                } else {
                    (body.clone(), top_level_blocks(&body))
                };
                let written = body_to_file(&body);

                assert_eq!(written, file, "{before_name}, {after_name}: {body:?}");
                assert_eq!(top_level_blocks(&written), blocks, "{body:?}");
            }
        }
    }
}

// 本文の先頭の空行は、最初のブロックが段落のときだけ`\`だけの行になる。ほかのブロックの前では、空行のまま書く。
#[test]
fn blank_lines_at_the_start_are_backslash_lines_only_before_a_paragraph() {
    for (name, block) in BLOCKS {
        for blank_lines in 1..=2 {
            let body = format!("{}{block}", "\n".repeat(blank_lines));
            let file = if name == "paragraph" {
                format!("{}{block}", "\\\n".repeat(blank_lines))
            } else {
                body.clone()
            };

            assert_eq!(body_to_file(&body), file, "{name}: {body:?}");
        }
    }
}

// もともとある`\`や`\\`の行は`\`が1つ増え、空行から作った`\`の行と混ざっても、読むと元に戻る。
#[test]
fn backslash_lines_of_the_body_and_those_of_blank_lines_come_back_apart() {
    for (body, file) in [
        ("\\\n\na", "\\\\\n\\\na"),
        ("a\n\\\n\nb", "a\n\\\\\n\\\nb"),
        ("a\n\n\\\\\n\nb", "a\n\\\n\\\\\\\n\\\nb"),
        ("a\n\n\\\n\n\\\\", "a\n\\\n\\\\\n\\\n\\\\\\"),
        ("\n\\\n\n# h\n\n\\", "\\\n\\\\\n\n# h\n\n\\\\"),
    ] {
        assert_eq!(body_to_file(body), file, "{body:?}");
        assert_eq!(body_from_file(file), body, "{body:?}");
    }
}

// リスト、コードブロック、`>>>`の引用の中の空行は、項目を分けないので変わらない。
#[test]
fn blank_lines_inside_a_list_a_code_block_or_a_quote_are_kept() {
    for body in [
        "- a\n\n- b".to_string(),
        format!("{FENCE}\na\n\nb\n{FENCE}"),
        "    a\n\n    b".to_string(),
        ">>>\na\n\nb\n>>>".to_string(),
    ] {
        assert_eq!(body_to_file(&body), body, "{body:?}");
    }
}

// コードブロックの中の`\`だけの行も、書くと`\`が1つ増える。読む向きが本文の構造を見ずに済み、どの本文も元に戻るためである。
#[test]
fn a_line_of_backslashes_inside_a_code_block_gets_one_more_too() {
    let body = format!("{FENCE}\n\\\n{FENCE}");

    assert_eq!(body_to_file(&body), format!("{FENCE}\n\\\\\n{FENCE}"));
}

/// Bodies whose blocks change when a blank line in them is written as a backslash line.
fn tricky_bodies() -> Vec<String> {
    vec![
        "a\n\n    code".to_string(),
        "a\n\n---".to_string(),
        "a\n\n===".to_string(),
        "- a\n\nb".to_string(),
        "> a\n\nb".to_string(),
        "|a|\n|-|\n|1|\n\nb".to_string(),
        "[x]: /url\n\nb".to_string(),
        "\n<div>\na".to_string(),
        format!("a\n\n{FENCE}\n\\\n\n{FENCE}\n\n\\\\"),
        "    code\n\n\\".to_string(),
        "\\\n\n\\\\\n \n".to_string(),
        "<div>\n\n\\\n\nb".to_string(),
        "\n<custom>\n\\".to_string(),
        "a\n\n</pre>\n\\\\".to_string(),
        "<div>\na\n\n\nb".to_string(),
        "\n    x\n<custom>\n\\".to_string(),
        "\n|-|\n</pre>\n\\".to_string(),
    ]
}

// どの本文も、ファイルに書いて読むと元に戻る。
#[test]
fn a_body_written_and_read_again_is_the_same() {
    for body in tricky_bodies() {
        assert_eq!(body_from_file(&body_to_file(&body)), body, "{body:?}");
    }
}

// 段落の中に空行がある本文は、ページに書いて読み戻しても、1つの項目のままである。
#[test]
fn a_paragraph_with_blank_lines_stays_one_item_in_a_page() {
    let body = "\na\n\nb\n\n\nc";
    let page = parse_page(&format!("<!-- @ -->\n{}\n", body_to_file(body)));

    assert_eq!(page.items.len(), 1);
    assert_eq!(body_from_file(&page.items[0].body), body);
}

// 後ろにブロックのない空行は変わらない。参照の定義はブロックを作らず、前のブロックに付くためである。
#[test]
fn a_blank_line_with_no_block_after_it_is_kept() {
    let body = "[a]\n\n[a]: /url";
    assert_eq!(body_to_file(body), body);
}

/// Lines that start or end blocks, and lines of any of the marks of Markdown.
fn any_line() -> impl Strategy<Value = String> {
    let marked = prop::sample::select(vec![
        "", "\\", "\\\\", FENCE, "~~~", "    x", "<div>", "</div>", "<pre>", "</pre>", "<custom>",
        "<!--", "-->", "- a", "  - b", "1. a", "> a", ">>>", "---", "===", "# h", "|a|", "|-|",
        "[x]: /u", "$$", "- [ ] t", "", "", "para", "=", "--", "x|y", "[^1]: n", "a[^1]", "-# s",
        "***",
    ])
    .prop_map(str::to_string);
    // Longer lines, kept apart so that rustfmt keeps the list above short. The last two are a
    // paragraph that starts with a link reference definition
    let alerts_and_metadata = prop::sample::select(vec![
        "> [!NOTE]",
        ">>> [!NOTE]",
        "<!-- @ -->",
        "[x]: /u\n[x]",
        "[x]: /u\nb",
    ])
    .prop_map(str::to_string);
    prop_oneof![
        marked,
        alerts_and_metadata,
        "[a-z \\\\`<>|#*=:/\\[\\]-]{1,6}"
    ]
    // A line of spaces that becomes a backslash line comes back empty, as ADR 070 says
    .prop_map(|line| {
        if line.trim().is_empty() {
            String::new()
        } else {
            line
        }
    })
}

/// `text` with each CRLF and each CR alone as LF, as every function reads it.
fn with_lf(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// The line breaks that the parser of Markdown ends a line at.
fn any_line_break() -> impl Strategy<Value = &'static str> {
    prop::sample::select(vec!["\n", "\r\n", "\r"])
}

/// `lines` joined, each line with the line break of `breaks` at its place. A LF after a CR and
/// an empty line would make one CRLF with it, and the empty line would be lost, so it is a CR
/// then.
fn joined(lines: &[String], breaks: &[&str]) -> String {
    let mut text = String::new();
    for (i, line) in lines.iter().enumerate() {
        if i > 0 {
            let line_break = breaks[(i - 1) % breaks.len()];
            text.push_str(if text.ends_with('\r') && line_break == "\n" {
                "\r"
            } else {
                line_break
            });
        }
        text.push_str(line);
    }
    text
}

proptest! {
    // どの本文も、ファイルに書いて読むと、改行をLFにした本文に戻る。行は、ブロックを始めたり終えたりする行と、Markdownの記号を混ぜた行である。改行は、LF、CRLF、CRだけが混ざる。
    #[test]
    fn any_body_written_and_read_again_is_the_same(
        lines in prop::collection::vec(any_line(), 0..12),
        breaks in prop::collection::vec(any_line_break(), 1..12),
    ) {
        let body = joined(&lines, &breaks);
        prop_assert_eq!(body_from_file(&body_to_file(&body)), with_lf(&body));
    }

    // 段落の行と空行でできた本文は、ページに書いて読み戻しても、1つの項目のままである。改行がLF、CRLF、CRだけのどれでも、混ざっていても同じである。読み戻した本文の改行はLFになる。
    #[test]
    fn a_paragraph_with_any_blank_lines_stays_one_item_in_a_page(
        lines in prop::collection::vec(prop_oneof!["", "[a-z]{1,5}"], 0..12),
        last in "[a-z]{1,5}",
        breaks in prop::collection::vec(any_line_break(), 1..12),
    ) {
        // The last line has text: a page drops the blank lines at the end of a body
        let lines: Vec<String> = lines.into_iter().chain([last]).collect();
        let body = joined(&lines, &breaks);
        let page = parse_page(&format!("<!-- @ -->\n{}\n", body_to_file(&body)));

        prop_assert_eq!(page.items.len(), 1, "{:?}", body);
        prop_assert_eq!(body_from_file(&page.items[0].body), lines.join("\n"));
    }
}
