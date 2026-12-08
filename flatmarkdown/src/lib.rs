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

    /// Every string of `alphabet` with at most `max_len` characters, the empty one included.
    /// For the scanners that read `chars[i + 1]` by hand: a short line of the few characters
    /// they look at reaches each of their branches, so all of those lines can be tried.
    pub(crate) fn all_strings(alphabet: &[char], max_len: usize) -> impl Iterator<Item = String> {
        (0..=max_len).flat_map(move |len| {
            let count = alphabet.len().pow(len as u32);
            (0..count).map(move |mut number| {
                (0..len)
                    .map(|_| {
                        let c = alphabet[number % alphabet.len()];
                        number /= alphabet.len();
                        c
                    })
                    .collect()
            })
        })
    }

    /// A string of `alphabet` that bolero made from `indices`: for lines longer than
    /// [`all_strings`] can try.
    pub(crate) fn string_of(alphabet: &[char], indices: &[u8]) -> String {
        indices
            .iter()
            .map(|&i| alphabet[usize::from(i) % alphabet.len()])
            .collect()
    }
}

// Run the code examples in the README as doctests, so that they keep working
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;
