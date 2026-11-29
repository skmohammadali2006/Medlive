//! Shared design foundations and reusable components for Medlive.
pub mod components;
pub mod tokens;
pub const BRAND_NAME: &str = "Medlive";
pub use components::{ChatBubble, DocumentRow, EmptyState, InlineAlert, MetricCard, SectionHeading, StatusPill};
