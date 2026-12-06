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
}
