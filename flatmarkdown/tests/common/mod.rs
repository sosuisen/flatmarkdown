//! Generators of Flat Markdown text for the property tests (#58, #59).
//!
//! Most random strings have none of the lines that open or close a block, have no metadata
//! line, and so on. These generators make text of such lines, so that the properties reach
//! the code that reads them.

use bolero::TypeGenerator;

/// Lines of text that open no block that closes with a line, but that may change how the
/// lines around them are read.
const TEXTS: &[&str] = &[
    "abc",
    "日本語",
    "a[^1]",
    "[^1]: n",
    "[x]: /u",
    "- a",
    "1. a",
    "# h",
    "> a",
    "|a|",
    "|-|",
    "$$",
    "---",
    "\\",
    "<!-- @ -->",
    "<div>",
];

/// Lines that open or close an HTML block that ends with a text, and not with a blank line.
const HTML: &[&str] = &[
    "<!--",
    "-->",
    "<pre>",
    "<pre class=\"x\">",
    "</pre>",
    "<PRE>",
    "</PRE>",
    "<script>",
    "</script>",
    "<style>",
    "</style>",
    "<textarea>",
    "</textarea>",
    "<?",
    "?>",
    "<![CDATA[",
    "]]>",
    "<!DOCTYPE html",
    ">",
];

/// The types of an alert.
const ALERTS: &[&str] = &["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"];

/// An item body made of lines that open and close blocks, in any order. A line that opens a
/// block after another one nests it, such as an alert in a quote of four marks, or a code
/// block in an alert.
#[derive(Debug, TypeGenerator)]
pub struct Body {
    #[generator(bolero::produce::<Vec<Line>>().with().len(0usize..10))]
    lines: Vec<Line>,
    crlf: bool,
    line_break_at_end: bool,
}

impl Body {
    pub fn text(&self) -> String {
        let line_break = if self.crlf { "\r\n" } else { "\n" };
        let lines: Vec<String> = self.lines.iter().map(Line::text).collect();
        let mut text = lines.join(line_break);
        if self.line_break_at_end {
            text.push_str(line_break);
        }
        text
    }
}

/// A line, indented with up to three spaces, and maybe in a list item or a quote.
#[derive(Debug, TypeGenerator)]
struct Line {
    #[generator(0usize..=3)]
    indent: usize,
    container: Container,
    kind: Kind,
}

impl Line {
    fn text(&self) -> String {
        let container = match self.container {
            Container::None => "",
            Container::ListItem => "- ",
            Container::Quote => "> ",
        };
        format!("{}{container}{}", " ".repeat(self.indent), self.kind.text())
    }
}

#[derive(Debug, TypeGenerator)]
enum Container {
    None,
    ListItem,
    Quote,
}

#[derive(Debug, TypeGenerator)]
enum Kind {
    Blank,
    Text(#[generator(0..TEXTS.len())] usize),
    /// A line of backticks or tildes, which opens or closes a code block
    Fence {
        tilde: bool,
        #[generator(3usize..=5)]
        length: usize,
        info: bool,
    },
    /// A line of `>` only, which opens or closes a multi-line quote or alert
    Marks(#[generator(3usize..=5)] usize),
    /// The opening line of a multi-line alert
    Alert {
        #[generator(3usize..=5)]
        marks: usize,
        #[generator(0..ALERTS.len())]
        alert: usize,
        lower_case: bool,
        title: bool,
    },
    Html(#[generator(0..HTML.len())] usize),
    /// Any short text, for what the lists above leave out
    Any(#[generator(bolero::produce::<String>().with().len(0usize..8))] String),
}

impl Kind {
    fn text(&self) -> String {
        match self {
            Kind::Blank => String::new(),
            Kind::Text(i) => TEXTS[*i].to_string(),
            Kind::Fence {
                tilde,
                length,
                info,
            } => {
                let fence = if *tilde { "~" } else { "`" }.repeat(*length);
                if *info { fence + "rust" } else { fence }
            }
            Kind::Marks(marks) => ">".repeat(*marks),
            Kind::Alert {
                marks,
                alert,
                lower_case,
                title,
            } => {
                let alert = if *lower_case {
                    ALERTS[*alert].to_lowercase()
                } else {
                    ALERTS[*alert].to_string()
                };
                let title = if *title { " Title" } else { "" };
                format!("{} [!{alert}]{title}", ">".repeat(*marks))
            }
            Kind::Html(i) => HTML[*i].to_string(),
            Kind::Any(text) => text.clone(),
        }
    }
}
