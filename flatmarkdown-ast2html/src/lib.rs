//! Renders the Flat Markdown AST to HTML.
//!
//! The AST is the [`Node`] of the `flatmarkdown-ast` crate. This crate has no Markdown parser:
//! the `flatmarkdown` crate makes the AST from Markdown, and `Node::from_json` reads it from
//! JSON.
//!
//! The HTML is made for content that you trust. Raw HTML of the AST is written as it is, and
//! the URL of a link is not checked.

use std::cell::RefCell;

use flatmarkdown_ast::{AlertType, Alignment, ListType, Node};
use regex_lite::Regex;

/// The part of an href template that is replaced by the name of the page or the tag.
const NAME: &str = "{}";

/// How [`ast_to_html_with`] writes the HTML.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HtmlOptions {
    /// The href of a hashtag. Every `{}` in it is replaced by the tag name, so `"/tags/{}"`
    /// gives `<a href="/tags/Rust" class="hashtag">#Rust</a>`. The default is `"{}"`: the
    /// tag name alone.
    pub hashtag_href: String,
    /// The href of a wikilink. Every `{}` in it is replaced by the name in the URL of the
    /// wikilink. See [`split_wikilink`] for the name.
    pub wikilink_href: String,
    /// The pattern of the fragment of a wikilink, as a regular expression. It must match the
    /// whole text after the last `#` of the URL. Then that text goes after the href as
    /// `#<fragment>`, and the text before the `#` is the name. The default is empty: every
    /// `#` is a part of the name.
    pub wikilink_fragment_pattern: String,
}

impl Default for HtmlOptions {
    fn default() -> Self {
        HtmlOptions {
            hashtag_href: NAME.to_string(),
            wikilink_href: NAME.to_string(),
            wikilink_fragment_pattern: String::new(),
        }
    }
}

/// The characters that stay as they are in an encoded name. They are the characters that
/// `encodeURI` of JavaScript does not encode, without `?` and `#`. Every other byte of the
/// UTF-8 text becomes `%XX`.
const KEPT: &[u8] = b"-_.!~*'();/:@&=+$,";

