//! Property tests of the escaping and the tags of the HTML (issue #60).
//!
//! The inputs are made by bolero. `cargo test` runs each property for about a second with random
//! inputs, and shrinks an input that fails. `cargo bolero test <name>` fuzzes one.
//!
//! The HTML is read back with the tokenizer of html5ever, not with its tree builder. The tree
//! builder moves elements around to follow the content model (a table in a paragraph, a `li`
//! without a list), and these tests are about what the renderer writes, not where a browser
//! puts it.
//!
//! The ASTs come from two places: Markdown given to `parse_body`, and [`GenNode`], which makes
//! the kinds of nodes that the parser rarely makes, with `"`, `<` and `&` in every string.

use std::cell::RefCell;

use bolero::generator::bolero_generator::Driver;
use bolero::generator::{ValueGenerator, produce};
use bolero::{TypeGenerator, check};
use flatmarkdown::parse_body;
use flatmarkdown_ast::{AlertType, Alignment, ListDelimiter, ListType, Node, extract_text};
use flatmarkdown_ast2html::{
    HtmlOptions, ast_to_html, ast_to_html_with, fill_href, split_wikilink,
};
use html5ever::tendril::StrTendril;
use html5ever::tokenizer::{
    BufferQueue, TagKind, Token, TokenSink, TokenSinkResult, Tokenizer, TokenizerOpts,
};

// ── Reading the HTML back ──

/// A token of the HTML, as the tokenizer of html5ever reads it. Character references are
/// already decoded.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Tok {
    Start {
        name: String,
        attrs: Vec<(String, String)>,
    },
    End {
        name: String,
    },
    Text(String),
    /// A comment, a DOCTYPE: nothing that the renderer writes.
    Other(String),
}

#[derive(Default)]
struct Sink(RefCell<Vec<Tok>>);

impl TokenSink for Sink {
    type Handle = ();

    fn process_token(&self, token: Token, _line_number: u64) -> TokenSinkResult<()> {
        let tok = match token {
            Token::TagToken(tag) => match tag.kind {
                TagKind::StartTag => Tok::Start {
                    name: tag.name.to_string(),
                    attrs: tag
                        .attrs
                        .iter()
                        .map(|a| (a.name.local.to_string(), a.value.to_string()))
                        .collect(),
                },
                TagKind::EndTag => Tok::End {
                    name: tag.name.to_string(),
                },
            },
            Token::CharacterTokens(text) => Tok::Text(text.to_string()),
            Token::NullCharacterToken => Tok::Text("\0".to_string()),
            Token::CommentToken(text) => Tok::Other(format!("<!--{text}-->")),
            Token::DoctypeToken(doctype) => Tok::Other(format!("{doctype:?}")),
            Token::EOFToken | Token::ParseError(_) => return TokenSinkResult::Continue,
        };
        self.0.borrow_mut().push(tok);
        TokenSinkResult::Continue
    }
}

/// The tokens of `html`.
fn tokens(html: &str) -> Vec<Tok> {
    let tokenizer = Tokenizer::new(Sink::default(), TokenizerOpts::default());
    let input = BufferQueue::default();
    input.push_back(StrTendril::from(html));
    let _ = tokenizer.feed(&input);
    tokenizer.end();
    tokenizer.sink.0.take()
}

/// The elements that have no end tag.
const VOID: &[&str] = &["br", "hr", "img", "input"];

/// Checks that every start tag of `html` has its end tag, in order, and that nothing else than
/// tags and text is in it.
fn assert_tags_balance(html: &str) {
    let mut open: Vec<String> = Vec::new();
    for tok in tokens(html) {
        match tok {
            Tok::Start { name, .. } if VOID.contains(&name.as_str()) => {}
            Tok::Start { name, .. } => open.push(name),
            Tok::End { name } => {
                assert_eq!(
                    open.pop().as_deref(),
                    Some(name.as_str()),
                    "an end tag does not match its start tag in {html:?}"
                );
            }
            Tok::Text(_) => {}
            Tok::Other(other) => panic!("{other} is not a tag in {html:?}"),
        }
    }
    assert!(open.is_empty(), "{open:?} are not closed in {html:?}");
}

