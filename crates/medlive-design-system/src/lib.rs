//! Shared design foundations and reusable components for Medlive.
pub mod components;
pub mod tokens;
pub const BRAND_NAME: &str = "Medlive";
pub use components::{ChatBubble, ContactPage, ContactRequestData, DocumentRow, EmptyState, InformationPage, InlineAlert, MetricCard, SectionHeading, StatusPill};
