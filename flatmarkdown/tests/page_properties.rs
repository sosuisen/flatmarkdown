//! Properties of `parse_page`, checked with bolero on many pages (#59). See DEVELOPMENT.md to run
//! them longer, or to fuzz them with cargo bolero.
//!
//! The pages are made of items that each start with a metadata line, so that what `parse_page`
//! should give back is known. Their lines end with LF, CRLF, or a CR alone, mixed, and a page
//! may have front matter too. `parse_page` reads each of them as LF (#81).

mod common;

use bolero::{TypeGenerator, check};
use common::{FrontMatter, LineBreak};
use flatmarkdown::parse_page;

/// Top-level blocks that close themselves, as their lines.
const BLOCKS: &[&[&str]] = &[
    &["P"],
    &["a", "b"],
    &["# h"],
    &["- a", "- b"],
    &["```rust", "code", "```"],
    &[">>>", "q", ">>>"],
    &[">>> [!NOTE] Title", "n", ">>>"],
    &["<pre>", "x", "</pre>"],
    &["|a|", "|-|"],
    // A line of `---` alone: a thematic break, and a setext heading. Written after front matter
    // with CRLF, it once ended the front matter there, and the items before it were lost (#81)
    &["---"],
    &["P", "---"],
];

/// An item with its metadata line, and one block.
#[derive(Debug, TypeGenerator)]
struct PageItem {
    #[generator(1usize..=3)]
    level: usize,
    #[generator(0..BLOCKS.len())]
    block: usize,
    /// The line breaks after the metadata line and after each line of the block. The last one is
    /// written twice, for the blank line after the item.
    breaks: [LineBreak; 4],
}

impl PageItem {
    fn text(&self, key: usize) -> String {
        let lines = BLOCKS[self.block];
        let mut text = format!("<!-- {} k=\"{key}\" -->", "@".repeat(self.level));
        text.push_str(self.breaks[0].text());
        for (line, line_break) in lines.iter().zip(&self.breaks[1..]) {
            text.push_str(line);
            text.push_str(line_break.text());
        }
        // The same break again, so that a CR and a LF do not make one CRLF
        text + self.breaks[lines.len()].text()
    }

    /// The body that `parse_page` gives the item: its lines joined with LF.
    fn body(&self) -> String {
        BLOCKS[self.block].join("\n")
    }
}

#[derive(Debug, TypeGenerator)]
struct Page {
    front_matter: Option<FrontMatter>,
    #[generator(bolero::produce::<Vec<PageItem>>().with().len(0usize..6))]
    items: Vec<PageItem>,
}

impl Page {
    fn text(&self) -> String {
        let front_matter = self.front_matter.as_ref().map(FrontMatter::text);
        let items = self.items.iter().enumerate().map(|(i, item)| item.text(i));
        front_matter.into_iter().chain(items).collect()
    }
}

// メタデータ行で始まる項目を並べたページは、改行がLF、CRLF、CRだけのどれでも、front matterがあってもなくても、書いた項目の数、レベル、プロパティ、本文のとおりに読まれる。
#[test]
fn a_page_is_read_as_the_items_it_was_written_with() {
    check!().with_type::<Page>().for_each(|page| {
        let text = page.text();
        let read = parse_page(&text);
        let read: Vec<(u32, Option<&str>, &str)> = read
            .items
            .iter()
            .map(|item| {
                let key = item.properties.get("k").map(String::as_str);
                (item.level, key, item.body.as_str())
            })
            .collect();
        let keys: Vec<String> = (0..page.items.len()).map(|i| i.to_string()).collect();
        let bodies: Vec<String> = page.items.iter().map(PageItem::body).collect();
        let written: Vec<(u32, Option<&str>, &str)> = page
            .items
            .iter()
            .zip(&keys)
            .zip(&bodies)
            .map(|((item, key), body)| (item.level as u32, Some(key.as_str()), body.as_str()))
            .collect();
        assert_eq!(read, written, "{text:?}");
    });
}