/// `name` with every character outside the letters, the digits and [`KEPT`] percent-encoded.
fn encoded(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for &byte in name.as_bytes() {
        if byte.is_ascii_alphanumeric() || KEPT.contains(&byte) {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The href template of the URLs that start with `prefix`. The prefix is percent-encoded as a
/// name is, so `/pages/` gives `/pages/{}`. Braces in the prefix are encoded too, so they never
/// take the name.
pub fn href_template_from_prefix(prefix: &str) -> String {
    format!("{}{NAME}", encoded(prefix))
}

/// The URL that `template` makes for `name`: every `{}` in the template is replaced by the
/// name, percent-encoded. The URL is not escaped for HTML.
pub fn fill_href(template: &str, name: &str) -> String {
    template.replace(NAME, &encoded(name))
}

thread_local! {
    /// The last pattern of a fragment, and its regular expression. A page renders many
    /// wikilinks with the same pattern, so it is compiled once. `None` means that the pattern
    /// is not a regular expression.
    static FRAGMENT: RefCell<Option<(String, Option<Regex>)>> = const { RefCell::new(None) };
}

/// Whether `pattern` matches the whole `text`. An empty pattern, and a pattern that is not a
/// regular expression, match nothing.
fn is_fragment(pattern: &str, text: &str) -> bool {
    if pattern.is_empty() {
        return false;
    }
    FRAGMENT.with(|last| {
        let mut last = last.borrow_mut();
        if last
            .as_ref()
            .is_none_or(|(compiled, _)| compiled != pattern)
        {
            let regex = Regex::new(&format!("^(?:{pattern})$")).ok();
            *last = Some((pattern.to_string(), regex));
        }
        last.as_ref()
            .and_then(|(_, regex)| regex.as_ref())
            .is_some_and(|regex| regex.is_match(text))
    })
}

/// The name and the fragment in the URL of a wikilink.
///
/// The fragment is the text after the last `#`, when `fragment_pattern` matches the whole of
/// it. The name is then the text before that `#`. Otherwise the whole URL is the name, and
/// there is no fragment. So `C##20260426035700_QZ998PX` is the page `C#` and the fragment
/// `20260426035700_QZ998PX` when the pattern matches the fragment, and `C#` is always a name.
///
/// An empty pattern, or one that is not a regular expression, matches nothing.
pub fn split_wikilink<'a>(url: &'a str, fragment_pattern: &str) -> (&'a str, Option<&'a str>) {
    match url.rsplit_once('#') {
        Some((name, fragment)) if is_fragment(fragment_pattern, fragment) => (name, Some(fragment)),
        _ => (url, None),
    }
}

/// The escaped href of a wikilink to `url`. The fragment goes after the filled template, so
/// that it ends the URL even when the template has text after `{}`.
fn wikilink_href(o: &HtmlOptions, url: &str) -> String {
    let (name, fragment) = split_wikilink(url, &o.wikilink_fragment_pattern);
    let mut href = fill_href(&o.wikilink_href, name);
    if let Some(fragment) = fragment {
        href.push('#');
        href.push_str(&encoded(fragment));
    }
    escape_html(&href)
}

/// The escaped href that `template` makes for `name`.
fn href(template: &str, name: &str) -> String {
    escape_html(&fill_href(template, name))
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The text of a node and its descendants, without any markup: what the `alt` of an image holds.
/// Raw inline HTML counts as text, as in the CommonMark reference renderer.
fn plain_text(node: &Node) -> String {
    match node {
        Node::Text { value } | Node::HtmlInline { value } => value.clone(),
        Node::Code { literal } => literal.clone(),
        Node::Hashtag { value } => format!("#{value}"),
        Node::Softbreak | Node::Linebreak => " ".to_string(),
        _ => node.children().iter().map(plain_text).collect(),
    }
}

fn render_all(nodes: &[Node], o: &HtmlOptions) -> String {
    nodes.iter().map(|node| ast_to_html_with(node, o)).collect()
}

fn render_children(node: &Node, o: &HtmlOptions) -> String {
    render_all(node.children(), o)
}

/// Renders the children of a list item in tight or non-tight mode.
/// In tight mode, top-level paragraph children are rendered without `<p>` wrappers.
fn render_item_content(item: &Node, tight: bool, o: &HtmlOptions) -> String {
    item.children()
        .iter()
        .map(|child| match child {
            Node::Paragraph { children } if tight => render_all(children, o),
            _ => ast_to_html_with(child, o),
        })
        .collect()
}

/// The checkbox of a task item. Any symbol in the brackets counts as checked.
fn checkbox(symbol: &Option<String>) -> &'static str {
    if symbol.is_some() {
        "<input type=\"checkbox\" checked disabled>"
    } else {
        "<input type=\"checkbox\" disabled>"
    }
}

fn list_to_html(
    list_type: ListType,
    start: u32,
    tight: bool,
    items: &[Node],
    o: &HtmlOptions,
) -> String {
    let items_html: String = items
        .iter()
        .map(|item| {
            let content = render_item_content(item, tight, o);
            match item {
                Node::TaskItem { symbol, .. } => {
                    format!("<li>{}{content}</li>\n", checkbox(symbol))
                }
                _ => format!("<li>{content}</li>\n"),
            }
        })
        .collect();
    if list_type == ListType::Ordered {
        if start == 1 {
            format!("<ol>\n{items_html}</ol>\n")
        } else {
            format!("<ol start=\"{start}\">\n{items_html}</ol>\n")
        }
    } else {
        format!("<ul>\n{items_html}</ul>\n")
    }
}

/// The `align` attribute of a cell, as GFM writes it. A column without an alignment has none.
fn align_attribute(alignment: Option<&Alignment>) -> String {
    let name = match alignment {
        Some(Alignment::Left) => "left",
        Some(Alignment::Center) => "center",
        Some(Alignment::Right) => "right",
        Some(Alignment::None) | None => return String::new(),
    };
    format!(" align=\"{name}\"")
}

fn table_to_html(alignments: &[Alignment], rows: &[Node], o: &HtmlOptions) -> String {
    let mut thead = String::new();
    let mut tbody = String::new();
    for row in rows {
        let is_header = matches!(row, Node::TableRow { header: true, .. });
        let tag = if is_header { "th" } else { "td" };
        let cells_html: String = row
            .children()
            .iter()
            .enumerate()
            .map(|(column, cell)| {
                let align = align_attribute(alignments.get(column));
                format!("<{tag}{align}>{}</{tag}>", render_children(cell, o))
            })
            .collect();
        let row_html = format!("<tr>{cells_html}</tr>\n");
        if is_header {
            thead.push_str(&row_html);
        } else {
            tbody.push_str(&row_html);
        }
    }
    let mut result = "<table>\n".to_string();
    if !thead.is_empty() {
        result.push_str(&format!("<thead>\n{thead}</thead>\n"));
    }
    if !tbody.is_empty() {
        result.push_str(&format!("<tbody>\n{tbody}</tbody>\n"));
    }
    result.push_str("</table>\n");
    result
}

/// The text that a reader sees for a footnote. An inline footnote has a name that the parser
/// made (`__inline_1`), so its number is shown instead.
fn footnote_label(name: &str) -> String {
    escape_html(name.strip_prefix("__inline_").unwrap_or(name))
}

fn footnote_definition_to_html(name: &str, children: &[Node], o: &HtmlOptions) -> String {
    let shown = footnote_label(name);
    let name = escape_html(name);
    let label = format!("<a href=\"#fnref-{name}\" class=\"footnote-label\">[{shown}]:</a>");
    // The label goes inside the first paragraph so that the body continues on
    // the same line without any CSS. A definition that starts with another
    // block keeps the label in front of it.
    let body = match children.split_first() {
        Some((Node::Paragraph { children: first }, rest)) => {
            format!(
                "<p>{label} {}</p>\n{}",
                render_all(first, o),
                render_all(rest, o)
            )
        }
        _ => format!("{label}\n{}", render_all(children, o)),
    };
    format!("<div id=\"fn-{name}\" class=\"footnote\">\n{body}</div>\n")
}

fn alert_to_html(
    alert_type: AlertType,
    title: &Option<String>,
    children: &[Node],
    o: &HtmlOptions,
) -> String {
    let (alert_type, shown) = match alert_type {
        AlertType::Note => ("note", "Note"),
        AlertType::Tip => ("tip", "Tip"),
        AlertType::Important => ("important", "Important"),
        AlertType::Warning => ("warning", "Warning"),
        AlertType::Caution => ("caution", "Caution"),
    };
    let title = title.as_deref().unwrap_or(shown);
    format!(
        "<blockquote class=\"alert alert-{alert_type}\">\n<p class=\"alert-title\">{}</p>\n{}</blockquote>\n",
        escape_html(title),
        render_all(children, o)
    )
}

/// Renders a node of the AST and its descendants as an HTML string.
///
/// The node is normally the `Node::Document` of an item body, but any node can be given.
/// It gives the same HTML as [`ast_to_html_with`] with the default [`HtmlOptions`].
pub fn ast_to_html(node: &Node) -> String {
    ast_to_html_with(node, &HtmlOptions::default())
}

/// Renders a node of the AST and its descendants as an HTML string, with `o`.
pub fn ast_to_html_with(node: &Node, o: &HtmlOptions) -> String {
    match node {
        Node::Document { children } => render_all(children, o),

        Node::Paragraph { children } => format!("<p>{}</p>\n", render_all(children, o)),

        Node::Heading { level, children } => {
            format!("<h{level}>{}</h{level}>\n", render_all(children, o))
        }

        Node::CodeBlock { info, literal, .. } => {
            let class = if info.is_empty() || info == "text" {
                String::new()
            } else {
                format!(" class=\"language-{}\"", escape_html(info))
            };
            format!("<pre><code{class}>{}</code></pre>\n", escape_html(literal))
        }

        Node::BlockQuote { children } | Node::MultilineBlockQuote { children } => {
            format!("<blockquote>\n{}</blockquote>\n", render_all(children, o))
        }

        Node::List {
            list_type,
            start,
            tight,
            children,
            ..
        } => list_to_html(*list_type, *start, *tight, children, o),

        // Fallback — normally rendered inside the list handler
        Node::Item { children, .. } => format!("<li>{}</li>\n", render_all(children, o)),
        Node::TaskItem { symbol, children } => {
            format!("<li>{}{}</li>\n", checkbox(symbol), render_all(children, o))
        }

        Node::Table {
            alignments,
            children,
            ..
        } => table_to_html(alignments, children, o),

        // Fallback — normally rendered inside the table handler
        Node::TableRow { children, .. } | Node::TableCell { children } => render_all(children, o),

        Node::ThematicBreak => "<hr />\n".to_string(),

        Node::HtmlBlock { literal, .. } => literal.clone(),

        Node::FootnoteDefinition { name, children } => {
            footnote_definition_to_html(name, children, o)
        }

        Node::Alert {
            alert_type,
            title,
            children,
        } => alert_to_html(*alert_type, title, children, o),

        // The same HTML as comrak writes for `-# text`.
        Node::Subtext { children } => format!("<p><sub>{}</sub></p>\n", render_all(children, o)),

        Node::Text { value } => escape_html(value),

        Node::Softbreak => "\n".to_string(),
        Node::Linebreak => "<br />\n".to_string(),

        Node::Emph { children } => format!("<em>{}</em>", render_all(children, o)),
        Node::Strong { children } => format!("<strong>{}</strong>", render_all(children, o)),
        Node::Strikethrough { children } => format!("<del>{}</del>", render_all(children, o)),
        Node::Underline { children } => format!("<u>{}</u>", render_all(children, o)),
        Node::Highlight { children } => format!("<mark>{}</mark>", render_all(children, o)),
        Node::Superscript { children } => format!("<sup>{}</sup>", render_all(children, o)),
        Node::Subscript { children } => format!("<sub>{}</sub>", render_all(children, o)),
        Node::SpoileredText { children } => {
            format!("<span class=\"spoiler\">{}</span>", render_all(children, o))
        }

        Node::Code { literal } => format!("<code>{}</code>", escape_html(literal)),

        Node::Link {
            url,
            title,
            children,
        } => {
            if title.is_empty() {
                format!(
                    "<a href=\"{}\">{}</a>",
                    escape_html(url),
                    render_all(children, o)
                )
            } else {
                format!(
                    "<a href=\"{}\" title=\"{}\">{}</a>",
                    escape_html(url),
                    escape_html(title),
                    render_all(children, o)
                )
            }
        }

        // `props` are not written. How a renderer uses them differs from app to app.
        Node::Embed { url, title, .. } => {
            let title = if title.is_empty() {
                String::new()
            } else {
                format!(" title=\"{}\"", escape_html(title))
            };
            format!(
                "<img src=\"{}\" alt=\"{}\"{title} />",
                escape_html(url),
                escape_html(&plain_text(node))
            )
        }

        Node::Wikilink { url, children } => format!(
            "<a href=\"{}\" data-wikilink=\"true\">{}</a>",
            wikilink_href(o, url),
            render_all(children, o)
        ),

        Node::Hashtag { value } => format!(
            "<a href=\"{}\" class=\"hashtag\">#{}</a>",
            href(&o.hashtag_href, value),
            escape_html(value)
        ),

        // The label is shown instead of comrak's index: a body is parsed alone, so the
        // index would restart at 1 in every item.
        Node::FootnoteReference { name, ref_num, .. } => {
            let shown = footnote_label(name);
            let name = escape_html(name);
            // An `id` must be unique. The second reference to the same footnote carries its
            // number; the first does not, so that the label of the definition links to it.
            let id = match ref_num {
                1 => format!("fnref-{name}"),
                n => format!("fnref-{name}-{n}"),
            };
            format!(
                "<sup id=\"{id}\" class=\"footnote-ref\"><a href=\"#fn-{name}\">[{shown}]</a></sup>"
            )
        }

        Node::Shortcode { emoji, .. } => escape_html(emoji),

        Node::Math { literal } => format!("<span class=\"math\">{}</span>", escape_html(literal)),

        Node::HtmlInline { value } => value.clone(),

        Node::Unknown { children, .. } => render_all(children, o),
    }
}

// Run the code example in the README as a doctest, so that it keeps working
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;
