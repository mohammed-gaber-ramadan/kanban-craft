//! What a browser says about itself, in words ("Firefox", "Windows").
//!
//! Only the names are kept, never a version or a guess: a user agent that isn't
//! recognised gives `None`, and the interface says "Unknown browser".

/// `(browser, operating system)` of a `User-Agent` header.
pub fn describe(user_agent: &str) -> (Option<&'static str>, Option<&'static str>) {
    let has = |s: &str| user_agent.contains(s);
    // Order matters: nearly every browser also claims to be Chrome and Safari.
    let browser = [
        ("Edg/", "Microsoft Edge"),
        ("EdgA/", "Microsoft Edge"),
        ("EdgiOS/", "Microsoft Edge"),
        ("OPR/", "Opera"),
        ("SamsungBrowser/", "Samsung Internet"),
        ("Vivaldi/", "Vivaldi"),
        ("Firefox/", "Firefox"),
        ("FxiOS/", "Firefox"),
        ("CriOS/", "Chrome"),
        ("Chrome/", "Chrome"),
    ]
    .iter()
    .find(|(mark, _)| has(mark))
    .map(|(_, name)| *name)
    .or_else(|| (has("Safari/") && has("Version/")).then_some("Safari"));
    let system = if has("Windows NT") {
        Some("Windows")
    } else if has("Android") {
        Some("Android")
    } else if has("iPhone") || has("iPod") {
        Some("iPhone")
    } else if has("iPad") {
        Some("iPad")
    } else if has("CrOS") {
        Some("ChromeOS")
    } else if has("Mac OS X") || has("Macintosh") {
        // An iPad may call itself a Mac; there is no telling them apart here.
        Some("macOS")
    } else if has("Linux") {
        Some("Linux")
    } else {
        None
    };
    (browser, system)
}

/// One phrase for the security log: "Firefox on Windows".
pub fn phrase(user_agent: Option<&str>) -> Option<String> {
    match describe(user_agent?) {
        (Some(b), Some(s)) => Some(format!("{b} on {s}")),
        (Some(one), None) | (None, Some(one)) => Some(one.to_string()),
        (None, None) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_browsers() {
        let cases = [
            ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", "Chrome on Windows"),
            ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0", "Microsoft Edge on Windows"),
            ("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "Firefox on Linux"),
            ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", "Safari on macOS"),
            ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1", "Chrome on iPhone"),
            ("Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36", "Samsung Internet on Android"),
        ];
        for (ua, expected) in cases {
            assert_eq!(phrase(Some(ua)).as_deref(), Some(expected));
        }
    }

    #[test]
    fn nothing_is_invented() {
        assert_eq!(phrase(None), None);
        assert_eq!(phrase(Some("curl/8.0")), None);
        assert_eq!(phrase(Some("something on Linux")).as_deref(), Some("Linux"));
        assert_eq!(describe("Safari/1.0"), (None, None));
    }
}
