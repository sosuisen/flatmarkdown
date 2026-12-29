//! `parse_page` and `parse_body` take any text without a panic, checked with bolero (#58).
//!
//! peta-journal reads `.md` files with `parse_page`. A developer edits those files by hand,
//! and they come through a cloud sync too, so any text can reach the parser. peta-journal
//! reads the JSON of the page and turns the `level` of each item into an `i32`. A level is 1
//! or more: `1` is the shallowest level.
//!
//! `cargo test` runs each property for about one second with random inputs. See DEVELOPMENT.md for
//! longer runs and for `cargo bolero test`.
//!
//! Each property runs on three kinds of input: any string, any bytes read as UTF-8 with
//! `String::from_utf8_lossy` (as a file with broken bytes would be), and a page made of the
//! lines of Flat Markdown: [`Page`] below. Random strings almost never hold a metadata line, a
//! hashtag, a page link, or a block that closes with a line.

mod common;

use bolero::{TypeGenerator, check};
use common::{BlockLine, FrontMatter, LineBreak};
use flatmarkdown::{
    BodyOptions, LinkResolution, parse_body, parse_body_with, parse_page, parse_page_with,
};

/// The options of the parser: the default ones, the ones of peta-journal, and other prefixes
/// of the page links.
#[derive(Debug, TypeGenerator)]
enum Options {
    Default,
    RelativePageLinks,
    Prefixes(#[generator(bolero::produce::<Vec<Prefix>>().with().len(0usize..4))] Vec<Prefix>),
}

#[derive(Debug, TypeGenerator)]
enum Prefix {
    Empty,
    Dot,
    DotDot,
    Slash,
    Hash,
    Letter,
}

impl Prefix {
    fn text(&self) -> &'static str {
        match self {
            Prefix::Empty => "",
            Prefix::Dot => "./",
            Prefix::DotDot => "../",
            Prefix::Slash => "/",
            Prefix::Hash => "#",
            Prefix::Letter => "p",
        }
    }
}

impl Options {
    /// The options to give to `parse_page_with` and `parse_body_with`. `None` for the default
    /// options, which `parse_page` and `parse_body` take.
    fn body_options(&self) -> Option<BodyOptions> {
        match self {
            Options::Default => None,
            Options::RelativePageLinks => Some(BodyOptions::relative_page_links()),
            Options::Prefixes(prefixes) => Some(BodyOptions {
                link_resolution: LinkResolution::On {
                    prefixes: prefixes.iter().map(|p| p.text().to_string()).collect(),
                },
            }),
        }
    }
}

/// A page: maybe front matter, then lines of Flat Markdown, each with its own line break.
#[derive(Debug, TypeGenerator)]
struct Page {
    front_matter: Option<FrontMatter>,
    #[generator(bolero::produce::<Vec<PageLine>>().with().len(0usize..12))]
    lines: Vec<PageLine>,
}

impl Page {
    fn text(&self) -> String {
        let mut text = self
            .front_matter
            .as_ref()
            .map_or_else(String::new, FrontMatter::text);
        for line in &self.lines {
            text.push_str(&line.kind.text());
            if line.run_on != 0 {
                text.push_str(line.line_break.text());
            }
        }
        text
    }
}

#[derive(Debug, TypeGenerator)]
struct PageLine {
    kind: PageLineKind,
    line_break: LineBreak,
    /// One line in four has no line break, and the next line goes on the same line.
    #[generator(0u8..4)]
    run_on: u8,
}

#[derive(Debug, TypeGenerator)]
enum PageLineKind {
    Metadata(Metadata),
    Inline(InlineLine),
    /// A line that may open or close a block
    Block(BlockLine),
}

impl PageLineKind {
    fn text(&self) -> String {
        match self {
            PageLineKind::Metadata(metadata) => metadata.text(),
            PageLineKind::Inline(line) => line.text(),
            PageLineKind::Block(line) => line.text(),
        }
    }
}

