//! Validasi target — port `isAllowedTarget` dari `src/security/validate.ts`.
//!
//! Aturan (verbatim, termasuk quirk-nya): `172.16.` hanya prefix
//! `172.16.` (bukan rentang 172.16–172.31 penuh seperti CIDR).

/// Target yang diizinkan: localhost / IP privat / domain.
/// Dipakai crew untuk memvalidasi target dari output LLM.
pub fn is_allowed_target(target: &str) -> bool {
    let t = target.trim().to_ascii_lowercase();
    if t.is_empty() {
        return false;
    }
    if t == "localhost"
        || t.starts_with("127.")
        || t.starts_with("192.168.")
        || t.starts_with("10.")
        || t.starts_with("172.16.")
    {
        return true;
    }
    // Domain: /^[a-z0-9.-]+\.[a-z]{2,}$/ — label terakhir huruf ≥2.
    match t.rfind('.') {
        Some(idx) => {
            let (prefix, suffix) = t.split_at(idx);
            let suffix = &suffix[1..];
            !prefix.is_empty()
                && prefix
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
                && suffix.len() >= 2
                && suffix.chars().all(|c| c.is_ascii_lowercase())
        }
        None => false,
    }
}

/// Perintah Bos yang valid — port `isValidCommand` dari
/// `src/security/validate.ts`: string 3–2000 karakter (setelah trim)
/// tanpa karakter kontrol (kecuali whitespace normal seperti tab dan
/// newline).
///
/// Perbedaan yang didokumentasikan: panjang dihitung per karakter
/// Unicode (TS per UTF-16 unit) — sama untuk ASCII.
pub fn is_valid_command(input: &str) -> bool {
    let trimmed = input.trim();
    if trimmed.chars().count() < 3 || trimmed.chars().count() > 2000 {
        return false;
    }
    !input.chars().any(|c| {
        matches!(c, '\u{0000}'..='\u{0008}' | '\u{000B}' | '\u{000C}' | '\u{000E}'..='\u{001F}')
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn localhost_and_private_ranges_allowed() {
        assert!(is_allowed_target("localhost"));
        assert!(is_allowed_target("LOCALHOST"));
        assert!(is_allowed_target("  localhost  "));
        assert!(is_allowed_target("127.0.0.1"));
        assert!(is_allowed_target("192.168.1.10"));
        assert!(is_allowed_target("10.0.0.5"));
        assert!(is_allowed_target("172.16.0.1"));
    }

    #[test]
    fn domains_allowed() {
        assert!(is_allowed_target("example.com"));
        assert!(is_allowed_target("sub.example.co.id"));
        assert!(is_allowed_target("acme-corp.example.org"));
    }

    #[test]
    fn public_ips_and_bad_names_rejected() {
        assert!(!is_allowed_target(""));
        assert!(!is_allowed_target("   "));
        assert!(!is_allowed_target("8.8.8.8"));
        assert!(!is_allowed_target("example"));
        assert!(!is_allowed_target("example.c"));
        assert!(!is_allowed_target("exa mple.com"));
        assert!(!is_allowed_target("172.17.0.1")); // quirk TS: hanya 172.16.
    }

    #[test]
    fn valid_command_rules() {
        assert!(is_valid_command("Pindai localhost"));
        assert!(is_valid_command("  Pindai localhost  "));
        assert!(is_valid_command("Pindai\ttarget\nbaris kedua"));
        assert!(!is_valid_command("ab"));
        assert!(!is_valid_command("   "));
        assert!(!is_valid_command(&"x".repeat(2001)));
        assert!(is_valid_command(&"x".repeat(2000)));
        assert!(!is_valid_command("Pindai\u{0007}localhost"));
        assert!(!is_valid_command("Pindai\u{0000}localhost"));
    }
}
