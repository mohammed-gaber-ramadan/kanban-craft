//! Where personal provider tokens (ADR-0041) and the organization's provider
//! key (ADR-0042) are encrypted.
//!
//! AES-256-GCM from `ring`. The key is made once and lives in the data folder,
//! apart from the database and never in a backup or export: protected for the
//! Windows account that runs the server (DPAPI), or readable only by its user
//! elsewhere. What is sealed is bound to its row and person, so a row copied to
//! somebody else doesn't open.
//!
//! The organization's key is sealed with a key of its own and lies in a file
//! beside it, never in the database: a dump or backup doesn't even have the
//! sealed form.
//!
//! This keeps tokens out of a stolen database or backup. It can't keep them from
//! whoever controls the computer and the account the server runs as.

use super::provider::Secret;
use crate::tunnel::dpapi;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::hkdf::{Salt, HKDF_SHA256};
use ring::hmac;
use ring::rand::{SecureRandom, SystemRandom};
use std::path::{Path, PathBuf};
use tokio::sync::OnceCell;
use uuid::Uuid;

#[derive(Debug)]
pub struct Broken;

struct Keys {
    seal: LessSafeKey,
    organization: LessSafeKey,
    subject: hmac::Key,
    /// Which installation this is, for OpenAI. Not a secret.
    host_id: String,
}

pub struct Vault {
    folder: PathBuf,
    keys: OnceCell<Keys>,
}

fn random<const N: usize>() -> Result<[u8; N], Broken> {
    let mut out = [0u8; N];
    SystemRandom::new().fill(&mut out).map_err(|_| Broken)?;
    Ok(out)
}

/// Writes a new file for this user only, complete or not at all; `false` when
/// there is one already.
fn write_new(path: &Path, text: &str) -> std::io::Result<bool> {
    use std::io::{ErrorKind, Write};
    let folder = path
        .parent()
        .ok_or_else(|| std::io::Error::new(ErrorKind::InvalidInput, "missing vault folder"))?;
    let mut part = tempfile::Builder::new()
        .prefix("vault-")
        .suffix(".part")
        .tempfile_in(folder)?;
    part.write_all(text.as_bytes())?;
    part.as_file().sync_all()?;
    // Both starts must use the same key, even when publication races.
    match part.persist_noclobber(path) {
        Ok(_) => Ok(true),
        Err(e) if e.error.kind() == ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e.error),
    }
}

async fn protect(text: &str) -> std::io::Result<String> {
    if cfg!(windows) {
        dpapi(true, text).await
    } else {
        Ok(text.to_owned())
    }
}

async fn unprotect(text: &str) -> std::io::Result<String> {
    if cfg!(windows) {
        dpapi(false, text.trim()).await
    } else {
        Ok(text.to_owned())
    }
}

impl Keys {
    fn from(master: &[u8; 32], host_id: String) -> Result<Self, Broken> {
        let prk = Salt::new(HKDF_SHA256, b"kanban-craft personal ai").extract(master);
        let mut seal = [0u8; 32];
        let mut organization = [0u8; 32];
        let mut subject = [0u8; 32];
        for (what, out) in [
            (&b"tokens"[..], &mut seal),
            (&b"organization key"[..], &mut organization),
            (&b"subjects"[..], &mut subject),
        ] {
            prk.expand(&[what], HKDF_SHA256)
                .and_then(|okm| okm.fill(out))
                .map_err(|_| Broken)?;
        }
        let aes = |key: &[u8; 32]| {
            UnboundKey::new(&AES_256_GCM, key)
                .map(LessSafeKey::new)
                .map_err(|_| Broken)
        };
        Ok(Self {
            seal: aes(&seal)?,
            organization: aes(&organization)?,
            subject: hmac::Key::new(hmac::HMAC_SHA256, &subject),
            host_id,
        })
    }

    async fn load(folder: &Path) -> Result<Self, Broken> {
        let broken = |what: &'static str| {
            move |e: std::io::Error| {
                tracing::error!(error = %e, "personal AI key store: {what}");
                Broken
            }
        };
        std::fs::create_dir_all(folder).map_err(broken("folder"))?;
        let host = folder.join("host.txt");
        if !host.is_file() {
            write_new(&host, &format!("urn:uuid:{}", Uuid::new_v4())).map_err(broken("host"))?;
        }
        let host_id = std::fs::read_to_string(&host)
            .map_err(broken("host"))?
            .trim()
            .to_owned();
        if !host_id
            .strip_prefix("urn:uuid:")
            .is_some_and(|id| Uuid::parse_str(id).is_ok())
        {
            tracing::error!("personal AI key store: the host name is damaged");
            return Err(Broken);
        }
        let file = folder.join("key.dat");
        if !file.is_file() {
            let new = STANDARD.encode(random::<32>()?);
            let kept = protect(&new).await.map_err(broken("protect"))?;
            write_new(&file, &kept).map_err(broken("write"))?;
        }
        let kept = std::fs::read_to_string(&file).map_err(broken("read"))?;
        let text = unprotect(&kept).await.map_err(broken("open"))?;
        let master: [u8; 32] = STANDARD
            .decode(text.trim())
            .ok()
            .and_then(|b| b.try_into().ok())
            .ok_or_else(|| {
                tracing::error!("personal AI key store: the key is damaged");
                Broken
            })?;
        Self::from(&master, host_id)
    }
}

