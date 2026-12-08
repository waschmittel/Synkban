//! Accessors for ProseMirror JSON nodes.

use serde_json::Value;

pub(super) fn node_type(node: &Value) -> Option<&str> {
    node.get("type").and_then(Value::as_str)
}

pub(super) fn content(node: &Value) -> &[Value] {
    node.get("content")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

pub(super) fn attr<'a>(node: &'a Value, name: &str) -> Option<&'a Value> {
    node.get("attrs")?.get(name)
}

pub(super) fn attr_str<'a>(node: &'a Value, name: &str) -> Option<&'a str> {
    attr(node, name).and_then(Value::as_str)
}

pub(super) fn attr_u64(node: &Value, name: &str) -> Option<u64> {
    attr(node, name).and_then(Value::as_u64)
}

pub(super) fn attr_bool(node: &Value, name: &str) -> Option<bool> {
    attr(node, name).and_then(Value::as_bool)
}

/// The text of a node's text children, concatenated (code blocks).
pub(super) fn text_of(node_content: &[Value]) -> String {
    node_content
        .iter()
        .filter_map(|c| c.get("text").and_then(Value::as_str))
        .collect()
}
