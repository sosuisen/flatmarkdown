//! Flat Markdown parser: an item body or a whole page to the AST of the `flatmarkdown-ast` crate.

mod ast;
mod blank_lines;
mod blocks;
mod body;
mod footnotes;
mod hashtags;
mod line_breaks;
mod links;
mod page;

pub use blank_lines::{body_from_file, body_to_file};
pub use blocks::{
    close_blocks, has_unclosed_block, split_body, split_into_blocks, top_level_blocks,
};
pub use body::{BodyOptions, LinkResolution, parse_body, parse_body_with};
pub use page::{parse_page, parse_page_with};

/// Helpers that the tests of more than one module use.
#[cfg(test)]
mod test_support {
    use crate::parse_page;
    use serde_json::Value;

    pub(crate) fn page(input: &str) -> Value {
        serde_json::from_str(&parse_page(input).to_json()).unwrap()
    }
}

// Run the code examples in the README as doctests, so that they keep working
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;