/// What a sealed blob belongs to.
fn bound(user: Uuid, connection: Uuid) -> Aad<Vec<u8>> {
    let mut aad = b"kanban-craft ai connection v1 ".to_vec();
    aad.extend_from_slice(user.as_bytes());
    aad.extend_from_slice(connection.as_bytes());
    Aad::from(aad)
}

fn seal_with(key: &LessSafeKey, aad: Aad<Vec<u8>>, plain: &[u8]) -> Result<Vec<u8>, Broken> {
    let nonce: [u8; NONCE_LEN] = random()?;
    let mut data = plain.to_vec();
    key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), aad, &mut data)
        .map_err(|_| Broken)?;
    let mut out = nonce.to_vec();
    out.append(&mut data);
    Ok(out)
}

fn unseal_with(key: &LessSafeKey, aad: Aad<Vec<u8>>, sealed: &[u8]) -> Result<Vec<u8>, Broken> {
    let (nonce, data) = sealed.split_at_checked(NONCE_LEN).ok_or(Broken)?;
    let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| Broken)?;
    let mut data = data.to_vec();
    let plain = key
        .open_in_place(nonce, aad, &mut data)
        .map_err(|_| Broken)?;
    Ok(plain.to_vec())
}

const KEY_FILE: (&str, &str) = ("claude_api-", ".sealed");

/// What a sealed provider key belongs to: the row that names it.
fn bound_key(id: Uuid) -> Aad<Vec<u8>> {
    let mut aad = b"kanban-craft organization key v1 claude_api ".to_vec();
    aad.extend_from_slice(id.as_bytes());
    Aad::from(aad)
}

/// The keys, once they are there; made only when somebody connects.
#[derive(Clone, Copy)]
pub struct Open<'a>(&'a Keys);

impl Vault {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            folder: data_dir.join("ai"),
            keys: OnceCell::new(),
        }
    }

    pub async fn open(&self) -> Result<Open<'_>, Broken> {
        self.keys
            .get_or_try_init(|| Keys::load(&self.folder))
            .await
            .map(Open)
    }

    fn key_file(&self, id: Uuid) -> PathBuf {
        self.folder
            .join(format!("{}{id}{}", KEY_FILE.0, KEY_FILE.1))
    }

    /// Keeps the organization's provider key under a new name.
    pub async fn keep_key(&self, id: Uuid, key: &Secret) -> Result<(), Broken> {
        let keys = self.open().await?;
        let sealed = seal_with(&keys.0.organization, bound_key(id), key.expose().as_bytes())?;
        match write_new(&self.key_file(id), &STANDARD.encode(sealed)) {
            Ok(true) => Ok(()),
            Ok(false) => Err(Broken),
            Err(e) => {
                tracing::error!(error = %e, "the provider key could not be kept");
                Err(Broken)
            }
        }
    }

    /// The key with this name, if it is here and was sealed here.
    pub async fn key(&self, id: Uuid) -> Option<Secret> {
        let text = std::fs::read_to_string(self.key_file(id)).ok()?;
        let sealed = STANDARD.decode(text.trim()).ok()?;
        let keys = self.open().await.ok()?;
        let plain = unseal_with(&keys.0.organization, bound_key(id), &sealed).ok()?;
        String::from_utf8(plain).ok().map(Secret::new)
    }

    pub fn drop_key(&self, id: Uuid) {
        let file = self.key_file(id);
        if let Err(e) = std::fs::remove_file(&file) {
            tracing::error!(error = %e, "a provider key that isn't used any more is still in the data folder");
        }
    }

    /// Every one but `kept`.
    pub fn drop_keys(&self, kept: Option<Uuid>) {
        let files = std::fs::read_dir(&self.folder).into_iter().flatten();
        for f in files.flatten() {
            let id = f
                .file_name()
                .to_str()
                .and_then(|n| n.strip_prefix(KEY_FILE.0)?.strip_suffix(KEY_FILE.1))
                .and_then(|id| Uuid::parse_str(id).ok());
            if let Some(id) = id.filter(|id| Some(*id) != kept) {
                self.drop_key(id);
            }
        }
    }
}

