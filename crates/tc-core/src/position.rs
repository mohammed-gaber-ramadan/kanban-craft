//! Fractional position keys (ADR-0008).
//!
//! A key is a non-empty string of base-62 digits (`0-9A-Za-z`, which is also their
//! ASCII order) read as the fractional digits of a number in (0, 1). Keys never end
//! with `0`, so a key strictly between any two keys always exists. In PostgreSQL the
//! column uses `COLLATE "C"`, so database ordering equals byte ordering here.

use thiserror::Error;

pub const DIGITS: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE: usize = 62;

/// Keys longer than this trigger a rebalance of the whole list (ADR-0008).
pub const REBALANCE_THRESHOLD: usize = 24;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum KeyError {
    #[error("invalid position key")]
    Invalid,
    #[error("position keys are not in ascending order")]
    NotAscending,
}

fn digit_value(c: u8) -> Option<usize> {
    match c {
        b'0'..=b'9' => Some((c - b'0') as usize),
        b'A'..=b'Z' => Some((c - b'A') as usize + 10),
        b'a'..=b'z' => Some((c - b'a') as usize + 36),
        _ => None,
    }
}

/// A valid key is non-empty, base-62 only and does not end in `0`.
pub fn is_valid_key(key: &str) -> bool {
    let bytes = key.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 256
        && bytes.iter().all(|&c| digit_value(c).is_some())
        && *bytes.last().unwrap() != b'0'
}

/// Returns a key strictly between `before` and `after`.
///
/// `None` for `before` means "start of the list", `None` for `after` means "end".
pub fn key_between(before: Option<&str>, after: Option<&str>) -> Result<String, KeyError> {
    if let Some(a) = before {
        if !is_valid_key(a) {
            return Err(KeyError::Invalid);
        }
    }
    if let Some(b) = after {
        if !is_valid_key(b) {
            return Err(KeyError::Invalid);
        }
    }
    if let (Some(a), Some(b)) = (before, after) {
        if a >= b {
            return Err(KeyError::NotAscending);
        }
    }
    let a = before.unwrap_or("").as_bytes();
    let out = midpoint(a, after.map(str::as_bytes));
    // Safe: midpoint only emits bytes from DIGITS.
    Ok(String::from_utf8(out).expect("ascii digits"))
}

fn midpoint(a: &[u8], b: Option<&[u8]>) -> Vec<u8> {
    if let Some(b) = b {
        // Shared prefix (treating missing digits of `a` as 0).
        let mut n = 0;
        while n < b.len() && a.get(n).copied().unwrap_or(b'0') == b[n] {
            n += 1;
        }
        if n > 0 {
            let mut out = b[..n].to_vec();
            let rest_a: &[u8] = if n < a.len() { &a[n..] } else { &[] };
            out.extend(midpoint(rest_a, Some(&b[n..])));
            return out;
        }
    }
    let da = a.first().map(|&c| digit_value(c).unwrap_or(0)).unwrap_or(0);
    let db = b.map(|b| digit_value(b[0]).unwrap_or(BASE)).unwrap_or(BASE);
    if db - da > 1 {
        return vec![DIGITS[(da + db) / 2]];
    }
    // Consecutive first digits.
    if let Some(b) = b {
        if b.len() > 1 {
            return vec![b[0]];
        }
    }
    let mut out = vec![DIGITS[da]];
    let rest_a: &[u8] = if a.len() > 1 { &a[1..] } else { &[] };
    out.extend(midpoint(rest_a, None));
    out
}

/// `n` evenly spaced, strictly ascending keys, used when rebalancing a list.
pub fn evenly_spaced_keys(n: usize) -> Vec<String> {
    if n == 0 {
        return Vec::new();
    }
    // Enough digits that every gap is at least 62 values wide.
    let mut len = 1u32;
    while (BASE as u128).pow(len) < (n as u128 + 1) * BASE as u128 {
        len += 1;
    }
    let space = (BASE as u128).pow(len);
    let step = space / (n as u128 + 1);
    (1..=n as u128)
        .map(|i| {
            let mut v = i * step;
            let mut digits = vec![b'0'; len as usize];
            for slot in (0..len as usize).rev() {
                digits[slot] = DIGITS[(v % BASE as u128) as usize];
                v /= BASE as u128;
            }
            while digits.len() > 1 && *digits.last().unwrap() == b'0' {
                digits.pop();
            }
            String::from_utf8(digits).expect("ascii digits")
        })
        .collect()
}