/// The text of `html`, with the character references decoded.
fn text_of(html: &str) -> String {
    tokens(html)
        .into_iter()
        .filter_map(|tok| match tok {
            Tok::Text(text) => Some(text),
            _ => None,
        })
        .collect()
}

/// `s` without its white space. The renderer puts line breaks between the blocks, so the text
/// is compared without them.
fn without_space(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

/// `value` as an attribute value reads back: HTML turns a CR into a LF before it reads anything,
/// and a NUL in an attribute into U+FFFD. Neither comes from the renderer.
fn as_read_back(value: &str) -> String {
    value
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\0', "\u{FFFD}")
}

/// The first start tag of `html` that is named `name`, with its attributes.
fn attributes_of(html: &str, name: &str) -> Vec<(String, String)> {
    tokens(html)
        .into_iter()
        .find_map(|tok| match tok {
            Tok::Start { name: n, attrs } if n == name => Some(attrs),
            _ => None,
        })
        .unwrap_or_else(|| panic!("no <{name}> in {html:?}"))
}

/// The attributes as `(name, value)` pairs, the values as they read back.
fn attrs(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
    pairs
        .iter()
        .map(|(name, value)| (name.to_string(), as_read_back(value)))
        .collect()
}

// ── What the reader sees ──

/// The text that the HTML of `node` shows: [`extract_text`], with the text of the nodes that
/// show more than their `Text` children (code, math, hashtags, footnote labels, the title of an
/// alert, emoji). An image shows its text in the `alt` attribute, not as text.
fn shown_text(node: &Node) -> String {
    match node {
        Node::Text { .. } => extract_text(node),
        Node::Code { literal } | Node::CodeBlock { literal, .. } | Node::Math { literal } => {
            literal.clone()
        }
        Node::Hashtag { value } => format!("#{value}"),
        Node::Shortcode { emoji, .. } => emoji.clone(),
        Node::FootnoteReference { name, .. } => format!("[{}]", label(name)),
        Node::FootnoteDefinition { name, children } => {
            format!("[{}]:{}", label(name), shown_all(children))
        }
        Node::Alert {
            alert_type,
            title,
            children,
        } => {
            let shown = match alert_type {
                AlertType::Note => "Note",
                AlertType::Tip => "Tip",
                AlertType::Important => "Important",
                AlertType::Warning => "Warning",
                AlertType::Caution => "Caution",
            };
            format!(
                "{}{}",
                title.as_deref().unwrap_or(shown),
                shown_all(children)
            )
        }
        Node::Embed { .. } | Node::HtmlInline { .. } | Node::HtmlBlock { .. } => String::new(),
        // A list takes each child as an item, and a table each child as a row and each child of
        // a row as a cell: only their children are rendered, whatever node they are. The header
        // rows go first, into the thead.
        Node::List { children, .. } => grandchildren(children),
        Node::Table { children, .. } => {
            let (header, body): (Vec<&Node>, Vec<&Node>) = children
                .iter()
                .partition(|row| matches!(row, Node::TableRow { header: true, .. }));
            header
                .into_iter()
                .chain(body)
                .map(|row| grandchildren(row.children()))
                .collect()
        }
        _ => shown_all(node.children()),
    }
}

/// The text of the children of each of `nodes`.
fn grandchildren(nodes: &[Node]) -> String {
    nodes
        .iter()
        .map(|node| shown_all(node.children()))
        .collect()
}

fn shown_all(nodes: &[Node]) -> String {
    nodes.iter().map(shown_text).collect()
}

/// The label of a footnote, as the reader sees it.
fn label(name: &str) -> &str {
    name.strip_prefix("__inline_").unwrap_or(name)
}

/// `node` with its raw HTML turned into text. The properties of the tags and of the text hold
/// only without raw HTML, which is written as it is (ADR 026 of peta-journal).
fn without_raw_html(node: Node) -> Node {
    let mut node = match node {
        Node::HtmlInline { value } => Node::Text { value },
        Node::HtmlBlock { literal, .. } => Node::Text { value: literal },
        node => node,
    };
    if let Some(children) = node.children_mut() {
        let taken = std::mem::take(children);
        *children = taken.into_iter().map(without_raw_html).collect();
    }
    node
}

// ── Strings ──

/// A part of a [`Txt`]: mostly the characters that HTML treats in a special way.
#[derive(Debug, Clone, TypeGenerator)]
enum Piece {
    Quote,
    Apostrophe,
    Less,
    Greater,
    Ampersand,
    /// A character reference written as text: it must stay text.
    Reference,
    Hash,
    /// The part of a href template that takes the name.
    Braces,
    /// The prefix of the name of an inline footnote.
    InlineFootnote,
    Letter,
    /// A digit, which the fragment pattern `\d+` matches.
    Digit,
    Space,
    Newline,
    CarriageReturn,
    Nul,
    Any(char),
}

impl Piece {
    fn push_to(&self, s: &mut String) {
        match self {
            Piece::Quote => s.push('"'),
            Piece::Apostrophe => s.push('\''),
            Piece::Less => s.push('<'),
            Piece::Greater => s.push('>'),
            Piece::Ampersand => s.push('&'),
            Piece::Reference => s.push_str("&quot;"),
            Piece::Hash => s.push('#'),
            Piece::Braces => s.push_str("{}"),
            Piece::InlineFootnote => s.push_str("__inline_"),
            Piece::Letter => s.push('a'),
            Piece::Digit => s.push('1'),
            Piece::Space => s.push(' '),
            Piece::Newline => s.push('\n'),
            Piece::CarriageReturn => s.push('\r'),
            Piece::Nul => s.push('\0'),
            Piece::Any(c) => s.push(*c),
        }
    }
}

/// A string made of up to twelve [`Piece`]s.
#[derive(Debug, Clone)]
struct Txt(Vec<Piece>);

impl TypeGenerator for Txt {
    fn generate<D: Driver>(driver: &mut D) -> Option<Self> {
        produce::<Vec<Piece>>()
            .with()
            .len(0usize..=12)
            .generate(driver)
            .map(Txt)
    }
}

impl Txt {
    fn text(&self) -> String {
        let mut s = String::new();
        for piece in &self.0 {
            piece.push_to(&mut s);
        }
        s
    }
}

// ── Markdown ──

/// A part of the Markdown given to `parse_body`: the marks of the syntax, so that the parser
/// makes many kinds of nodes.
#[derive(Debug, Clone, TypeGenerator)]
enum MdPiece {
    Mark(#[generator(0..MARKS.len())] usize),
    Text(Piece),
}

const MARKS: &[&str] = &[
    "[",
    "](",
    ")",
    "![",
    "[[",
    "]]",
    "[^",
    "]: ",
    " \"",
    "*",
    "_",
    "~~",
    "`",
    "\n```",
    "# ",
    "\n",
    "\n\n",
    "> ",
    ">>>\n",
    "- ",
    "1. ",
    "- [ ] ",
    "- [x] ",
    "|",
    "\n|---|---|\n",
    "$",
    "> [!NOTE]\n",
    ":smile:",
    "==",
    "^",
    "~",
    "||",
    "-# ",
    "#tag",
    "http://a.example/",
    "\\",
    "<b>",
    "</b>",
    "<!-- c -->",
    "    ",
    "---\n",
    "^[",
    "<http://a.example/>",
    "&amp;",
];

fn markdown(pieces: &[MdPiece]) -> String {
    let mut s = String::new();
    for piece in pieces {
        match piece {
            MdPiece::Mark(i) => s.push_str(MARKS[*i]),
            MdPiece::Text(piece) => piece.push_to(&mut s),
        }
    }
    s
}

// ── ASTs ──

/// A node of any kind, with any strings. Turned into a [`Node`] by [`GenNode::node`].
#[derive(Debug, Clone, TypeGenerator)]
enum GenNode {
    Document(Kids),
    Paragraph(Kids),
    Heading(u8, Kids),
    CodeBlock(bool, Txt, Txt),
    BlockQuote(Kids),
    MultilineBlockQuote(Kids),
    List(bool, u32, bool, Kids),
    Item(Kids),
    TaskItem(Option<Txt>, Kids),
    Table(Vec<GenAlignment>, Kids),
    TableRow(bool, Kids),
    TableCell(Kids),
    ThematicBreak,
    HtmlBlock(Txt),
    FootnoteDefinition(Txt, Kids),
    Alert(GenAlertType, Option<Txt>, Kids),
    Subtext(Kids),
    Text(Txt),
    Softbreak,
    Linebreak,
    Styled(Style, Kids),
    Code(Txt),
    Link(Txt, Txt, Kids),
    Embed(Txt, Txt, Kids),
    FootnoteReference(Txt, u32),
    Shortcode(Txt, Txt),
    Math(Txt),
    HtmlInline(Txt),
    Wikilink(Txt, Kids),
    Hashtag(Txt),
    Unknown(Txt, Kids),
}

#[derive(Debug, Clone, TypeGenerator)]
enum GenAlignment {
    None,
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, TypeGenerator)]
enum GenAlertType {
    Note,
    Tip,
    Important,
    Warning,
    Caution,
}

/// The inline nodes that only wrap their children.
#[derive(Debug, Clone, TypeGenerator)]
enum Style {
    Emph,
    Strong,
    Strikethrough,
    Underline,
    Highlight,
    Superscript,
    Subscript,
    SpoileredText,
}

fn nodes(kids: &Kids) -> Vec<Node> {
    kids.0.iter().map(GenNode::node).collect()
}

/// The children of a [`GenNode`]: at most four, so that the bytes of an input make a deep tree
/// rather than one wide level. bolero makes up to 64 items of a `Vec` by default.
#[derive(Debug, Clone)]
struct Kids(Vec<GenNode>);

impl TypeGenerator for Kids {
    fn generate<D: Driver>(driver: &mut D) -> Option<Self> {
        produce::<Vec<GenNode>>()
            .with()
            .len(0usize..=4)
            .generate(driver)
            .map(Kids)
    }
}

impl GenNode {
    fn node(&self) -> Node {
        match self {
            GenNode::Document(c) => Node::Document { children: nodes(c) },
            GenNode::Paragraph(c) => Node::Paragraph { children: nodes(c) },
            GenNode::Heading(level, c) => Node::Heading {
                level: *level,
                children: nodes(c),
            },
            GenNode::CodeBlock(fenced, info, literal) => Node::CodeBlock {
                fenced: *fenced,
                info: info.text(),
                literal: literal.text(),
            },
            GenNode::BlockQuote(c) => Node::BlockQuote { children: nodes(c) },
            GenNode::MultilineBlockQuote(c) => Node::MultilineBlockQuote { children: nodes(c) },
            GenNode::List(ordered, start, tight, c) => Node::List {
                list_type: if *ordered {
                    ListType::Ordered
                } else {
                    ListType::Bullet
                },
                start: *start,
                tight: *tight,
                delimiter: ListDelimiter::default(),
                children: nodes(c),
            },
            GenNode::Item(c) => Node::Item {
                list_type: ListType::default(),
                start: 0,
                children: nodes(c),
            },
            GenNode::TaskItem(symbol, c) => Node::TaskItem {
                symbol: symbol.as_ref().map(Txt::text),
                children: nodes(c),
            },
            GenNode::Table(alignments, c) => Node::Table {
                alignments: alignments
                    .iter()
                    .map(|a| match a {
                        GenAlignment::None => Alignment::None,
                        GenAlignment::Left => Alignment::Left,
                        GenAlignment::Center => Alignment::Center,
                        GenAlignment::Right => Alignment::Right,
                    })
                    .collect(),
                num_columns: 0,
                num_rows: 0,
                children: nodes(c),
            },
            GenNode::TableRow(header, c) => Node::TableRow {
                header: *header,
                children: nodes(c),
            },
            GenNode::TableCell(c) => Node::TableCell { children: nodes(c) },
            GenNode::ThematicBreak => Node::ThematicBreak,
            GenNode::HtmlBlock(literal) => Node::HtmlBlock {
                block_type: 6,
                literal: literal.text(),
            },
            GenNode::FootnoteDefinition(name, c) => Node::FootnoteDefinition {
                name: name.text(),
                children: nodes(c),
            },
            GenNode::Alert(alert_type, title, c) => Node::Alert {
                alert_type: match alert_type {
                    GenAlertType::Note => AlertType::Note,
                    GenAlertType::Tip => AlertType::Tip,
                    GenAlertType::Important => AlertType::Important,
                    GenAlertType::Warning => AlertType::Warning,
                    GenAlertType::Caution => AlertType::Caution,
                },
                title: title.as_ref().map(Txt::text),
                children: nodes(c),
            },
            GenNode::Subtext(c) => Node::Subtext { children: nodes(c) },
            GenNode::Text(value) => Node::Text {
                value: value.text(),
            },
            GenNode::Softbreak => Node::Softbreak,
            GenNode::Linebreak => Node::Linebreak,
            GenNode::Styled(style, c) => {
                let children = nodes(c);
                match style {
                    Style::Emph => Node::Emph { children },
                    Style::Strong => Node::Strong { children },
                    Style::Strikethrough => Node::Strikethrough { children },
                    Style::Underline => Node::Underline { children },
                    Style::Highlight => Node::Highlight { children },
                    Style::Superscript => Node::Superscript { children },
                    Style::Subscript => Node::Subscript { children },
                    Style::SpoileredText => Node::SpoileredText { children },
                }
            }
            GenNode::Code(literal) => Node::Code {
                literal: literal.text(),
            },
            GenNode::Link(url, title, c) => Node::Link {
                url: url.text(),
                title: title.text(),
                children: nodes(c),
            },
            GenNode::Embed(url, title, c) => Node::Embed {
                url: url.text(),
                title: title.text(),
                props: Default::default(),
                children: nodes(c),
            },
            GenNode::FootnoteReference(name, ref_num) => Node::FootnoteReference {
                name: name.text(),
                ref_num: *ref_num,
                ix: 0,
            },
            GenNode::Shortcode(code, emoji) => Node::Shortcode {
                code: code.text(),
                emoji: emoji.text(),
            },
            GenNode::Math(literal) => Node::Math {
                literal: literal.text(),
            },
            GenNode::HtmlInline(value) => Node::HtmlInline {
                value: value.text(),
            },
            GenNode::Wikilink(url, c) => Node::Wikilink {
                url: url.text(),
                children: nodes(c),
            },
            GenNode::Hashtag(value) => Node::Hashtag {
                value: value.text(),
            },
            GenNode::Unknown(node_type, c) => Node::Unknown {
                node_type: node_type.text(),
                children: nodes(c),
            },
        }
    }
}

/// The options of the renderer, with any href templates.
#[derive(Debug, Clone, TypeGenerator)]
struct GenOptions {
    hashtag_href: Txt,
    wikilink_href: Txt,
    pattern: Pattern,
}

#[derive(Debug, Clone, TypeGenerator)]
enum Pattern {
    Empty,
    Digits,
    Anything,
    NotARegex,
}

impl GenOptions {
    fn options(&self) -> HtmlOptions {
        HtmlOptions {
            hashtag_href: self.hashtag_href.text(),
            wikilink_href: self.wikilink_href.text(),
            wikilink_fragment_pattern: self.pattern.text().to_string(),
        }
    }
}

impl Pattern {
    fn text(&self) -> &'static str {
        match self {
            Pattern::Empty => "",
            Pattern::Digits => r"\d+",
            Pattern::Anything => ".*",
            Pattern::NotARegex => "(",
        }
    }
}