/// A metadata line `<!-- @@ ID key="value" -->`: well formed, or broken in one way.
#[derive(Debug, TypeGenerator)]
struct Metadata {
    /// The level
    #[generator(1usize..=4)]
    at_signs: usize,
    id: bool,
    #[generator(bolero::produce::<Vec<Property>>().with().len(0usize..4))]
    properties: Vec<Property>,
    /// The spaces before each element
    #[generator(1usize..=2)]
    spaces: usize,
    #[generator(1usize..=2)]
    spaces_before_end: usize,
    /// Whitespace after `-->`, which is allowed
    trailing: Trailing,
    broken: Option<Broken>,
}

const ID: &str = "2026-09-26-18-14-47-32W15WT";

impl Metadata {
    fn text(&self) -> String {
        let broken = |b: Broken| self.broken == Some(b);
        let mut line = String::new();
        if broken(Broken::LeadingSpace) {
            line.push(' ');
        }
        line.push_str("<!-- ");
        if !broken(Broken::NoAtSign) {
            line.push_str(&"@".repeat(self.at_signs));
        }
        let spaces = if broken(Broken::NoSpaceBetween) {
            String::new()
        } else {
            " ".repeat(self.spaces)
        };
        let id = match self.broken {
            Some(Broken::LowerCaseId) => Some("2026-09-26-18-14-47-32w15wt"),
            Some(Broken::LetterInDate) => Some("2026-09-2X-18-14-47-32W15WT"),
            Some(Broken::ShortId) => Some("2026-09-26"),
            _ => self.id.then_some(ID),
        };
        let mut elements: Vec<String> = id.into_iter().map(str::to_string).collect();
        elements.extend(self.properties.iter().map(Property::text));
        if broken(Broken::IdAfterProperty) {
            elements.push(ID.to_string());
        }
        if let Some(property) = self.broken.and_then(Broken::property) {
            elements.push(property.to_string());
        }
        for element in elements {
            line.push_str(&spaces);
            line.push_str(&element);
        }
        if !broken(Broken::NoSpaceBeforeEnd) {
            line.push_str(&" ".repeat(self.spaces_before_end));
        }
        match self.broken {
            Some(Broken::MissingEnd) => {}
            Some(Broken::EndTwice) => line.push_str("-->-->"),
            Some(Broken::TextAfterEnd) => line.push_str("--> x"),
            _ => line.push_str("-->"),
        }
        line.push_str(self.trailing.text());
        line
    }
}

/// One way to break a metadata line, so that it stays in the body.
#[derive(Debug, Clone, Copy, PartialEq, Eq, TypeGenerator)]
enum Broken {
    LeadingSpace,
    NoAtSign,
    NoSpaceBetween,
    NoSpaceBeforeEnd,
    LowerCaseId,
    LetterInDate,
    ShortId,
    IdAfterProperty,
    EmptyKey,
    QuoteInKey,
    SpaceInKey,
    Unquoted,
    NoValue,
    Unterminated,
    OtherEscape,
    BackslashAtEnd,
    QuoteInValue,
    CommentEndInValue,
    MissingEnd,
    EndTwice,
    TextAfterEnd,
}

impl Broken {
    /// The broken property that this way adds after the others, if it adds one.
    fn property(self) -> Option<&'static str> {
        match self {
            Broken::EmptyKey => Some("=\"v\""),
            Broken::QuoteInKey => Some("k\"=\"v\""),
            Broken::SpaceInKey => Some("k k=\"v\""),
            Broken::Unquoted => Some("k=v"),
            Broken::NoValue => Some("k="),
            Broken::Unterminated => Some("k=\"v"),
            Broken::OtherEscape => Some("k=\"a\\n\""),
            Broken::BackslashAtEnd => Some("k=\"a\\\""),
            Broken::QuoteInValue => Some("k=\"a\"b\""),
            Broken::CommentEndInValue => Some("k=\"a-->b\""),
            _ => None,
        }
    }
}

#[derive(Debug, TypeGenerator)]
enum Trailing {
    None,
    Space,
    Tab,
    IdeographicSpace,
}

impl Trailing {
    fn text(&self) -> &'static str {
        match self {
            Trailing::None => "",
            Trailing::Space => " ",
            Trailing::Tab => "\t",
            Trailing::IdeographicSpace => "\u{3000}",
        }
    }
}

