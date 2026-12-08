use flatmarkdown::parse_page;

// メタデータ行は、次のブロックにレベル、ID、プロパティを与える。メタデータ行のないブロックはレベル1である。
#[test]
fn page_items_with_metadata() {
    let input = "<!-- @@ 2026-09-27-15-00-16-W3N8ASY plan=\"2026-09-28\" -->\n- [ ] Task1\n\nPlain paragraph\n";
    let v: serde_json::Value = serde_json::from_str(&parse_page(input).to_json()).unwrap();
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["level"], 2);
    assert_eq!(items[0]["id"], "2026-09-27-15-00-16-W3N8ASY");
    assert_eq!(items[0]["properties"]["plan"], "2026-09-28");
    assert_eq!(items[0]["body"], "- [ ] Task1");
    assert_eq!(items[1]["level"], 1);
    assert_eq!(items[1]["body"], "Plain paragraph");
}

// CRだけの改行も、LFと同じく行を分ける。メタデータ行は前の項目の本文に入らず、次のブロックに付く。どの改行も、読む前にLFにするためである（#81）。
#[test]
fn a_lone_carriage_return_ends_a_line_of_a_page() {
    let page = parse_page("<!-- @ -->\na\rb\r\r<!-- @@ x=\"1\" -->\rnext\r");
    let bodies: Vec<&str> = page.items.iter().map(|item| item.body.as_str()).collect();
    assert_eq!(bodies, ["a\nb", "next"]);
    assert_eq!(page.items[1].level, 2);
    assert_eq!(
        page.items[1].properties.get("x").map(String::as_str),
        Some("1")
    );
}

// `<!-- `のあとに`@`がない行は、メタデータ行ではない。本文としてレベル1の項目に残り、プロパティも持たない。
#[test]
fn a_comment_without_an_at_sign_stays_in_the_body() {
    for line in ["<!--  -->", "<!--  k=\"v\" -->", "<!-- x -->"] {
        let page = parse_page(&format!("{line}\n"));
        assert_eq!(page.items.len(), 1, "{line:?}");
        let item = &page.items[0];
        assert_eq!(
            (item.level, item.id.as_deref(), item.properties.is_empty()),
            (1, None, true),
            "{line:?}"
        );
        assert_eq!(item.body, line);
    }
}

/// The level, the property `k`, and the body of each item of `page`.
fn items(page: &str) -> Vec<(u32, Option<String>, String)> {
    parse_page(page)
        .items
        .into_iter()
        .map(|item| (item.level, item.properties.get("k").cloned(), item.body))
        .collect()
}

fn item(level: u32, k: &str, body: &str) -> (u32, Option<String>, String) {
    (level, Some(k.to_string()), body.to_string())
}

// front matterの中のCRだけの改行も、LFになって行を分ける。後ろの項目は、メタデータ行のとおりに読まれる（#81）。
#[test]
fn a_lone_carriage_return_in_front_matter_does_not_move_the_items_after_it() {
    let page = "---\ntitle: x\ry\n---\n\n<!-- @ k=\"1\" -->\nP\n\n<!-- @@ k=\"2\" -->\nQ\n";
    assert_eq!(items(page), [item(1, "1", "P"), item(2, "2", "Q")]);
    assert_eq!(
        parse_page(page).front_matter.as_deref(),
        Some("---\ntitle: x\ny\n---\n\n")
    );

    let page = "---\na\rb\rc\n---\n\n<!-- @ k=\"1\" -->\n```\ncode\n```\n\n<!-- @ k=\"2\" -->\nQ\n";
    assert_eq!(
        items(page),
        [item(1, "1", "```\ncode\n```"), item(1, "2", "Q")]
    );
}

// BOMで始まるページ、CRLFで終わるfront matter、すぐ後ろにメタデータ行のあるfront matterでも、front matterの中のCRだけの改行は、後ろの項目をずらさない。
#[test]
fn front_matter_with_a_lone_carriage_return_keeps_the_items_in_any_form() {
    for page in [
        "\u{feff}---\ntitle: x\ry\n---\n\n<!-- @ k=\"1\" -->\nP\n",
        "---\r\ntitle: x\ry\r\n---\r\n<!-- @ k=\"1\" -->\r\nP\r\n",
        "---\ntitle: x\ry\n---\n<!-- @ k=\"1\" -->\nP\n",
    ] {
        assert_eq!(items(page), [item(1, "1", "P")], "{page:?}");
        assert!(parse_page(page).front_matter.is_some(), "{page:?}");
    }
}

// CRLFの`---`の行のすぐ後ろが`---`の行のページは、LFだけで書いた同じページと同じく、front matterのない、2つの項目に読まれる。CRだけの改行を足した生成器が作った形である（#81）。
#[test]
fn two_dashes_lines_with_crlf_are_read_as_with_line_feeds() {
    let page = parse_page("---\r\n---\n");
    assert_eq!(page, parse_page("---\n---\n"));
    assert_eq!(page.front_matter, None);
    assert_eq!(page.items.len(), 2);
}

// 終わりの`---`の後ろがCRだけの改行でも、LFと同じくfront matterを閉じる。後ろの項目は、メタデータ行のとおりに読まれる（#81）。
#[test]
fn front_matter_closed_by_a_lone_carriage_return_is_front_matter() {
    let page = parse_page("---\na\n---\r<!-- @ k=\"1\" -->\rP\r");
    assert_eq!(page.front_matter.as_deref(), Some("---\na\n---\n"));
    let last = page.items.last().unwrap();
    assert_eq!(
        (
            last.level,
            last.properties.get("k").map(String::as_str),
            last.body.as_str()
        ),
        (1, Some("1"), "P")
    );
}

// LFで閉じたfront matterの後ろの項目に、CRLFで終わる`---`の行があっても、front matterはそこまで伸びず、項目は消えない。同じページをLFにしたものと同じに読まれる（#81）。
#[test]
fn a_late_dashes_line_with_crlf_does_not_end_the_front_matter() {
    let page = "---\na\n---\n<!-- @ k=\"1\" -->\nb\n\n<!-- @ k=\"2\" -->\n---\r\nc\n";
    assert_eq!(items(page)[0], item(1, "1", "b"));
    assert_eq!(parse_page(page), parse_page(&page.replace("\r\n", "\n")));
}

// CRだけの改行のページは、同じページをLFにしたものと同じ項目に読まれる。脚注の定義の続きの行は、定義から外れない（#81）。
#[test]
fn a_page_of_lone_carriage_returns_is_read_as_the_same_page_with_line_feeds() {
    let cr = "<!-- @ -->\r\r\r    x\r\r\r\r\r\r\r\r\r\r[^1]: n\r\r    x\r<!-- @@ -->\rZ\r";
    let lf = cr.replace('\r', "\n");
    assert_eq!(parse_page(cr), parse_page(&lf));
}