// ── Properties ──

/// How deep a [`GenNode`] tree goes. bolero stops at 5 by default, which is just a list item in a
/// document: a link in a strong text in a table cell is deeper.
const MAX_DEPTH: usize = 8;

/// Checks the tags and the text of the HTML of `node`, which has no raw HTML.
fn assert_tags_and_text(node: &Node, html: &str) {
    assert_tags_balance(html);
    assert_eq!(
        without_space(&text_of(html)),
        without_space(&shown_text(node)),
        "the text of {html:?} is not the text of the AST"
    );
}

// 生のHTMLを含まないASTでは、Markdownから作ったものでも、出力のタグの開きと閉じがそろい、テキストはASTのテキストと一致する。
#[test]
fn the_html_of_parsed_markdown_has_balanced_tags_and_the_text_of_the_ast() {
    check!()
        .with_type::<Vec<MdPiece>>()
        .for_each(|pieces: &Vec<MdPiece>| {
            let node = without_raw_html(parse_body(&markdown(pieces)));
            assert_tags_and_text(&node, &ast_to_html(&node));
        });
}

// 生のHTMLを含まないASTでは、どんな形のASTでも、出力のタグの開きと閉じがそろい、テキストはASTのテキストと一致する。
#[test]
fn the_html_of_any_ast_has_balanced_tags_and_the_text_of_the_ast() {
    check!()
        .with_type::<(GenNode, GenOptions)>()
        .with_max_depth(MAX_DEPTH)
        .for_each(|(gen_node, options): &(GenNode, GenOptions)| {
            let node = without_raw_html(gen_node.node());
            assert_tags_and_text(&node, &ast_to_html_with(&node, &options.options()));
        });
}

