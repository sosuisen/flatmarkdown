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

// CRだけの改行も、LFと同じく行を分ける。メタデータ行は前の項目の本文に入らず、次のブロックに付く。Markdownのパーサーが、CRだけでも行を分けるためである。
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