impl Open<'_> {
    pub fn host_id(&self) -> &str {
        &self.0.host_id
    }

    /// Tells the same person at the provider again, without saying who it is.
    pub fn subject(&self, issuer: &str, subject: &str) -> [u8; 32] {
        let text = serde_json::json!([issuer, subject]).to_string();
        let tag = hmac::sign(&self.0.subject, text.as_bytes());
        tag.as_ref().try_into().expect("HMAC-SHA256 is 32 bytes")
    }

    pub fn seal(&self, user: Uuid, connection: Uuid, plain: &[u8]) -> Result<Vec<u8>, Broken> {
        seal_with(&self.0.seal, bound(user, connection), plain)
    }

    pub fn unseal(&self, user: Uuid, connection: Uuid, sealed: &[u8]) -> Result<Vec<u8>, Broken> {
        unseal_with(&self.0.seal, bound(user, connection), sealed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_organizations_key_is_kept_sealed_under_its_name() {
        let dir = std::env::temp_dir().join(format!("kanban-craft-vault-{}", Uuid::new_v4()));
        let vault = Vault::new(&dir);
        let (one, two) = (Uuid::new_v4(), Uuid::new_v4());
        let secret = Secret::new("sk-ant-api03-a-made-up-key".into());
        vault.keep_key(one, &secret).await.unwrap();
        // Never in place of another one.
        assert!(vault.keep_key(one, &secret).await.is_err());
        for f in std::fs::read_dir(dir.join("ai")).unwrap() {
            let text = std::fs::read(f.unwrap().path()).unwrap();
            assert!(!text.windows(10).any(|w| w == b"a-made-up-"));
        }
        // Started again: still there.
        let again = Vault::new(&dir);
        assert_eq!(again.key(one).await.unwrap().expose(), secret.expose());
        assert!(again.key(two).await.is_none());
        // Under another name it doesn't open.
        std::fs::copy(vault.key_file(one), vault.key_file(two)).unwrap();
        assert!(again.key(two).await.is_none());
        // The installation's own key was changed: it has to be entered again.
        std::fs::remove_file(dir.join("ai").join("key.dat")).unwrap();
        assert!(Vault::new(&dir).key(one).await.is_none());
        vault.drop_keys(Some(one));
        assert!(vault.key_file(one).is_file() && !vault.key_file(two).exists());
        vault.drop_keys(None);
        assert!(!vault.key_file(one).exists());
        assert!(dir.join("ai").join("host.txt").is_file());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn sealed_things_open_only_for_their_owner_and_row() {
        let dir = std::env::temp_dir().join(format!("kanban-craft-vault-{}", Uuid::new_v4()));
        let vault = Vault::new(&dir);
        let keys = vault.open().await.unwrap();
        let (alice, bob, row) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let sealed = keys.seal(alice, row, b"a token").unwrap();
        assert!(!sealed.windows(7).any(|w| w == b"a token"));
        assert_eq!(keys.unseal(alice, row, &sealed).unwrap(), b"a token");
        assert!(keys.unseal(bob, row, &sealed).is_err());
        assert!(keys.unseal(alice, Uuid::new_v4(), &sealed).is_err());
        let mut changed = sealed.clone();
        *changed.last_mut().unwrap() ^= 1;
        assert!(keys.unseal(alice, row, &changed).is_err());
        assert!(keys.unseal(alice, row, b"short").is_err());
        assert_ne!(sealed, keys.seal(alice, row, b"a token").unwrap());

        // Started again: the same key and the same name.
        let again = Vault::new(&dir);
        let later = again.open().await.unwrap();
        assert_eq!(later.unseal(alice, row, &sealed).unwrap(), b"a token");
        assert_eq!(later.host_id(), keys.host_id());
        assert_eq!(later.subject("i", "s"), keys.subject("i", "s"));
        assert_ne!(later.subject("i", "s"), keys.subject("i", "t"));
        // The key isn't readable in its file on Windows.
        #[cfg(windows)]
        assert!(
            std::fs::read_to_string(dir.join("ai").join("key.dat"))
                .unwrap()
                .len()
                > 100
        );
        // Another installation can't open it.
        let other = std::env::temp_dir().join(format!("kanban-craft-vault-{}", Uuid::new_v4()));
        let elsewhere = Vault::new(&other);
        assert!(elsewhere
            .open()
            .await
            .unwrap()
            .unseal(alice, row, &sealed)
            .is_err());
        for d in [dir, other] {
            std::fs::remove_dir_all(d).unwrap();
        }
    }
}