// どんなASTを渡しても、生のHTMLを含んでいても、panicしない。
#[test]
fn rendering_any_ast_does_not_panic() {
    check!()
        .with_type::<(GenNode, GenOptions)>()
        .with_max_depth(MAX_DEPTH)
        .for_each(|(gen_node, options): &(GenNode, GenOptions)| {
            ast_to_html_with(&gen_node.node(), &options.options());
        });
}

// リンクのURLと題は、"や<や&を含んでも、a要素のhrefとtitleの値のまま読み戻せる。
#[test]
fn the_url_and_the_title_of_a_link_stay_in_their_attributes() {
    check!()
        .with_type::<(Txt, Txt)>()
        .for_each(|(url, title): &(Txt, Txt)| {
            let (url, title) = (url.text(), title.text());
            let link = Node::Link {
                url: url.clone(),
                title: title.clone(),
                children: vec![],
            };
            let expected = if title.is_empty() {
                attrs(&[("href", &url)])
            } else {
                attrs(&[("href", &url), ("title", &title)])
            };
            assert_eq!(attributes_of(&ast_to_html(&link), "a"), expected);
        });
}

/// A child of the description of an image, and the text that it gives to the `alt`.
#[derive(Debug, Clone, TypeGenerator)]
enum AltPart {
    Text(Txt),
    Code(Txt),
    Hashtag(Txt),
    HtmlInline(Txt),
    Emph(Txt),
}

