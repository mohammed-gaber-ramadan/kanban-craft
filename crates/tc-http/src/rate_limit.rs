//! In-process fixed-window rate limiter (ADR-0007: no Redis for a single instance).

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct RateLimiter {
    windows: Mutex<HashMap<String, (Instant, u32)>>,
}

impl RateLimiter {
    /// Records one attempt for `key`; returns `false` when the limit is exceeded.
    pub fn check(&self, key: &str, limit: u32, window: Duration) -> bool {
        let now = Instant::now();
        let mut map = self.windows.lock().unwrap_or_else(|p| p.into_inner());
        if map.len() > 50_000 {
            map.retain(|_, (start, _)| now.duration_since(*start) < Duration::from_secs(3600));
        }
        let entry = map.entry(key.to_string()).or_insert((now, 0));
        if now.duration_since(entry.0) >= window {
            *entry = (now, 0);
        }
        entry.1 += 1;
        entry.1 <= limit
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_after_limit_and_resets() {
        let rl = RateLimiter::default();
        for _ in 0..3 {
            assert!(rl.check("k", 3, Duration::from_millis(50)));
        }
        assert!(!rl.check("k", 3, Duration::from_millis(50)));
        assert!(rl.check("other", 3, Duration::from_millis(50)));
        std::thread::sleep(Duration::from_millis(60));
        assert!(rl.check("k", 3, Duration::from_millis(50)));
    }
}
