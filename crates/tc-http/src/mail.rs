//! Recovery emails (FR-AUTH-06). Only when an SMTP server is configured; without
//! one, Kanban Craft sends nothing and the administrator makes links instead.

use lettre::message::{Mailbox, MultiPart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Security {
    /// Starts in the clear and must switch to TLS (usually port 587).
    StartTls,
    /// TLS from the first byte (usually port 465).
    Tls,
    /// No encryption: only for a mail server on this computer.
    None,
}

#[derive(Clone)]
pub struct MailSettings {
    pub host: String,
    pub port: u16,
    pub security: Security,
    pub login: Option<(String, String)>,
    pub from: Mailbox,
}

/// Never shows the login.
impl std::fmt::Debug for MailSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "MailSettings({}:{} {:?})",
            self.host, self.port, self.security
        )
    }
}

impl MailSettings {
    /// Checks the settings; the message says what is wrong, without the password.
    pub fn new(
        host: &str,
        port: Option<u16>,
        security: &str,
        login: Option<(String, String)>,
        from: &str,
    ) -> Result<Self, String> {
        let security = match security {
            "starttls" => Security::StartTls,
            "tls" => Security::Tls,
            "none" => Security::None,
            _ => return Err("TC_SMTP_SECURITY must be starttls, tls or none".into()),
        };
        let local = matches!(host, "localhost" | "127.0.0.1" | "::1");
        if security == Security::None && !local {
            return Err(
                "TC_SMTP_SECURITY=none is only allowed for a mail server on this computer: recovery links must not travel unencrypted".into(),
            );
        }
        let from = from.parse::<Mailbox>().map_err(|_| {
            "TC_MAIL_FROM must be an email address, like `Kanban Craft <kanban@example.com>`"
                .to_string()
        })?;
        Ok(Self {
            host: host.to_owned(),
            port: port.unwrap_or(match security {
                Security::StartTls => 587,
                Security::Tls => 465,
                Security::None => 25,
            }),
            security,
            login,
            from,
        })
    }

    pub async fn send(&self, to: &str, mail: Mail) -> Result<(), String> {
        let message = Message::builder()
            .from(self.from.clone())
            .to(to
                .parse()
                .map_err(|_| "the address is not usable".to_string())?)
            .subject(mail.subject)
            .multipart(MultiPart::alternative_plain_html(mail.text, mail.html))
            .map_err(|_| "the message could not be made".to_string())?;
        let tls = || TlsParameters::new(self.host.clone()).map_err(|e| e.to_string());
        let mut transport =
            AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(self.host.as_str())
                .port(self.port)
                .timeout(Some(Duration::from_secs(20)))
                .tls(match self.security {
                    Security::StartTls => Tls::Required(tls()?),
                    Security::Tls => Tls::Wrapper(tls()?),
                    Security::None => Tls::None,
                });
        if let Some((user, password)) = &self.login {
            transport = transport.credentials(Credentials::new(user.clone(), password.clone()));
        }
        transport
            .build()
            .send(message)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

pub struct Mail {
    pub subject: &'static str,
    pub text: String,
    pub html: String,
}

/// The one email Kanban Craft sends. `link` and `site` are made by the server
/// from its own address, so nothing in here comes from outside.
pub fn recovery(site: &str, link: &str) -> Mail {
    let text = format!(
        "Someone asked to reset the password of your Kanban Craft account at {site}.\n\n\
         Choose a new password here:\n{link}\n\n\
         The link works once, for 30 minutes. If you ask again, only the newest link works.\n\n\
         Didn't ask for this? Then you don't have to do anything: your password stays as it is, \
         and nobody can change it without this link. Don't forward this email.\n\n\
         Kanban Craft\n"
    );
    let html = format!(
        r#"<!doctype html><html lang="en"><body style="margin:0;padding:24px;background:#f4f5f7;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#1f2933">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #dfe3e8;border-radius:10px;padding:28px">
<h1 style="font-size:20px;margin:0 0 16px">Reset your password</h1>
<p style="font-size:15px;line-height:1.5;margin:0 0 20px">Someone asked to reset the password of your Kanban Craft account at {site}.</p>
<p style="margin:0 0 20px"><a href="{link}" style="display:inline-block;background:#0b4f8a;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:12px 20px;border-radius:8px">Choose a new password</a></p>
<p style="font-size:14px;line-height:1.5;margin:0 0 16px">The link works once, for 30 minutes. If you ask again, only the newest link works.</p>
<p style="font-size:14px;line-height:1.5;margin:0 0 16px"><strong>Didn't ask for this?</strong> Then you don't have to do anything: your password stays as it is, and nobody can change it without this link. Don't forward this email.</p>
<p style="font-size:12px;line-height:1.5;color:#52606d;margin:0;word-break:break-all">If the button doesn't work, copy this address into your browser:<br>{link}</p>
</div></body></html>"#
    );
    Mail {
        subject: "Reset your Kanban Craft password",
        text,
        html,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_are_checked() {
        let ok = MailSettings::new(
            "mail.example.com",
            None,
            "starttls",
            Some(("u".into(), "s3cret".into())),
            "Kanban Craft <k@example.com>",
        )
        .unwrap();
        assert_eq!(ok.port, 587);
        assert!(!format!("{ok:?}").contains("s3cret"));
        assert!(
            MailSettings::new("mail.example.com", None, "none", None, "k@example.com").is_err()
        );
        assert!(MailSettings::new("127.0.0.1", None, "none", None, "k@example.com").is_ok());
        assert!(MailSettings::new("mail.example.com", None, "ssl", None, "k@example.com").is_err());
        assert!(MailSettings::new("mail.example.com", None, "tls", None, "nobody").is_err());
    }

    #[test]
    fn the_email_says_what_matters() {
        let m = recovery(
            "https://kanban.example",
            "https://kanban.example/#/reset-password/abc",
        );
        for part in [&m.text, &m.html] {
            assert!(part.contains("https://kanban.example/#/reset-password/abc"));
            assert!(part.contains("30 minutes") && part.contains("Didn't ask"));
        }
    }
}