impl AltPart {
    /// The node, and its text in the `alt`: the README says that the `alt` holds only the text
    /// of the description, without tags.
    fn node_and_text(&self) -> (Node, String) {
        match self {
            AltPart::Text(t) => (Node::Text { value: t.text() }, t.text()),
            AltPart::Code(t) => (Node::Code { literal: t.text() }, t.text()),
            AltPart::Hashtag(t) => (Node::Hashtag { value: t.text() }, format!("#{}", t.text())),
            AltPart::HtmlInline(t) => (Node::HtmlInline { value: t.text() }, t.text()),
            AltPart::Emph(t) => (
                Node::Emph {
                    children: vec![Node::Text { value: t.text() }],
                },
                t.text(),
            ),
        }
    }
}

// 画像のURL、題、代わりのテキストは、"や<や&を含んでも、img要素のsrc、title、altの値のまま読み戻せる。代わりのテキストは、コード、ハッシュタグ、生のHTML、強調の文字も含む。
#[test]
fn the_url_the_title_and_the_text_of_an_image_stay_in_their_attributes() {
    check!().with_type::<(Txt, Txt, Vec<AltPart>)>().for_each(
        |(url, title, parts): &(Txt, Txt, Vec<AltPart>)| {
            let (url, title) = (url.text(), title.text());
            let (children, alt): (Vec<Node>, String) =
                parts.iter().map(AltPart::node_and_text).unzip();
            let image = Node::Embed {
                url: url.clone(),
                title: title.clone(),
                props: Default::default(),
                children,
            };
            let expected = if title.is_empty() {
                attrs(&[("src", &url), ("alt", &alt)])
            } else {
                attrs(&[("src", &url), ("alt", &alt), ("title", &title)])
            };
            assert_eq!(attributes_of(&ast_to_html(&image), "img"), expected);
        },
    );
}

