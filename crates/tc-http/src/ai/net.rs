//! A small HTTPS client for talking to an AI provider. TLS comes from the
//! system, redirects are never followed, nothing is sent twice, and a call that
//! is dropped takes its connection along: that is how "stop" stops at once.

use http::{header, HeaderValue, Method, Request, Response};
use http_body_util::{BodyExt, Full};
use hyper::body::{Bytes, Incoming};
use hyper::client::conn::http1::SendRequest;
use hyper_util::rt::TokioIo;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;

const CONNECT: Duration = Duration::from_secs(15);

/// Something between here and the provider, not an answer of the provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unreachable;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Url {
    tls: bool,
    host: String,
    port: u16,
    path: String,
}

impl Url {
    /// `https://…`, or `http://127.0.0.1:…` for a stand-in on this computer.
    pub fn parse(text: &str) -> Option<Self> {
        let (tls, rest) = match text.split_once("://")? {
            ("https", rest) => (true, rest),
            ("http", rest) => (false, rest),
            _ => return None,
        };
        let (host, path) = match rest.find('/') {
            Some(i) => (&rest[..i], &rest[i..]),
            None => (rest, "/"),
        };
        let (host, port) = match host.split_once(':') {
            Some((h, p)) => (h, p.parse().ok()?),
            None => (host, if tls { 443 } else { 80 }),
        };
        let plain = host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
        if host.is_empty() || !plain || (!tls && host != "127.0.0.1") {
            return None;
        }
        Some(Self {
            tls,
            host: host.into(),
            port,
            path: path.into(),
        })
    }
}

/// An answer whose body is still coming in.
pub struct Reply {
    pub response: Response<Incoming>,
    connection: tokio::task::JoinHandle<()>,
}

impl Drop for Reply {
    fn drop(&mut self) {
        self.connection.abort();
    }
}

impl Reply {
    pub fn status(&self) -> u16 {
        self.response.status().as_u16()
    }

    /// The next piece of the body; `None` at its end.
    pub async fn piece(&mut self) -> Result<Option<Bytes>, Unreachable> {
        loop {
            match self.response.frame().await {
                None => return Ok(None),
                Some(Err(_)) => return Err(Unreachable),
                Some(Ok(frame)) => {
                    if let Ok(data) = frame.into_data() {
                        return Ok(Some(data));
                    }
                }
            }
        }
    }

    /// The whole body, up to `max` bytes.
    pub async fn all(&mut self, max: usize) -> Result<Vec<u8>, Unreachable> {
        let mut out = Vec::new();
        while let Some(piece) = self.piece().await? {
            if out.len() + piece.len() > max {
                return Err(Unreachable);
            }
            out.extend_from_slice(&piece);
        }
        Ok(out)
    }
}

trait Io: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Io for T {}

async fn connect(url: &Url) -> Result<Box<dyn Io>, Unreachable> {
    let tcp = TcpStream::connect((url.host.as_str(), url.port))
        .await
        .map_err(|_| Unreachable)?;
    let _ = tcp.set_nodelay(true);
    if !url.tls {
        return Ok(Box::new(tcp));
    }
    let tls = native_tls::TlsConnector::builder()
        .min_protocol_version(Some(native_tls::Protocol::Tlsv12))
        .build()
        .map_err(|_| Unreachable)?;
    let stream = tokio_native_tls::TlsConnector::from(tls)
        .connect(&url.host, tcp)
        .await
        .map_err(|e| {
            tracing::warn!(error = %e, "secure connection to the AI provider failed");
            Unreachable
        })?;
    Ok(Box::new(stream))
}

/// Going away means closing the connection.
struct Closing(Option<tokio::task::JoinHandle<()>>);

impl Drop for Closing {
    fn drop(&mut self) {
        if let Some(c) = self.0.take() {
            c.abort();
        }
    }
}

/// An open connection that nothing was sent on yet.
pub struct Line<'a> {
    url: &'a Url,
    sender: SendRequest<Full<Bytes>>,
    closing: Closing,
}

pub async fn reach(url: &Url) -> Result<Line<'_>, Unreachable> {
    let open = async {
        let io = connect(url).await?;
        hyper::client::conn::http1::handshake(TokioIo::new(io))
            .await
            .map_err(|_| Unreachable)
    };
    let (sender, connection) = tokio::time::timeout(CONNECT, open)
        .await
        .map_err(|_| Unreachable)??;
    Ok(Line {
        url,
        sender,
        closing: Closing(Some(tokio::spawn(async move {
            let _ = connection.await;
        }))),
    })
}

impl Line<'_> {
    /// One request, once. `bearer` is never part of an error or a log line.
    pub async fn send(
        mut self,
        method: Method,
        content_type: &'static str,
        bearer: Option<&str>,
        extra: &[(&'static str, &'static str)],
        body: String,
    ) -> Result<Reply, Unreachable> {
        let url = self.url;
        let mut request = Request::builder()
            .method(method)
            .uri(&url.path)
            .header(
                header::HOST,
                if url.port == 443 {
                    url.host.clone()
                } else {
                    format!("{}:{}", url.host, url.port)
                },
            )
            .header(
                header::USER_AGENT,
                concat!("kanban-craft/", env!("CARGO_PKG_VERSION")),
            )
            .header(header::ACCEPT_ENCODING, "identity")
            .header(header::CONTENT_LENGTH, body.len());
        if !body.is_empty() {
            request = request.header(header::CONTENT_TYPE, content_type);
        }
        for (name, value) in extra {
            request = request.header(*name, *value);
        }
        if let Some(bearer) = bearer {
            let mut value =
                HeaderValue::from_str(&format!("Bearer {bearer}")).map_err(|_| Unreachable)?;
            value.set_sensitive(true);
            request = request.header(header::AUTHORIZATION, value);
        }
        let request = request
            .body(Full::new(Bytes::from(body)))
            .map_err(|_| Unreachable)?;
        let response = self.sender.send_request(request).await.map_err(|e| {
            // Says what happened to the connection, never what was sent.
            tracing::warn!(error = ?e, "no answer from the AI provider");
            Unreachable
        })?;
        Ok(Reply {
            response,
            connection: self.closing.0.take().expect("set until now"),
        })
    }
}

/// Connects and sends.
pub async fn send(
    method: Method,
    url: &Url,
    content_type: &'static str,
    bearer: Option<&str>,
    body: String,
) -> Result<Reply, Unreachable> {
    let line = reach(url).await?;
    line.send(method, content_type, bearer, &[], body).await
}

#[cfg(test)]
mod tests {
    use super::Url;

    #[test]
    fn only_secure_addresses_and_this_computer() {
        let u = Url::parse("https://auth.openai.com/api/accounts/oauth/token").unwrap();
        assert_eq!(
            (u.tls, u.host.as_str(), u.port, u.path.as_str()),
            (true, "auth.openai.com", 443, "/api/accounts/oauth/token")
        );
        assert_eq!(Url::parse("http://127.0.0.1:4000/v1").unwrap().port, 4000);
        for bad in [
            "http://auth.openai.com/x",
            "http://localhost:4000/",
            "ftp://127.0.0.1/",
            "https://user@evil.example/",
            "https:///x",
            "auth.openai.com",
        ] {
            assert!(Url::parse(bad).is_none(), "{bad}");
        }
    }
}
