//! Typed read model of a card description (ADR-0036).
//!
//! Renderers (`pdf/`, `mirror/`) read descriptions only through this model.
//! Parsing is lenient (`parse.rs`): stored descriptions may be malformed or
//! from older versions, so nothing here fails — unknown nodes keep their
//! children, wrongly typed attributes fall back to their defaults, unknown or
//! unsafe marks are dropped. Strict validation at write time is `schema.rs`.

mod parse;
#[cfg(test)]
mod tests;

use serde_json::Value;

/// A stored description, as renderers see it.
pub enum Description {
    /// Empty or blank.
    Empty,
    /// Not JSON (pre-editor descriptions): the original text.
    Plain(String),
    Rich(Doc),
}

impl Description {
    pub fn parse(s: &str) -> Self {
        match serde_json::from_str::<Value>(s) {
            Ok(v) => Description::Rich(Doc::from_value(&v)),
            Err(_) if s.trim().is_empty() => Description::Empty,
            Err(_) => Description::Plain(s.to_string()),
        }
    }
}

/// A ProseMirror `doc`.
pub struct Doc {
    /// Top-level blocks, without the trailing `footnote_list`.
    pub blocks: Vec<Block>,
    /// Referenced footnotes, numbered `1..` by first reference: footnote `n`
    /// is `footnotes[n - 1]`. Unreferenced definitions are left out.
    pub footnotes: Vec<Footnote>,
}

impl Doc {
    pub fn from_value(v: &Value) -> Self {
        parse::doc(v)
    }

    /// Number of the footnote `id` (none for references without a definition).
    pub fn footnote_number(&self, id: &str) -> Option<usize> {
        self.footnotes
            .iter()
            .position(|f| f.id == id)
            .map(|i| i + 1)
    }
}

pub struct Footnote {
    pub id: String,
    pub paragraphs: Vec<Vec<Inline>>,
}

pub enum Block {
    Paragraph(Vec<Inline>),
    /// `level` as stored (default 1); renderers clamp it as they need.
    Heading {
        level: u64,
        content: Vec<Inline>,
    },
    CodeBlock(String),
    Lua(LuaBlock),
    /// List items, each a list of blocks.
    BulletList(Vec<Vec<Block>>),
    OrderedList {
        start: u64,
        items: Vec<Vec<Block>>,
    },
    Blockquote(Vec<Block>),
    Alert {
        kind: AlertKind,
        content: Vec<Block>,
    },
    Table(Table),
    /// A `footnote_list` other than the trailing one: shown nowhere.
    FootnoteList,
    /// Unknown or misplaced node: shown as its children (none if it has none).
    Unknown(Vec<Block>),
    /// Childless unknown node with a `text` key (e.g. bare text at block
    /// level): a line of its inline content, `None` when that isn't valid.
    Loose(Option<Inline>),
}

pub enum Inline {
    Text {
        text: String,
        marks: Marks,
    },
    HardBreak,
    /// Footnote id; references without a definition are not shown.
    FootnoteRef(Option<String>),
    /// An attachment shown inline (ADR-0020).
    Image {
        att: Option<String>,
        alt: Option<String>,
    },
}

/// A text node's marks. With repeated `highlight`/`link` marks the last one
/// counts, even when it is invalid.
#[derive(Clone, Default, PartialEq, Debug)]
pub struct Marks {
    pub bold: bool,
    pub italic: bool,
    pub code: bool,
    pub highlight: Option<HighlightColor>,
    /// Only safe links (`is_safe_href`).
    pub link: Option<Link>,
}

#[derive(Clone, PartialEq, Debug)]
pub struct Link {
    pub href: String,
    pub title: Option<String>,
}

/// Link targets a reader may open without surprises; everything else
/// (`javascript:`, `data:`, relative paths…) is shown as plain text.
pub const SAFE_LINK_PREFIXES: [&str; 3] = ["http://", "https://", "mailto:"];

pub fn is_safe_href(u: &str) -> bool {
    SAFE_LINK_PREFIXES
        .iter()
        .any(|p| u.len() > p.len() && u[..p.len()].eq_ignore_ascii_case(p))
}

/// The `highlight` mark colours (ADR-0031), in `schema.json` order.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum HighlightColor {
    Yellow,
    Orange,
    Red,
    Pink,
    Purple,
    Blue,
    Green,
    Gray,
}