// 脚注の参照の名前は、"や<や&を含んでも、idとhrefの値のまま読み戻せる。
#[test]
fn the_name_of_a_footnote_reference_stays_in_its_attributes() {
    check!()
        .with_type::<(Txt, bool)>()
        .for_each(|(name, second): &(Txt, bool)| {
            let name = name.text();
            let ref_num = if *second { 2 } else { 1 };
            let html = ast_to_html(&Node::FootnoteReference {
                name: name.clone(),
                ref_num,
                ix: 0,
            });
            let id = if *second {
                format!("fnref-{name}-2")
            } else {
                format!("fnref-{name}")
            };
            assert_eq!(
                attributes_of(&html, "sup"),
                attrs(&[("id", &id), ("class", "footnote-ref")])
            );
            assert_eq!(
                attributes_of(&html, "a"),
                attrs(&[("href", &format!("#fn-{name}"))])
            );
        });
}

// 脚注の定義の名前は、"や<や&を含んでも、idとhrefの値のまま読み戻せる。
#[test]
fn the_name_of_a_footnote_definition_stays_in_its_attributes() {
    check!().with_type::<Txt>().for_each(|name: &Txt| {
        let name = name.text();
        let html = ast_to_html(&Node::FootnoteDefinition {
            name: name.clone(),
            children: vec![],
        });
        assert_eq!(
            attributes_of(&html, "div"),
            attrs(&[("id", &format!("fn-{name}")), ("class", "footnote")])
        );
        assert_eq!(
            attributes_of(&html, "a"),
            attrs(&[
                ("href", &format!("#fnref-{name}")),
                ("class", "footnote-label")
            ])
        );
    });
}