/// Whether a freshly generated key is long enough to warrant rebalancing.
pub fn needs_rebalance(key: &str) -> bool {
    key.len() > REBALANCE_THRESHOLD
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Deterministic pseudo-random generator so the randomized tests are reproducible.
    struct Lcg(u64);
    impl Lcg {
        fn next(&mut self, bound: usize) -> usize {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((self.0 >> 33) as usize) % bound.max(1)
        }
    }

    #[test]
    fn first_key_is_middle_digit() {
        assert_eq!(key_between(None, None).unwrap(), "V");
    }

    #[test]
    fn keys_are_strictly_between() {
        let cases = [
            (None, Some("V")),
            (Some("V"), None),
            (Some("V"), Some("W")),
            (Some("a"), Some("a1")),
            (Some("a0001"), Some("a0002")),
            (Some("z"), None),
            (None, Some("1")),
            (None, Some("01")),
            (Some("Vzzzz"), Some("W")),
        ];
        for (a, b) in cases {
            let k = key_between(a, b).unwrap();
            assert!(is_valid_key(&k), "{k} invalid for {a:?} {b:?}");
            if let Some(a) = a {
                assert!(a < k.as_str(), "{a} < {k}");
            }
            if let Some(b) = b {
                assert!(k.as_str() < b, "{k} < {b}");
            }
        }
    }

    /// The web client (web/src/lib/position.ts) is tested against the same vectors.
    #[test]
    fn matches_web_client_vectors() {
        assert_eq!(key_between(None, None).unwrap(), "V");
        assert_eq!(key_between(Some("a"), Some("a1")).unwrap(), "a0V");
        assert_eq!(key_between(None, Some("01")).unwrap(), "00V");
        assert_eq!(key_between(Some("Vzzzz"), Some("W")).unwrap(), "VzzzzV");
        assert_eq!(key_between(Some("V"), None).unwrap(), "k");
        assert_eq!(key_between(None, Some("V")).unwrap(), "F");
    }

    #[test]
    fn rejects_bad_input() {
        assert_eq!(
            key_between(Some("b"), Some("a")),
            Err(KeyError::NotAscending)
        );
        assert_eq!(
            key_between(Some("a"), Some("a")),
            Err(KeyError::NotAscending)
        );
        assert_eq!(key_between(Some("a0"), None), Err(KeyError::Invalid));
        assert_eq!(key_between(Some("a-"), None), Err(KeyError::Invalid));
        assert_eq!(key_between(Some(""), None), Err(KeyError::Invalid));
    }

    #[test]
    fn random_insertions_keep_total_order() {
        let mut rng = Lcg(42);
        let mut keys: Vec<String> = Vec::new();
        for _ in 0..5_000 {
            let idx = rng.next(keys.len() + 1);
            let before = if idx == 0 {
                None
            } else {
                Some(keys[idx - 1].as_str())
            };
            let after = keys.get(idx).map(String::as_str);
            let k = key_between(before, after).unwrap();
            keys.insert(idx, k);
        }
        for w in keys.windows(2) {
            assert!(w[0] < w[1], "{} < {}", w[0], w[1]);
        }
        assert!(keys.iter().all(|k| is_valid_key(k)));
    }

    #[test]
    fn repeated_front_insertions_grow_slowly() {
        let mut first = key_between(None, None).unwrap();
        for _ in 0..100 {
            first = key_between(None, Some(&first)).unwrap();
        }
        assert!(first.len() < 30, "length {}", first.len());
        assert!(is_valid_key(&first));
    }

    #[test]
    fn evenly_spaced_keys_are_ascending_and_short() {
        for n in [1usize, 2, 10, 61, 62, 500, 3_000] {
            let keys = evenly_spaced_keys(n);
            assert_eq!(keys.len(), n);
            assert!(keys.iter().all(|k| is_valid_key(k)), "n={n}");
            for w in keys.windows(2) {
                assert!(w[0] < w[1]);
            }
            // Room remains to insert between neighbours and at both ends.
            key_between(None, Some(&keys[0])).unwrap();
            key_between(Some(&keys[n - 1]), None).unwrap();
            assert!(keys.iter().all(|k| k.len() <= 4), "n={n}");
        }
    }

    #[test]
    fn needs_rebalance_threshold() {
        assert!(!needs_rebalance(&"V".repeat(REBALANCE_THRESHOLD)));
        assert!(needs_rebalance(&"V".repeat(REBALANCE_THRESHOLD + 1)));
    }
}
