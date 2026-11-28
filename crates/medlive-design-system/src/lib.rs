//! Shared design foundations for Medlive and Medlive Care.
 //! Values are translated from the public Astryx design foundations so both
 //! Rust/Dioxus applications use one consistent token vocabulary.

pub mod tokens {
    pub const BRAND_NAME: &str = "Medlive";

    pub mod color {
        pub const ACCENT: &str = "#0064E0";
        pub const TEXT_PRIMARY: &str = "#0A1317";
        pub const TEXT_SECONDARY: &str = "#445564";
        pub const SURFACE: &str = "#FFFFFF";
        pub const BODY: &str = "#F1F4F7";
        pub const SUCCESS: &str = "#0D8626";
        pub const WARNING: &str = "#A85D00";
        pub const ERROR: &str = "#E3193B";
        pub const BORDER: &str = "#DCE3E9";
    }

    /// Astryx's spacing scale uses a 4px base unit.
    pub const SPACING_BASE_PX: u8 = 4;

    /// The semantic radius ladder used throughout the Medlive interfaces.
    pub mod radius {
        pub const INNER_PX: u8 = 4;
        pub const ELEMENT_PX: u8 = 8;
        pub const CONTAINER_PX: u8 = 12;
        pub const PAGE_PX: u8 = 28;
    }

    /// Status labels are semantic. Do not use colour alone to communicate state.
    pub mod status {
        pub const ONLINE: &str = "online";
        pub const BUSY: &str = "busy";
        pub const OFFLINE: &str = "offline";
        pub const PENDING: &str = "pending";
        pub const FAILED: &str = "failed";
    }
}