// ハッシュタグのhrefは、テンプレートに"や<や&があっても、fill_hrefの値のまま読み戻せる。
#[test]
fn the_href_of_a_hashtag_stays_in_its_attribute() {
    check!()
        .with_type::<(Txt, Txt)>()
        .for_each(|(template, value): &(Txt, Txt)| {
            let (template, value) = (template.text(), value.text());
            let options = HtmlOptions {
                hashtag_href: template.clone(),
                ..HtmlOptions::default()
            };
            let html = ast_to_html_with(
                &Node::Hashtag {
                    value: value.clone(),
                },
                &options,
            );
            assert_eq!(
                attributes_of(&html, "a"),
                attrs(&[
                    ("href", &fill_href(&template, &value)),
                    ("class", "hashtag")
                ])
            );
        });
}

// コードブロックの情報文字列は、"や<や&を含んでも、classの値のまま読み戻せる。
#[test]
fn the_info_string_of_a_code_block_stays_in_its_attribute() {
    check!().with_type::<Txt>().for_each(|info: &Txt| {
        let info = info.text();
        let html = ast_to_html(&Node::CodeBlock {
            fenced: true,
            info: info.clone(),
            literal: String::new(),
        });
        let expected = if info.is_empty() || info == "text" {
            vec![]
        } else {
            attrs(&[("class", &format!("language-{info}"))])
        };
        assert_eq!(attributes_of(&html, "code"), expected);
    });
}

// ウィキリンクのhrefは、テンプレートやURLに"や<や&があっても、名前をテンプレートに入れ、fragmentを#の後ろに符号化してつないだ値のまま読み戻せる。
#[test]
fn the_href_of_a_wikilink_stays_in_its_attribute() {
    check!().with_type::<(Txt, Txt, Pattern)>().for_each(
        |(template, url, pattern): &(Txt, Txt, Pattern)| {
            let (template, url) = (template.text(), url.text());
            let options = HtmlOptions {
                wikilink_href: template.clone(),
                wikilink_fragment_pattern: pattern.text().to_string(),
                ..HtmlOptions::default()
            };
            let html = ast_to_html_with(
                &Node::Wikilink {
                    url: url.clone(),
                    children: vec![],
                },
                &options,
            );
            // `fill_href("{}", fragment)` is the fragment, percent-encoded as a name is.
            let (name, fragment) = split_wikilink(&url, pattern.text());
            let mut href = fill_href(&template, name);
            if let Some(fragment) = fragment {
                href = format!("{href}#{}", fill_href("{}", fragment));
            }
            assert_eq!(
                attributes_of(&html, "a"),
                attrs(&[("href", &href), ("data-wikilink", "true")])
            );
        },
    );
}
