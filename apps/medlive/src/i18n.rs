//! Patient-app interface strings. Add every user-visible string here as screens are localized.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Language {
    English,
    Hindi,
    Bengali,
}

impl Language {
    pub fn from_code(code: &str) -> Self {
        match code {
            "hi" => Self::Hindi,
            "bn" => Self::Bengali,
            _ => Self::English,
        }
    }

    pub const fn code(self) -> &'static str {
        match self {
            Self::English => "en",
            Self::Hindi => "hi",
            Self::Bengali => "bn",
        }
    }
}

/// Returns a localized label for the patient app. Unknown keys fall back to English.
pub fn text(code: &str, key: &str) -> &'static str {
    match (Language::from_code(code), key) {
        (Language::Hindi, "home") => "होम",
        (Language::Hindi, "doctors") => "डॉक्टर",
        (Language::Hindi, "activity") => "गतिविधि",
        (Language::Hindi, "health") => "स्वास्थ्य",
        (Language::Hindi, "profile") => "प्रोफ़ाइल",
        (Language::Hindi, "language") => "भाषा",
        (Language::Hindi, "choose_language") => "ऐप की भाषा चुनें",
        (Language::Bengali, "home") => "হোম",
        (Language::Bengali, "doctors") => "ডাক্তার",
        (Language::Bengali, "activity") => "কার্যকলাপ",
        (Language::Bengali, "health") => "স্বাস্থ্য",
        (Language::Bengali, "profile") => "প্রোফাইল",
        (Language::Bengali, "language") => "ভাষা",
        (Language::Bengali, "choose_language") => "অ্যাপের ভাষা নির্বাচন করুন",
        (_, "home") => "Home",
        (_, "doctors") => "Doctors",
        (_, "activity") => "Activity",
        (_, "health") => "Health",
        (_, "profile") => "Profile",
        (_, "language") => "Language",
        (_, "choose_language") => "Choose app language",
        _ => "",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_the_three_patient_languages() {
        assert_eq!(text("en", "home"), "Home");
        assert_eq!(text("hi", "home"), "होम");
        assert_eq!(text("bn", "home"), "হোম");
    }

    #[test]
    fn unknown_language_and_key_fall_back_safely() {
        assert_eq!(text("unknown", "home"), "Home");
        assert_eq!(text("en", "missing"), "");
    }
}
