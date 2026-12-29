//! Every public function reads each CRLF and each CR alone as LF (#81): it gives back for a text
//! what it gives back for the same text with LF only. Checked with bolero on many texts.
//!
//! The functions are listed in one place, [`results`], and a test checks that the list names
//! every public function of the crate, so that a new one is not left out.

mod common;

use bolero::{TypeGenerator, check};
use common::{Body, FrontMatter, lf_place, with_lf};
use flatmarkdown::{
    BodyOptions, body_from_file, body_to_file, close_blocks, has_unclosed_block, parse_body,
    parse_body_with, parse_page, parse_page_with, split_body, split_into_blocks, top_level_blocks,
};

/// What each public function gives back for `text`, by its name. `split_body` splits at `at`.
///
/// When a public function is added to the crate, add it here.
/// `the_list_names_every_public_function` fails until it is.
fn results(text: &str, at: usize) -> Vec<(&'static str, String)> {
    let options = BodyOptions::relative_page_links();
    vec![
        ("parse_page", parse_page(text).to_json()),
        ("parse_page_with", parse_page_with(text, &options).to_json()),
        ("parse_body", parse_body(text).to_json()),
        ("parse_body_with", parse_body_with(text, &options).to_json()),
        ("has_unclosed_block", has_unclosed_block(text).to_string()),
        ("close_blocks", close_blocks(text)),
        ("split_body", format!("{:?}", split_body(text, at))),
        (
            "split_into_blocks",
            format!("{:?}", split_into_blocks(text)),
        ),
        ("top_level_blocks", top_level_blocks(text).to_string()),
        ("body_to_file", body_to_file(text)),
        ("body_from_file", body_from_file(text)),
    ]
}

/// Line breaks, and runs of them that are easy to read wrong: a CR before a CRLF, a LF before a
/// CR, two CRs, and a CR inside a line.
const BREAKS: &[&str] = &[
    "\n", "\r\n", "\r", "\r\r\n", "\n\r", "\r\r", "\r\n\r", "a\rb", "\n\n", "\r\n\r\n",
];

/// Lines that change how the lines around them are read.
const LINES: &[&str] = &[
    "<!-- @ -->",
    "<!-- @@ k=\"1\" -->",
    "---",
    "```",
    "\\",
    "[^1]: n",
    "    x",
    "<pre>",
];

/// A part of a text: a body or front matter of the shared generators, a line break, or a line.
#[derive(Debug, TypeGenerator)]
enum Part {
    Body(Body),
    FrontMatter(FrontMatter),
    Break(#[generator(0..BREAKS.len())] usize),
    Line(#[generator(0..LINES.len())] usize),
    Any(#[generator(bolero::produce::<String>().with().len(0usize..8))] String),
}

impl Part {
    fn text(&self) -> String {
        match self {
            Part::Body(body) => body.text(),
            // As it was made: the forms where a CR and a LF make one CRLF are kept
            Part::FrontMatter(front_matter) => front_matter.raw_text(),
            Part::Break(i) => BREAKS[*i].to_string(),
            Part::Line(i) => LINES[*i].to_string(),
            Part::Any(text) => text.clone(),
        }
    }
}

/// A text of parts, and a place to split it at, counted in its characters.
#[derive(Debug, TypeGenerator)]
struct Text {
    #[generator(bolero::produce::<Vec<Part>>().with().len(0usize..6))]
    parts: Vec<Part>,
    at: u16,
}

// どの公開の関数も、改行の混ざった文字列と、その改行をLFにした文字列とで、同じ結果を返す。split_bodyは、位置をLFの文字列の同じ所に写して比べる（#81）。
#[test]
fn every_function_gives_the_same_for_a_text_and_the_text_with_line_feeds() {
    check!().with_type::<Text>().for_each(|text| {
        let written: String = text.parts.iter().map(Part::text).collect();
        let at = usize::from(text.at) % (written.chars().count() + 2);
        let lf = with_lf(&written);
        let as_written = results(&written, at);
        let as_lf = results(&lf, lf_place(&written, at));
        for ((name, a), (_, b)) in as_written.iter().zip(&as_lf) {
            assert_eq!(a, b, "{name} of {written:?} at {at}");
        }
    });
}

// 改行を確かめる関数の一覧は、クレートの公開の関数をすべて含む。
#[test]
fn the_list_names_every_public_function() {
    let mut public = public_functions(include_str!("../src/lib.rs"));
    let mut listed: Vec<&str> = results("", 0).into_iter().map(|(name, _)| name).collect();
    public.sort_unstable();
    listed.sort_unstable();
    assert_eq!(listed, public);
}

/// The names in the `pub use` lines of `lib` that start with a lower case letter: the public
/// functions. The types start with an upper case letter.
fn public_functions(lib: &str) -> Vec<&str> {
    lib.split("pub use ")
        .skip(1)
        .flat_map(|rest| {
            let item = &rest[..rest.find(';').unwrap()];
            let names = item.rsplit("::").next().unwrap();
            names
                .trim_matches(|c: char| c == '{' || c == '}' || c.is_whitespace())
                .split(',')
        })
        .map(str::trim)
        .filter(|name| name.starts_with(|c: char| c.is_ascii_lowercase()))
        .collect()
}
