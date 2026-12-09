//! File-based storage. Each entity lives in its own submodule; this module
//! is just a flat re-export so handlers can keep calling `store::create_card`
//! etc. without caring about the internal layout.

pub mod attachments;
pub mod boards;
pub mod card_index;
pub mod cards;
pub mod gc;
pub(crate) mod health;
pub(crate) mod image_refs;
pub mod io;
pub mod labels;
pub mod lists;
pub mod mirror_snapshot;
pub(crate) mod names;
pub mod paths;
pub(crate) mod walk;

pub use attachments::{
    copy_attachment, copy_attachment_blob, create_attachment, delete_attachment,
    get_attachment_data, get_thumbnail_data,
};
pub use boards::{
    create_board, delete_board, get_board, list_archived_boards, list_boards,
    list_boards_with_stats, reorder_boards, update_board,
};
pub use cards::{
    create_card, create_card_with, delete_card, export_card, get_archived_cards, get_card_history,
    update_card,
};
pub use gc::cleanup;
pub use health::collect_warnings;
pub use io::{audit_op, drain_file_ops, get_latest_mtime, get_per_board_mtimes};
pub use labels::{
    create_label, delete_label, delete_label_by_id, reorder_labels, update_label,
    update_label_by_id,
};
pub use lists::{create_list, delete_list, update_list};
pub use mirror_snapshot::{
    snapshot_for_mirror, MirrorArchivedCard, MirrorBoard, MirrorList, MirrorSnapshot,
};
