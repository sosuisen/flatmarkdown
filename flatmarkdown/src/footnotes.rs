//! Keeps footnote references and definitions that have no partner in the same item.

use crate::hashtags::FOOTNOTE_PLACEHOLDER;
use crate::page::source_lines;
use flatmarkdown_ast::Node;
use std::collections::{BTreeSet, HashSet};

/// Footnote labels found by a raw scan of a body: `[^label]` occurrences and
/// `[^label]:` definition lines. The scan does not know about code spans or
/// code blocks, so a label may be a false positive. That is harmless, because the
/// completion only adds placeholders that comrak drops again when they stay unpaired.
struct FootnoteLabels {
    refs: Vec<String>,
    defs: Vec<String>,
}

/// Reads a footnote label after `[^` at `start`. Returns the label and the index
/// just past the closing `]`. Labels may not be empty or contain whitespace or `[`.
fn read_footnote_label(s: &str, start: usize) -> Option<(&str, usize)> {
    let rest = &s[start..];
    let end = rest.find(']')?;
    let label = &rest[..end];
    if label.is_empty() || label.chars().any(|c| c.is_whitespace() || c == '[') {
        return None;
    }
    Some((label, start + end + 1))
}

fn scan_footnote_labels(input: &str) -> FootnoteLabels {
    let mut labels = FootnoteLabels {
        refs: Vec::new(),
        defs: Vec::new(),
    };
    for line in source_lines(input) {
        // A definition may be indented by up to three spaces, like any block start.
        let trimmed = line.trim_start_matches(' ');
        let indent = line.len() - trimmed.len();
        let def_label = if indent <= 3 && trimmed.starts_with("[^") {
            read_footnote_label(trimmed, 2)
                .filter(|(_, end)| trimmed[*end..].starts_with(':'))
                .map(|(label, _)| label.to_string())
        } else {
            None
        };

        let mut pos = 0;
        while let Some(found) = line[pos..].find("[^") {
            let label_start = pos + found + 2;
            match read_footnote_label(line, label_start) {
                Some((label, end)) => {
                    let is_definition =
                        def_label.as_deref() == Some(label) && label_start == indent + 2;
                    if !is_definition {
                        labels.refs.push(label.to_string());
                    }
                    pos = end;
                }
                None => pos = label_start,
            }
        }
        if let Some(label) = def_label {
            labels.defs.push(label);
        }
    }
    labels
}

/// The `name` of every footnote definition and of every footnote reference in the AST.
pub(crate) struct FootnoteNames {
    pub(crate) definitions: HashSet<String>,
    pub(crate) references: HashSet<String>,
}

/// Collects the names of the footnote definitions and references of `root` and its descendants.
pub(crate) fn footnote_names(root: &Node) -> FootnoteNames {
    let mut names = FootnoteNames {
        definitions: HashSet::new(),
        references: HashSet::new(),
    };
    root.walk(&mut |node| match node {
        Node::FootnoteDefinition { name, .. } => {
            names.definitions.insert(name.clone());
        }
        Node::FootnoteReference { name, .. } => {
            names.references.insert(name.clone());
        }
        _ => {}
    });
    names
}

/// Builds the text that completes the unpaired footnotes of `input`, or returns
/// `None` when every footnote is already paired.
///
/// comrak keeps a footnote only when its reference and its definition are in the
/// same document. An item body is parsed alone, so a body that holds only one of
/// the two loses it. The missing side is added as a placeholder in front of the
/// body: placeholder definitions first, then one paragraph holding the placeholder
/// references. The paragraph also separates the definitions from the body, so an
/// indented first line of the body cannot be read as a definition continuation.
/// Placing the placeholders after the body is not an option, because a body that
/// ends in an unclosed code fence would swallow them.
pub(crate) fn complete_footnotes(input: &str, ast: &Node) -> Option<(String, HashSet<String>)> {
    let labels = scan_footnote_labels(input);
    let real = footnote_names(ast);

    let mut missing_defs: Vec<String> = Vec::new();
    for label in labels.refs {
        if !real.definitions.contains(&label) && !missing_defs.contains(&label) {
            missing_defs.push(label);
        }
    }
    let mut missing_refs: Vec<String> = Vec::new();
    for label in labels.defs {
        if !real.references.contains(&label) && !missing_refs.contains(&label) {
            missing_refs.push(label);
        }
    }
    if missing_defs.is_empty() && missing_refs.is_empty() {
        return None;
    }

    let mut completed = String::new();
    for label in &missing_defs {
        completed.push_str(&format!("[^{label}]: {FOOTNOTE_PLACEHOLDER}\n\n"));
    }
    completed.push_str(FOOTNOTE_PLACEHOLDER);
    for label in &missing_refs {
        completed.push_str(&format!("[^{label}]"));
    }
    completed.push_str("\n\n");
    completed.push_str(input);
    Some((completed, missing_defs.into_iter().collect()))
}

