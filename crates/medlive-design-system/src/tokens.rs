//! Astryx-inspired semantic token names for the shared Medlive UI.
pub mod color {
    pub const ACCENT: &str = "#0064E0";
    pub const TEXT_PRIMARY: &str = "#0A1317";
    pub const TEXT_SECONDARY: &str = "#445564";
    pub const SURFACE: &str = "#FFFFFF";
    pub const BODY: &str = "#F1F4F7";
    pub const SUCCESS: &str = "#0D8626";
    pub const WARNING: &str = "#A85D00";
    pub const ERROR: &str = "#E3193B";
}
pub mod spacing {
    pub const BASE_PX: u8 = 4;
}
pub mod radius {
    pub const INNER_PX: u8 = 4;
    pub const ELEMENT_PX: u8 = 8;
    pub const CONTAINER_PX: u8 = 12;
    pub const PAGE_PX: u8 = 28;
}
pub mod status {
    pub const ONLINE: &str = "online";
    pub const BUSY: &str = "busy";
    pub const OFFLINE: &str = "offline";
    pub const PENDING: &str = "pending";
    pub const FAILED: &str = "failed";
}
