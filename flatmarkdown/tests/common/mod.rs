//! Generators of Flat Markdown text, shared by the property tests (#58, #59).
//!
//! Most random strings have none of the lines that open or close a block, no metadata line,
//! no front matter, and no line break but LF. These generators make such text, so that the
//! properties reach the code that reads it.

// Each test file uses only some of the generators.
#![allow(dead_code)]

use bolero::TypeGenerator;

/// The line breaks that the parser of Markdown ends a line at.
#[derive(Debug, Clone, Copy, TypeGenerator)]
pub enum LineBreak {
    Lf,
    CrLf,
    Cr,
}

impl LineBreak {
    pub fn text(self) -> &'static str {
        match self {
            LineBreak::Lf => "\n",
            LineBreak::CrLf => "\r\n",
            LineBreak::Cr => "\r",
        }
    }
}

/// Lines inside front matter, between its two `---` lines.
const FRONT_MATTER_LINES: &[&str] = &["title: x", "a", "", "tags: [a, b]"];

/// A line break that a `---` line of front matter, and the line before the closing one, may end
/// with. Front matter ends at a line of `---` after a LF only.
#[derive(Debug, Clone, Copy, TypeGenerator)]
enum FrontMatterBreak {
    Lf,
    CrLf,
}

impl FrontMatterBreak {
    fn text(self) -> &'static str {
        match self {
            FrontMatterBreak::Lf => "\n",
            FrontMatterBreak::CrLf => "\r\n",
        }
    }
}

/// Front matter: `---`, one to three lines, and `---`, with the line break after the closing
/// `---`.
#[derive(Debug, TypeGenerator)]
pub struct FrontMatter {
    opening: FrontMatterBreak,
    /// The lines inside, each with its line break. The break of the last one is
    /// `before_closing`.
    #[generator(bolero::produce::<Vec<(usize, LineBreak)>>().with().len(1usize..4))]
    lines: Vec<(usize, LineBreak)>,
    before_closing: FrontMatterBreak,
    closing: FrontMatterBreak,
}

impl FrontMatter {
    pub fn text(&self) -> String {
        let mut text = format!("---{}", self.opening.text());
        for (i, (line, line_break)) in self.lines.iter().enumerate() {
            text.push_str(FRONT_MATTER_LINES[line % FRONT_MATTER_LINES.len()]);
            if i + 1 == self.lines.len() {
                text.push_str(self.before_closing.text());
            } else {
                text.push_str(line_break.text());
            }
        }
        text + "---" + self.closing.text()
    }
}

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
    "> [!WARNING]",
    "|a|",
    "|-|",
    "$$",
    "---",
    "***",
    "    code",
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
/// block in an alert. Each line ends with its own line break, so they may be mixed.
#[derive(Debug, TypeGenerator)]
pub struct Body {
    #[generator(bolero::produce::<Vec<(BlockLine, LineBreak)>>().with().len(0usize..10))]
    lines: Vec<(BlockLine, LineBreak)>,
    line_break_at_end: bool,
}

impl Body {
    pub fn text(&self) -> String {
        let mut text = String::new();
        for (i, (line, line_break)) in self.lines.iter().enumerate() {
            text.push_str(&line.text());
            if i + 1 < self.lines.len() || self.line_break_at_end {
                text.push_str(line_break.text());
            }
        }
        text
    }
}

/// A line that may open or close a block, indented with up to three spaces, and maybe in a
/// list item or a quote. It has no line break.
#[derive(Debug, TypeGenerator)]
pub struct BlockLine {
    #[generator(0usize..=3)]
    indent: usize,
    container: Container,
    kind: Kind,
}

impl BlockLine {
    pub fn text(&self) -> String {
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