impl HighlightColor {
    pub const ALL: [Self; 8] = [
        Self::Yellow,
        Self::Orange,
        Self::Red,
        Self::Pink,
        Self::Purple,
        Self::Blue,
        Self::Green,
        Self::Gray,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Self::Yellow => "yellow",
            Self::Orange => "orange",
            Self::Red => "red",
            Self::Pink => "pink",
            Self::Purple => "purple",
            Self::Blue => "blue",
            Self::Green => "green",
            Self::Gray => "gray",
        }
    }

    pub fn from_name(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|c| c.name() == s)
    }
}

/// `alert` kinds (ADR-0031), in `schema.json` order.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum AlertKind {
    Note,
    Tip,
    Important,
    Warning,
    Caution,
}

impl AlertKind {
    pub const ALL: [Self; 5] = [
        Self::Note,
        Self::Tip,
        Self::Important,
        Self::Warning,
        Self::Caution,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Self::Note => "note",
            Self::Tip => "tip",
            Self::Important => "important",
            Self::Warning => "warning",
            Self::Caution => "caution",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Note => "Note",
            Self::Tip => "Tip",
            Self::Important => "Important",
            Self::Warning => "Warning",
            Self::Caution => "Caution",
        }
    }

    /// Missing or unknown kinds are notes.
    pub fn parse(s: Option<&str>) -> Self {
        Self::ALL
            .into_iter()
            .find(|k| Some(k.name()) == s)
            .unwrap_or(Self::Note)
    }
}

pub struct Table {
    /// A matrix: first row and column are headers, the corner stays empty.
    pub matrix: bool,
    pub rows: Vec<Vec<Cell>>,
}

pub struct Cell {
    /// A `table_header` node (renderers also make cells headers by position).
    pub header: bool,
    pub colspan: u64,
    pub rowspan: u64,
    pub align: Option<CellAlign>,
    pub blocks: Vec<Block>,
    /// Each child's inline content, whatever its type: the cell as flat text
    /// (the PDF, which has no block layout inside cells).
    pub paragraphs: Vec<Vec<Inline>>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum CellAlign {
    Left,
    Center,
    Right,
}

impl CellAlign {
    pub const ALL: [Self; 3] = [Self::Left, Self::Center, Self::Right];

    pub fn name(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Center => "center",
            Self::Right => "right",
        }
    }

    fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|a| a.name() == s)
    }
}

/// A runnable Lua block (ADR-0028) with its last saved result.
pub struct LuaBlock {
    pub code: String,
    pub output: Option<String>,
    pub error: Option<String>,
    /// Calculator-mode values: sorted by line, one per line, each within the
    /// code, single-line.
    pub values: Vec<LuaValue>,
    /// The result came from different code (the hash stamped when it ran
    /// doesn't match).
    pub stale: bool,
}

/// The value of code line `line` (1-based) after the last run.
#[derive(Clone, PartialEq, Debug)]
pub struct LuaValue {
    pub line: usize,
    pub value: String,
}

impl LuaBlock {
    pub fn has_result(&self) -> bool {
        self.output.is_some() || self.error.is_some() || !self.values.is_empty()
    }

    /// The code's lines, each with its value.
    pub fn lines(&self) -> impl Iterator<Item = (&str, Option<&str>)> {
        let mut values = self.values.iter().peekable();
        self.code.split('\n').enumerate().map(move |(i, line)| {
            let value = values.next_if(|v| v.line == i + 1);
            (line, value.map(|v| v.value.as_str()))
        })
    }

    /// The output as shown, `→ `-prefixed; an empty output only says so when
    /// nothing else (error, values) shows a result.
    pub fn shown_output(&self) -> Option<String> {
        let silent = self.error.is_none() && self.values.is_empty();
        let out = self.output.as_deref().filter(|s| !s.is_empty() || silent)?;
        Some(if out.is_empty() {
            "\u{2192} (no output)".to_string()
        } else {
            prefix_lines("\u{2192} ", out)
        })
    }

    /// The error as shown, `! `-prefixed.
    pub fn shown_error(&self) -> Option<String> {
        self.error.as_deref().map(|e| prefix_lines("! ", e))
    }
}

fn prefix_lines(prefix: &str, text: &str) -> String {
    text.split('\n')
        .map(|l| format!("{prefix}{l}"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// 32-bit FNV-1a over UTF-16 code units, as the editor stamps `ran_hash`.
pub fn fnv1a_32_hex(s: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for c in s.encode_utf16() {
        h ^= u32::from(c);
        h = h.wrapping_mul(0x0100_0193);
    }
    format!("{h:08x}")
}