/// Removes the nodes that the placeholders of `complete_footnotes` produced.
pub(crate) fn strip_footnote_placeholders(ast: &mut Node, placeholder_defs: &HashSet<String>) {
    let Some(children) = ast.children_mut() else {
        return;
    };
    children.retain(|child| match child {
        Node::FootnoteDefinition { name, .. } => !placeholder_defs.contains(name),
        Node::Paragraph { children } => !matches!(
            children.first(),
            Some(Node::Text { value }) if value.starts_with(FOOTNOTE_PLACEHOLDER)
        ),
        _ => true,
    });
}

/// Numbers the footnotes again from 1, in the order that they had.
///
/// A placeholder reference takes a number while comrak parses. When it is removed, the
/// numbers of the other footnotes have a gap. `ix` is the index of a footnote in its body, so
/// the gap is closed.
pub(crate) fn renumber_footnotes(ast: &mut Node) {
    let mut used = BTreeSet::new();
    ast.walk(&mut |node| {
        if let Node::FootnoteReference { ix, .. } = node {
            used.insert(*ix);
        }
    });
    let numbers: Vec<u32> = used.into_iter().collect();
    set_footnote_numbers(ast, &numbers);
}

/// Gives every footnote reference the place of its old number in `numbers`, counted from 1.
fn set_footnote_numbers(node: &mut Node, numbers: &[u32]) {
    if let Node::FootnoteReference { ix, .. } = node
        && let Ok(place) = numbers.binary_search(ix)
    {
        *ix = place as u32 + 1;
    }
    if let Some(children) = node.children_mut() {
        for child in children.iter_mut() {
            set_footnote_numbers(child, numbers);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::body::parse_body;
    use crate::test_support::page;
    use serde_json::Value;

    // ---- Footnotes split across items ----

    fn footnote_nodes(v: &Value, node_type: &str) -> Vec<String> {
        let node: Node = serde_json::from_value(v.clone()).unwrap();
        let found = footnote_names(&node);
        let out = match node_type {
            "footnote_definition" => found.definitions,
            "footnote_reference" => found.references,
            other => panic!("not a footnote node type: {other}"),
        };
        let mut names: Vec<String> = out.into_iter().collect();
        names.sort();
        names
    }

    fn contains_placeholder(v: &Value) -> bool {
        v.to_string().contains(FOOTNOTE_PLACEHOLDER)
    }

    // 定義のない脚注の参照は、footnote_referenceとして残る。
    #[test]
    fn ast_footnote_reference_without_definition_is_kept() {
        let v: Value = serde_json::from_str(&parse_body("Text[^note].").to_json()).unwrap();
        assert_eq!(footnote_nodes(&v, "footnote_reference"), vec!["note"]);
        assert!(footnote_nodes(&v, "footnote_definition").is_empty());
        assert_eq!(v["children"].as_array().unwrap().len(), 1);
        assert!(!contains_placeholder(&v));
    }

    // 参照のない脚注の定義は、footnote_definitionとして残る。
    #[test]
    fn ast_footnote_definition_without_reference_is_kept() {
        let v: Value = serde_json::from_str(&parse_body("[^note]: The note.").to_json()).unwrap();
        assert_eq!(footnote_nodes(&v, "footnote_definition"), vec!["note"]);
        assert!(footnote_nodes(&v, "footnote_reference").is_empty());
        let blocks = v["children"].as_array().unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(
            blocks[0]["children"][0]["children"][0]["value"],
            "The note."
        );
        assert!(!contains_placeholder(&v));
    }

    // 参照と定義が同じ本文にあるときは、どちらもそのまま残る。
    #[test]
    fn ast_footnote_paired_in_one_body_is_unchanged() {
        let v: Value =
            serde_json::from_str(&parse_body("Text[^1].\n\n[^1]: Footnote.").to_json()).unwrap();
        assert_eq!(v["children"].as_array().unwrap().len(), 2);
        assert_eq!(footnote_nodes(&v, "footnote_reference"), vec!["1"]);
        assert_eq!(footnote_nodes(&v, "footnote_definition"), vec!["1"]);
        assert!(!contains_placeholder(&v));
    }

    // 脚注の定義の中で、別の脚注を参照できる。
    #[test]
    fn ast_footnote_definition_may_reference_another_footnote() {
        let v: Value = serde_json::from_str(&parse_body("[^a]: See [^b].").to_json()).unwrap();
        assert_eq!(footnote_nodes(&v, "footnote_definition"), vec!["a"]);
        assert_eq!(footnote_nodes(&v, "footnote_reference"), vec!["b"]);
        assert!(!contains_placeholder(&v));
    }

    // コードの中の脚注の記法は、脚注にならない。
    #[test]
    fn ast_footnote_syntax_in_code_stays_text() {
        let v: Value =
            serde_json::from_str(&parse_body("`[^1]`\n\n```\n[^2]: x\n```").to_json()).unwrap();
        assert!(footnote_nodes(&v, "footnote_reference").is_empty());
        assert!(footnote_nodes(&v, "footnote_definition").is_empty());
        assert_eq!(v["children"].as_array().unwrap().len(), 2);
        assert!(!contains_placeholder(&v));
    }

    // 閉じていないコードフェンスの前に脚注の参照があっても、コードの中身は変わらない。
    #[test]
    fn ast_footnote_reference_before_unclosed_fence() {
        let v: Value =
            serde_json::from_str(&parse_body("Text[^1].\n\n```\ncode").to_json()).unwrap();
        assert_eq!(footnote_nodes(&v, "footnote_reference"), vec!["1"]);
        assert_eq!(v["children"][1]["type"], "code_block");
        assert_eq!(v["children"][1]["literal"], "code");
        assert!(!contains_placeholder(&v));
    }

    // インデントのコードブロックと脚注の定義が同じ本文にあっても、コードの中身は変わらない。
    #[test]
    fn ast_footnote_definition_before_indented_code() {
        let v: Value =
            serde_json::from_str(&parse_body("    code\n\n[^1]: note").to_json()).unwrap();
        assert_eq!(v["children"][0]["type"], "code_block");
        assert_eq!(v["children"][0]["literal"], "code\n");
        assert_eq!(footnote_nodes(&v, "footnote_definition"), vec!["1"]);
        assert!(!contains_placeholder(&v));
    }

    // 別のブロックのあとにある脚注の定義は、そのブロックの項目に1回だけ入る。参照のある項目には入らない。
    #[test]
    fn page_footnote_definition_after_another_block_is_not_duplicated() {
        let v = page("Text[^1].\n\nMiddle.\n\n[^1]: Footnote.\n\nLast.\n");
        let items = v["items"].as_array().unwrap();
        assert_eq!(items.len(), 3);
        assert_eq!(items[0]["body"], "Text[^1].");
        assert_eq!(items[1]["body"], "Middle.\n\n[^1]: Footnote.");
        assert_eq!(items[2]["body"], "Last.");
        assert_eq!(
            footnote_nodes(&items[0]["ast"], "footnote_reference"),
            vec!["1"]
        );
        assert_eq!(
            footnote_nodes(&items[1]["ast"], "footnote_definition"),
            vec!["1"]
        );
    }
}
