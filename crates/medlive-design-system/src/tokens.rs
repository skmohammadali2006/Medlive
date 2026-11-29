//! Astryx-inspired semantic tokens for the shared Medlive UI.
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
    pub const XS: u8 = 4;
    pub const SM: u8 = 8;
    pub const MD: u8 = 16;
    pub const LG: u8 = 24;
    pub const XL: u8 = 32;
}
pub mod radius {
    pub const INNER_PX: u8 = 4;
    pub const ELEMENT_PX: u8 = 8;
    pub const CONTAINER_PX: u8 = 12;
    pub const CARD_PX: u8 = 18;
    pub const PAGE_PX: u8 = 28;
}
pub mod motion {
    /// Timing values are mirrored by CSS custom properties in medlive.css.
    pub const INSTANT_MS: u16 = 0;
    pub const FAST_MS: u16 = 140;
    pub const NORMAL_MS: u16 = 220;
    pub const SLOW_MS: u16 = 320;
    pub const PAGE_ENTER_MS: u16 = 280;
}
pub mod status {
    pub const ONLINE: &str = "online";
    pub const BUSY: &str = "busy";
    pub const OFFLINE: &str = "offline";
    pub const PENDING: &str = "pending";
    pub const FAILED: &str = "failed";
}
