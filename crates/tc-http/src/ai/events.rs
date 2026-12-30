//! Cuts a stream of server-sent events into their data. Both providers answer
//! that way.

use super::provider::Stop;
use serde_json::Value;

const MAX_EVENT: usize = 1024 * 1024;

#[derive(Default)]
pub struct Events {
    line: Vec<u8>,
    data: String,
}

impl Events {
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Value>, Stop> {
        let mut out = Vec::new();
        for &b in bytes {
            if b != b'\n' {
                self.line.push(b);
                if self.line.len() > MAX_EVENT {
                    return Err(Stop::Interrupted);
                }
                continue;
            }
            let line = String::from_utf8_lossy(&std::mem::take(&mut self.line)).into_owned();
            let line = line.trim_end_matches('\r');
            if line.is_empty() {
                if let Ok(v) = serde_json::from_str(&std::mem::take(&mut self.data)) {
                    out.push(v);
                }
            } else if let Some(data) = line.strip_prefix("data:") {
                self.data.push_str(data.strip_prefix(' ').unwrap_or(data));
                if self.data.len() > MAX_EVENT {
                    return Err(Stop::Interrupted);
                }
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn events_are_put_together_from_pieces() {
        let mut e = Events::default();
        assert!(e.push(b"event: x\r\nda").unwrap().is_empty());
        assert!(e.push(b"ta: {\"type\":\"a\"}\r\n").unwrap().is_empty());
        let got = e
            .push(b"\r\ndata: {\"type\":\ndata: \"b\"}\n\ndata: [DONE]\n\n")
            .unwrap();
        assert_eq!(got, [json!({ "type": "a" }), json!({ "type": "b" })]);
    }
}