/// A well-formed property `key="value"`.
#[derive(Debug, TypeGenerator)]
struct Property {
    key: Key,
    #[generator(bolero::produce::<Vec<ValuePiece>>().with().len(0usize..4))]
    value: Vec<ValuePiece>,
}

impl Property {
    fn text(&self) -> String {
        let value: String = self.value.iter().map(ValuePiece::text).collect();
        format!("{}=\"{value}\"", self.key.text())
    }
}

#[derive(Debug, TypeGenerator)]
enum Key {
    Short,
    Word,
    WithHyphen,
    Japanese,
}

impl Key {
    fn text(&self) -> &'static str {
        match self {
            Key::Short => "k",
            Key::Word => "plan",
            Key::WithHyphen => "a-b",
            Key::Japanese => "キー",
        }
    }
}

#[derive(Debug, TypeGenerator)]
enum ValuePiece {
    Text,
    Space,
    EscapedQuote,
    EscapedBackslash,
    Equals,
    Hyphens,
    Japanese,
}

impl ValuePiece {
    fn text(&self) -> &'static str {
        match self {
            ValuePiece::Text => "a",
            ValuePiece::Space => " ",
            ValuePiece::EscapedQuote => "\\\"",
            ValuePiece::EscapedBackslash => "\\\\",
            ValuePiece::Equals => "=",
            ValuePiece::Hyphens => "--",
            ValuePiece::Japanese => "値",
        }
    }
}

/// Inline syntax of Flat Markdown and of the comrak extensions it turns on, with the marks
/// that the parser puts into a body while it works (U+FDD0 to U+FDD2).
const INLINES: &[&str] = &[
    "a",
    "日本語",
    "#tag",
    "#a/b",
    "#a/",
    "#/a",
    "#日本",
    "#",
    "##",
    "\\#tag",
    "\\",
    "[p](./p.md)",
    "[p](../d/p.md#2026-09-26-18-14-47-32W15WT)",
    "[p](./p.md#)",
    "[#tag](./tag.md)",
    "[#t/](../t/.md)",
    "[x](./.md)",
    "[x](./ .md)",
    "[x](./a\\#b.md)",
    "[x](https://example.com)",
    "<./p.md>",
    "[[p]]",
    "[[p#id|label]]",
    "[[#id]]",
    "[[]]",
    "[[#]]",
    "[[|l]]",
    "![a](i.png#w=300&h=240)",
    "![a](v.mp4#autoplay&w=)",
    "![a](./p.md#&=)",
    "[^1]",
    "[^Note]",
    "[^__inline_1]",
    "^[note]",
    "[^1]: d",
    "*e*",
    "**s**",
    "~~d~~",
    "==h==",
    "^s^",
    "~s~",
    "||sp||",
    "__u__",
    "`c`",
    "$`m`$",
    "$m$",
    ":smile:",
    "<b>",
    "<!-- @ -->",
    "-->",
    "|",
    "[",
    "]",
    "(",
    ")",
    "\u{FDD0}",
    "\u{FDD1}",
    "\u{FDD2}",
];

/// A line of inline syntax, after a mark of a heading, a list item, a quote, and so on.
#[derive(Debug, TypeGenerator)]
struct InlineLine {
    mark: LineMark,
    #[generator(bolero::produce::<Vec<Inline>>().with().len(1usize..5))]
    inlines: Vec<Inline>,
}

impl InlineLine {
    fn text(&self) -> String {
        let mut line = self.mark.text();
        for inline in &self.inlines {
            if inline.space_before {
                line.push(' ');
            }
            line.push_str(INLINES[inline.index]);
        }
        line
    }
}

#[derive(Debug, TypeGenerator)]
struct Inline {
    space_before: bool,
    #[generator(0..INLINES.len())]
    index: usize,
}

