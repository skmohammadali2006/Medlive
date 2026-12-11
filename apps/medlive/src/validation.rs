//! Input validation and normalization for patient account/profile forms.

pub fn normalize_email(value: &str) -> Option<String> {
    let email = value.trim().to_ascii_lowercase();
    if email.is_empty() || email.chars().any(char::is_whitespace) {
        return None;
    }

    let mut parts = email.split('@');
    let local = parts.next()?;
    let domain = parts.next()?;
    if parts.next().is_some()
        || local.is_empty()
        || local.chars().count() > 64
        || local.starts_with('.')
        || local.ends_with('.')
        || local.contains("..")
        || domain.is_empty()
        || domain.len() > 253
    {
        return None;
    }

    let labels: Vec<&str> = domain.split('.').collect();
    if labels.len() < 2 || labels.iter().any(|label| {
        label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
    }) {
        return None;
    }

    // A practical RFC-style local-part allow-list. Unicode letters are retained
    // for internationalized addresses; separators and whitespace remain strict.
    if local.chars().any(|ch| {
        !(ch.is_alphanumeric() || matches!(ch, '.' | '!' | '#' | '

/// Accepts a ten-digit Indian mobile number or an explicit international
/// number. Ten-digit numbers are normalized to +91 for the initial India launch.
pub fn normalize_phone(value: &str) -> Option<String> {
    let input = value.trim();
    if input.is_empty() {
        return None;
    }

    let has_plus = input.starts_with('+');
    if input.chars().any(|character| {
        !(character.is_ascii_digit()
            || character.is_ascii_whitespace()
            || matches!(character, '+' | '-' | '(' | ')'))
    }) {
        return None;
    }

    let digits: String = input.chars().filter(char::is_ascii_digit).collect();
    match digits.len() {
        10 if !has_plus => Some(format!("+91{digits}")),
        11 if !has_plus && digits.starts_with('0') => {
            Some(format!("+91{}", &digits[1..]))
        }
        8..=15 if has_plus => Some(format!("+{digits}")),
        _ => None,
    }
}

pub fn validate_full_name(value: &str) -> Result<String, &'static str> {
    let name = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let length = name.chars().count();
    if !(2..=120).contains(&length) {
        return Err("Enter your full name using 2 to 120 characters.");
    }
    Ok(name)
}

pub fn validate_password(value: &str) -> Result<(), &'static str> {
    if value.chars().count() < 8 {
        return Err("Use a password with at least 8 characters.");
    }
    if value.chars().count() > 128 {
        return Err("Your password must be 128 characters or fewer.");
    }
    Ok(())
}

pub fn validate_locality(value: &str) -> Result<Option<String>, &'static str> {
    let locality = value.trim();
    if locality.is_empty() {
        return Ok(None);
    }
    if locality.chars().count() > 100 {
        return Err("Locality must be 100 characters or fewer.");
    }
    Ok(Some(locality.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_indian_mobile_number() {
        assert_eq!(normalize_phone("98765 43210"), Some("+919876543210".into()));
        assert_eq!(normalize_phone("09876543210"), Some("+919876543210".into()));
    }

    #[test]
    fn accepts_international_mobile_number() {
        assert_eq!(normalize_phone("+44 7700 900123"), Some("+447700900123".into()));
    }

    #[test]
    fn rejects_invalid_mobile_number() {
        assert_eq!(normalize_phone("12345"), None);
        assert_eq!(normalize_phone("abcdefghij"), None);
    }

    #[test]
    fn normalizes_email() {
        assert_eq!(normalize_email("  USER@example.com "), Some("user@example.com".into()));
    }

    #[test]
    fn rejects_invalid_email() {
        assert_eq!(normalize_email("user@localhost"), None);
        assert_eq!(normalize_email("not-an-email"), None);
        assert_eq!(normalize_email("a@b@c.com"), None);
        assert_eq!(normalize_email("a@b..com"), None);
        assert_eq!(normalize_email("a..b@example.com"), None);
        assert_eq!(normalize_email(".a@example.com"), None);
        assert_eq!(normalize_email("a@example-.com"), None);
        assert_eq!(normalize_email("a@-example.com"), None);
    }

    #[test]
    fn normalizes_full_name_whitespace() {
        assert_eq!(validate_full_name("  Ada   Lovelace  "), Ok("Ada Lovelace".into()));
    }
}
 | '%' | '&' | '\'' | '*' | '+' | '/' | '=' | '?' | '^' | '_' | '\u{60}' | '{' | '|' | '}' | '~' | '-'))
    }) {
        return None;
    }
    Some(email)
}

/// Accepts a ten-digit Indian mobile number or an explicit international
/// number. Ten-digit numbers are normalized to +91 for the initial India launch.
pub fn normalize_phone(value: &str) -> Option<String> {
    let input = value.trim();
    if input.is_empty() {
        return None;
    }

    let has_plus = input.starts_with('+');
    if input.chars().any(|character| {
        !(character.is_ascii_digit()
            || character.is_ascii_whitespace()
            || matches!(character, '+' | '-' | '(' | ')'))
    }) {
        return None;
    }

    let digits: String = input.chars().filter(char::is_ascii_digit).collect();
    match digits.len() {
        10 if !has_plus => Some(format!("+91{digits}")),
        11 if !has_plus && digits.starts_with('0') => {
            Some(format!("+91{}", &digits[1..]))
        }
        8..=15 if has_plus => Some(format!("+{digits}")),
        _ => None,
    }
}

pub fn validate_full_name(value: &str) -> Result<String, &'static str> {
    let name = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let length = name.chars().count();
    if !(2..=120).contains(&length) {
        return Err("Enter your full name using 2 to 120 characters.");
    }
    Ok(name)
}

pub fn validate_password(value: &str) -> Result<(), &'static str> {
    if value.chars().count() < 8 {
        return Err("Use a password with at least 8 characters.");
    }
    if value.chars().count() > 128 {
        return Err("Your password must be 128 characters or fewer.");
    }
    Ok(())
}

pub fn validate_locality(value: &str) -> Result<Option<String>, &'static str> {
    let locality = value.trim();
    if locality.is_empty() {
        return Ok(None);
    }
    if locality.chars().count() > 100 {
        return Err("Locality must be 100 characters or fewer.");
    }
    Ok(Some(locality.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_indian_mobile_number() {
        assert_eq!(normalize_phone("98765 43210"), Some("+919876543210".into()));
        assert_eq!(normalize_phone("09876543210"), Some("+919876543210".into()));
    }

    #[test]
    fn accepts_international_mobile_number() {
        assert_eq!(normalize_phone("+44 7700 900123"), Some("+447700900123".into()));
    }

    #[test]
    fn rejects_invalid_mobile_number() {
        assert_eq!(normalize_phone("12345"), None);
        assert_eq!(normalize_phone("abcdefghij"), None);
    }

    #[test]
    fn normalizes_email() {
        assert_eq!(normalize_email("  USER@example.com "), Some("user@example.com".into()));
    }

    #[test]
    fn rejects_invalid_email() {
        assert_eq!(normalize_email("user@localhost"), None);
        assert_eq!(normalize_email("not-an-email"), None);
    }

    #[test]
    fn normalizes_full_name_whitespace() {
        assert_eq!(validate_full_name("  Ada   Lovelace  "), Ok("Ada Lovelace".into()));
    }
}