#[derive(Debug, TypeGenerator)]
enum LineMark {
    None,
    /// `#` marks of a heading. Seven or more make no heading.
    Heading(#[generator(1usize..=7)] usize),
    ListItem,
    Task,
    OtherTask,
    Ordered,
    Quote,
    Subtext,
    /// The underline of a setext heading, before the text of the line
    Setext,
    Table,
}

impl LineMark {
    fn text(&self) -> String {
        match self {
            LineMark::None => String::new(),
            LineMark::Heading(marks) => format!("{} ", "#".repeat(*marks)),
            LineMark::ListItem => "- ".to_string(),
            LineMark::Task => "- [ ] ".to_string(),
            LineMark::OtherTask => "- [>] ".to_string(),
            LineMark::Ordered => "1. ".to_string(),
            LineMark::Quote => "> ".to_string(),
            LineMark::Subtext => "-# ".to_string(),
            LineMark::Setext => "===\n".to_string(),
            LineMark::Table => "|a|b|\n|-|-|\n|".to_string(),
        }
    }
}

/// `parse_page` gives back a page whose JSON `Page::from_json` reads back as the same page, and
/// the level of each item is 1 or more and fits in an `i32`. It does not panic either.
fn page_json_reads_back(input: &str, options: &Options) {
    let page = match options.body_options() {
        None => parse_page(input),
        Some(options) => parse_page_with(input, &options),
    };
    let json = page.to_json();
    let read_back = flatmarkdown_ast::Page::from_json(&json)
        .unwrap_or_else(|e| panic!("{input:?} gave {json:?}: {e}"));
    assert_eq!(read_back, page, "{input:?} gave {json:?}");
    for item in &page.items {
        assert!(
            item.level >= 1 && i32::try_from(item.level).is_ok(),
            "{input:?} gave the level {}",
            item.level
        );
    }
}

/// `parse_body` and `parse_body_with` do not panic.
fn body_parses(input: &str, options: &Options) {
    let _ast = match options.body_options() {
        None => parse_body(input),
        Some(options) => parse_body_with(input, &options),
    };
}

// どの文字列をparse_pageに渡しても、panicせず、JSONはPage::from_jsonで同じページに読み直せ、項目のlevelは1以上でi32に収まる。
#[test]
fn page_of_any_text_reads_back_from_its_json() {
    check!()
        .with_type::<(String, Options)>()
        .for_each(|(input, options)| page_json_reads_back(input, options));
}

// どのバイト列をUTF-8として読んでparse_pageに渡しても、panicせず、JSONはPage::from_jsonで同じページに読み直せ、項目のlevelは1以上でi32に収まる。
#[test]
fn page_of_any_bytes_reads_back_from_its_json() {
    check!()
        .with_type::<(Vec<u8>, Options)>()
        .for_each(|(bytes, options)| {
            page_json_reads_back(&String::from_utf8_lossy(bytes), options)
        });
}

// Flat Markdownの行でできた、どのページをparse_pageに渡しても、panicせず、JSONはPage::from_jsonで同じページに読み直せ、項目のlevelは1以上でi32に収まる。
#[test]
fn page_of_flat_markdown_lines_reads_back_from_its_json() {
    check!()
        .with_type::<(Page, Options)>()
        .for_each(|(page, options)| page_json_reads_back(&page.text(), options));
}

// どの文字列も、parse_bodyとparse_body_withはpanicせずに解析する。
#[test]
fn any_text_parses_as_a_body() {
    check!()
        .with_type::<(String, Options)>()
        .for_each(|(input, options)| body_parses(input, options));
}

// どのバイト列も、UTF-8として読めば、parse_bodyとparse_body_withはpanicせずに解析する。
#[test]
fn any_bytes_parse_as_a_body() {
    check!()
        .with_type::<(Vec<u8>, Options)>()
        .for_each(|(bytes, options)| body_parses(&String::from_utf8_lossy(bytes), options));
}

// Flat Markdownの行でできた、どの本文も、parse_bodyとparse_body_withはpanicせずに解析する。
#[test]
fn flat_markdown_lines_parse_as_a_body() {
    check!()
        .with_type::<(Page, Options)>()
        .for_each(|(page, options)| body_parses(&page.text(), options));
}
