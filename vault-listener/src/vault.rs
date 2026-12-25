//! The unlocked Bitwarden vault, through the `bw` CLI. The session key lives
//! only in this process's memory and reaches `bw` children through their
//! environment; it is never logged or written.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use std::collections::{HashMap, HashSet};
use std::process::Stdio;
use std::sync::RwLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use ap_client::CredentialData;
use secrecy::{ExposeSecret, SecretString};
use serde::de::{self, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use zeroize::Zeroizing;

use crate::envelope::{CreateEnvelope, custom_field};

/// Never expose serde's error message: it can echo numeric/unexpected values from hidden fields.
fn safe_json_err(e: &serde_json::Error) -> String {
    format!("unexpected bw JSON ({:?} at line {} column {})", e.classify(), e.line(), e.column())
}

const DEFAULT_REFRESH_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_REFRESH_ATTEMPTS: usize = 3;

#[cfg(test)]
async fn exec_output(mut cmd: Command) -> std::io::Result<std::process::Output> {
    for _ in 0..20 {
        match cmd.output().await {
            Err(e) if e.raw_os_error() == Some(26) => tokio::time::sleep(Duration::from_millis(5)).await,
            other => return other,
        }
    }
    cmd.output().await
}
#[cfg(not(test))]
async fn exec_output(mut cmd: Command) -> std::io::Result<std::process::Output> { cmd.output().await }

#[cfg(test)]
async fn exec_spawn(mut cmd: Command) -> std::io::Result<tokio::process::Child> {
    for _ in 0..20 {
        match cmd.spawn() {
            Err(e) if e.raw_os_error() == Some(26) => tokio::time::sleep(Duration::from_millis(5)).await,
            other => return other,
        }
    }
    cmd.spawn()
}
#[cfg(not(test))]
async fn exec_spawn(mut cmd: Command) -> std::io::Result<tokio::process::Child> { cmd.spawn() }

#[derive(Deserialize)]
struct BwUri {
    uri: Option<String>,
}

#[derive(Deserialize)]
struct BwLogin {
    username: Option<String>,
    password: Option<String>,
    totp: Option<String>,
    uris: Option<Vec<BwUri>>,
}

#[derive(Deserialize)]
struct BwField {
    name: Option<String>,
    value: Option<String>,
}

#[derive(Deserialize)]
struct BwItem {
    id: Option<String>,
    notes: Option<String>,
    login: Option<BwLogin>,
    fields: Option<Vec<BwField>>,
}

/// Only the requested fields of a `bw get item` document. A requested field
/// the item lacks is an error, so a command never runs with an empty secret.
///
/// aac carries only the five built-in slots, so `field:<name>` values travel
/// in `notes` as `{"fields":{"<name>":"<value>"},"notes":<notes or null>}`;
/// `pi-dish-vault run` unpacks that bundle into the requested variables.
pub fn credential_from_item(json: &[u8], fields: &[String], totp_code: Option<String>) -> Result<CredentialData, String> {
    let item: BwItem = serde_json::from_slice(json).map_err(|e| safe_json_err(&e))?;
    let login = item.login.unwrap_or(BwLogin { username: None, password: None, totp: None, uris: None });
    let has_totp = login.totp.is_some();
    let uri = login.uris.and_then(|uris| uris.into_iter().find_map(|entry| entry.uri));
    let mut credential = CredentialData {
        username: None,
        password: None,
        totp: None,
        uri: None,
        notes: None,
        credential_id: item.id,
        domain: None,
    };
    let mut custom = serde_json::Map::new();
    for field in fields {
        if let Some(name) = custom_field(field) {
            let matches: Vec<&BwField> = item.fields.iter().flatten().filter(|entry| entry.name.as_deref() == Some(name)).collect();
            let value = match matches.as_slice() {
                [] => return Err(format!("the item has no field {name:?}")),
                [entry] => entry.value.as_deref().filter(|value| !value.is_empty()).ok_or_else(|| format!("the item's field {name:?} is empty"))?,
                _ => return Err(format!("the item has several fields named {name:?}")),
            };
            custom.insert(name.to_string(), serde_json::Value::String(value.to_string()));
            continue;
        }
        let missing = match field.as_str() {
            "username" => { credential.username = login.username.clone(); credential.username.is_none() }
            "password" => { credential.password = login.password.clone().map(Zeroizing::new); credential.password.is_none() }
            "totp" => { credential.totp = if has_totp { totp_code.clone() } else { None }; credential.totp.is_none() }
            "uri" => { credential.uri = uri.clone(); credential.uri.is_none() }
            "notes" => { credential.notes = item.notes.clone(); credential.notes.is_none() }
            other => return Err(format!("unknown field {other}")),
        };
        if missing {
            return Err(format!("the item has no {field}"));
        }
    }
    if !custom.is_empty() {
        let bundle = serde_json::json!({ "fields": custom, "notes": credential.notes.take() });
        credential.notes = Some(bundle.to_string());
    }
    Ok(credential)
}

pub struct Vault {
    bw: String,
    /// Items in the Bitwarden folder with this name are invisible to agents.
    deny_folder: String,
    /// Items agents create land in the Bitwarden folder with this name.
    create_folder: String,
    session: RwLock<Option<SecretString>>,
    /// Account email from the last successful `bw status`.
    account: RwLock<Option<String>>,
    /// Non-secret metadata index built on unlock/sync/create, wiped on lock.
    index: RwLock<Option<Vec<IndexEntry>>>,
    /// Serializes index rebuilds without ever blocking `lock()`.
    refresh_lock: tokio::sync::Mutex<()>,
    /// Per-`bw` timeout applied only to index refresh calls (never prepare/release/totp).
    refresh_timeout: Duration,
    /// Bumped under `index` write lock on lock/unlock/create so stale refreshes never overwrite.
    generation: AtomicU64,
}

impl Vault {
    pub fn new(bw: String, deny_folder: String, create_folder: String, session: Option<SecretString>) -> Self {
        Self {
            bw,
            deny_folder,
            create_folder,
            session: RwLock::new(session),
            account: RwLock::new(None),
            index: RwLock::new(None),
            refresh_lock: tokio::sync::Mutex::new(()),
            refresh_timeout: DEFAULT_REFRESH_TIMEOUT,
            generation: AtomicU64::new(0),
        }
    }

    #[cfg(test)]
    pub fn with_refresh_timeout(mut self, timeout: Duration) -> Self {
        self.refresh_timeout = timeout;
        self
    }

    /// The account the last successful `status` reported; runs nothing.
    pub fn account(&self) -> Option<String> {
        self.account.read().ok().and_then(|guard| guard.clone())
    }

    pub fn create_folder(&self) -> &str {
        &self.create_folder
    }

    fn session(&self) -> Option<SecretString> {
        self.session.read().ok().and_then(|guard| guard.clone())
    }

    pub fn is_unlocked(&self) -> bool {
        self.session().is_some()
    }

    pub fn clear_index(&self) {
        if let Ok(mut guard) = self.index.write() {
            *guard = None;
        }
    }

    /// Clears the index and bumps generation under the index write lock so an
    /// in-flight refresh started before this invalidation cannot restore old data.
    fn invalidate_index(&self) {
        let mut guard = self.index.write().ok();
        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Some(slot) = guard.as_deref_mut() {
            *slot = None;
        }
    }

    pub fn lock(&self) {
        // Hold `index` write lock across generation bump and wipe (same lock order as refresh_index).
        let mut index_guard = self.index.write().ok();
        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut session_guard) = self.session.write() {
            *session_guard = None;
        }
        if let Some(guard) = index_guard.as_deref_mut() {
            *guard = None;
        }
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(&self.bw);
        command.args(args).env_remove("BW_SESSION").env_remove("BW_MASTER_PASSWORD").kill_on_drop(true);
        if let Some(session) = self.session() {
            command.env("BW_SESSION", session.expose_secret());
        }
        command
    }

    async fn run(&self, args: &[&str]) -> Result<Vec<u8>, String> {
        let output = exec_output(self.command(args)).await.map_err(|e| format!("could not run {}: {e}", self.bw))?;
        if output.status.success() {
            return Ok(output.stdout);
        }
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() { format!("bw {} failed", args.first().unwrap_or(&"")) } else { stderr })
    }

    async fn run_refresh_bw(&self, args: &[&str]) -> Result<Vec<u8>, String> {
        tokio::time::timeout(self.refresh_timeout, self.run(args))
            .await
            .map_err(|_| format!("bw {} timed out", args.first().unwrap_or(&"")))?
    }

    /// `bw <args>` with `input` on stdin, so secrets never appear in argv.
    async fn run_with_input(&self, args: &[&str], input: &[u8]) -> Result<Vec<u8>, String> {
        let mut cmd = self.command(args);
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = exec_spawn(cmd).await.map_err(|e| format!("could not run {}: {e}", self.bw))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(input).await.map_err(|e| format!("could not write to bw: {e}"))?;
        }
        let output = child.wait_with_output().await.map_err(|e| format!("could not run {}: {e}", self.bw))?;
        if output.status.success() {
            return Ok(output.stdout);
        }
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() { format!("bw {} failed", args.first().unwrap_or(&"")) } else { stderr })
    }

    /// `bw status` → (status, account email). Status is `unauthenticated`, `locked` or `unlocked`.
    /// Remembers the account for `account`. Each run rewrites the CLI's whole
    /// data.json, so call this on operator actions, never on a timer.
    pub async fn status(&self) -> (Option<String>, Option<String>) {
        let Ok(stdout) = self.run(&["status"]).await else { return (None, None) };
        let value: serde_json::Value = serde_json::from_slice(&stdout).unwrap_or_default();
        let account = value["userEmail"].as_str().map(String::from);
        if let Ok(mut guard) = self.account.write() {
            guard.clone_from(&account);
        }
        (value["status"].as_str().map(String::from), account)
    }

    pub async fn unlock(&self, password: SecretString) -> Result<(), String> {
        let mut cmd = Command::new(&self.bw);
        cmd.args(["unlock", "--passwordenv", "BW_MASTER_PASSWORD", "--raw"])
            .env_remove("BW_SESSION")
            .env("BW_MASTER_PASSWORD", password.expose_secret())
            .kill_on_drop(true);
        let output = exec_output(cmd).await.map_err(|e| format!("could not run {}: {e}", self.bw))?;
        drop(password);
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if stderr.is_empty() { "bw unlock failed".to_string() } else { stderr });
        }
        let key = Zeroizing::new(String::from_utf8_lossy(&output.stdout).trim().to_string());
        if key.is_empty() {
            return Err("bw unlock returned no session key".to_string());
        }
        {
            let mut index_guard = self.index.write().ok();
            self.generation.fetch_add(1, Ordering::SeqCst);
            if let Ok(mut session_guard) = self.session.write() {
                *session_guard = Some(SecretString::from(key.as_str()));
            }
            if let Some(guard) = index_guard.as_deref_mut() {
                *guard = None;
            }
        }
        if let Err(error) = self.refresh_index().await {
            tracing::warn!("index build after unlock failed: {error}");
        }
        Ok(())
    }

    pub async fn sync(&self) -> Result<(), String> {
        self.run(&["sync"]).await?;
        if let Err(error) = self.refresh_index().await {
            tracing::warn!("index build after sync failed: {error}");
        }
        Ok(())
    }

    /// Rebuilds the in-memory non-secret metadata index from `bw list folders`
    /// and `bw list items`. Serialized so an older slow build cannot overwrite a
    /// newer one; `lock()` never blocks on `refresh_lock` and takes `index` write
    /// lock around the generation bump so a locked vault can never keep an index.
    pub async fn refresh_index(&self) -> Result<(), String> {
        let serial = self.refresh_lock.lock().await;
        self.refresh_index_locked(&serial).await
    }

    async fn refresh_index_locked(&self, _serial: &tokio::sync::MutexGuard<'_, ()>) -> Result<(), String> {
        for _ in 0..MAX_REFRESH_ATTEMPTS {
            if !self.is_unlocked() {
                self.clear_index();
                return Err("the vault is locked".to_string());
            }
            let epoch = self.generation.load(Ordering::SeqCst);
            let built = async {
                let folders: Vec<BwFolder> = serde_json::from_slice(&self.run_refresh_bw(&["list", "folders"]).await?).map_err(|e| safe_json_err(&e))?;
                let listing = Zeroizing::new(self.run_refresh_bw(&["list", "items"]).await?);
                build_index(&listing, &folders, &self.deny_folder)
            }
            .await;
            let Ok(mut guard) = self.index.write() else {
                return Err("index unavailable".to_string());
            };
            match built {
                Ok(entries) if self.generation.load(Ordering::SeqCst) == epoch && self.is_unlocked() => {
                    *guard = Some(entries);
                    return Ok(());
                }
                Ok(_) if self.is_unlocked() => {
                    // Superseded while unlocked (e.g. create or re-unlock): drop stale build and retry.
                    *guard = None;
                }
                Ok(_) => {
                    *guard = None;
                    return Err("the vault is locked".to_string());
                }
                Err(error) => {
                    *guard = None;
                    return Err(error);
                }
            }
        }
        self.clear_index();
        Err("vault index refresh superseded".to_string())
    }

    async fn folders(&self) -> Result<Vec<BwFolder>, String> {
        serde_json::from_slice(&self.run(&["list", "folders"]).await?).map_err(|e| safe_json_err(&e))
    }

    /// Refuses a create before the operator is asked: a locked vault, or a
    /// visible item with the same name (names stay usable with `run --item`).
    pub async fn check_create(&self, name: &str) -> Result<(), String> {
        if !self.is_unlocked() {
            return Err("the vault is locked (the operator types `unlock` in the listener window)".to_string());
        }
        let found = self.search(name).await?;
        match found.results.iter().find(|entry| entry.name == name) {
            Some(existing) => Err(format!("an item named {name:?} already exists ({}); choose another name", existing.id)),
            None => Ok(()),
        }
    }

    /// After approval: a generated password, then a new login in the create
    /// folder (made on first use). The password reaches `bw` only on stdin.
    /// Clears any stale index immediately; the caller refreshes in the background.
    pub async fn create(&self, request: &CreateEnvelope) -> Result<String, String> {
        let folder = match self.folders().await?.into_iter().find(|folder| folder.name.as_deref() == Some(self.create_folder.as_str())) {
            Some(BwFolder { id: Some(id), .. }) => id,
            _ => {
                let body = STANDARD.encode(serde_json::json!({ "name": self.create_folder }).to_string());
                let created: BwFolder = serde_json::from_slice(&self.run_with_input(&["create", "folder"], body.as_bytes()).await?).map_err(|e| safe_json_err(&e))?;
                created.id.ok_or("bw created a folder without an id")?
            }
        };
        let length = request.length.to_string();
        let password = Zeroizing::new(String::from_utf8_lossy(&Zeroizing::new(self.run(&["generate", "-ulns", "--length", &length]).await?)).trim().to_string());
        if password.chars().count() != usize::from(request.length) {
            return Err("bw generate returned an unexpected password".to_string());
        }
        let document = Zeroizing::new(new_login(request, &folder, &password).to_string());
        let body = Zeroizing::new(STANDARD.encode(document.as_bytes()));
        let created: BwSummary = serde_json::from_slice(&Zeroizing::new(self.run_with_input(&["create", "item"], body.as_bytes()).await?)).map_err(|e| safe_json_err(&e))?;
        let id = created.id.ok_or_else(|| "bw created an item without an id".to_string())?;
        self.invalidate_index();
        Ok(id)
    }

    /// Runs `query_fn` against the in-memory index, coalescing concurrent on-demand builds.
    async fn with_index<T>(&self, query_fn: impl Fn(&[IndexEntry]) -> T) -> Result<T, OperatorSearchError> {
        if !self.is_unlocked() {
            return Err(OperatorSearchError::Locked);
        }
        if let Ok(guard) = self.index.read()
            && let Some(entries) = guard.as_ref()
        {
            return Ok(query_fn(entries));
        }
        let serial = self.refresh_lock.lock().await;
        if !self.is_unlocked() {
            return Err(OperatorSearchError::Locked);
        }
        if let Ok(guard) = self.index.read()
            && let Some(entries) = guard.as_ref()
        {
            return Ok(query_fn(entries));
        }
        self.refresh_index_locked(&serial).await.map_err(|error| {
            if !self.is_unlocked() { OperatorSearchError::Locked } else { OperatorSearchError::Failed(error) }
        })?;
        let guard = self.index.read().map_err(|_| OperatorSearchError::Failed("index unavailable".to_string()))?;
        if !self.is_unlocked() {
            return Err(OperatorSearchError::Locked);
        }
        let entries = guard.as_ref().ok_or_else(|| OperatorSearchError::Failed("vault index unavailable".to_string()))?;
        Ok(query_fn(entries))
    }

    /// Names, ids and URIs (never values or usernames) of items matching `query`,
    /// outside the deny folder. Always searches the redacted in-memory index
    /// (building it on demand) so agent probes never match usernames or notes.
    pub async fn search(&self, query: &str) -> Result<SearchResults, String> {
        self.with_index(|entries| search_index_agent(entries, query, SEARCH_LIMIT)).await.map_err(|err| match err {
            OperatorSearchError::Locked => "the vault is locked".to_string(),
            OperatorSearchError::Failed(msg) => msg,
        })
    }

    /// Operator-only search over the local bridge: includes `username` and
    /// non-hidden custom field values (type 0 text and type 2 boolean only).
    pub async fn operator_search(&self, query: &str) -> Result<OperatorSearchResults, OperatorSearchError> {
        self.with_index(|entries| search_index_operator(entries, query, SEARCH_LIMIT)).await
    }

    /// Looks an item up before asking the operator: its display name, folder,
    /// stored login URIs, and a refusal when it is missing, ambiguous, in the
    /// deny folder or lacks a requested field. The document stays in memory
    /// only until the request is answered.
    pub async fn prepare(&self, item: &str, fields: &[String]) -> Result<Prepared, Refusal> {
        if !self.is_unlocked() {
            return Err(Refusal::plain("the vault is locked (the operator types `unlock` in the listener window)"));
        }
        let document = Zeroizing::new(self.run(&["get", "item", item]).await.map_err(|error| lookup_refusal(item, error))?);
        let summary: BwSummary = serde_json::from_slice(&document).map_err(|e| Refusal::plain(safe_json_err(&e)))?;
        let folders = if summary.folder_id.as_deref().is_some_and(|id| !id.is_empty()) {
            self.folders().await.map_err(Refusal::plain)?
        } else {
            Vec::new()
        };
        prepare_summary(item, summary, &folders, &self.deny_folder, fields, document)
    }

    /// The requested fields of a prepared item, after approval.
    pub async fn release(&self, prepared: &Prepared, fields: &[String]) -> Result<CredentialData, String> {
        let totp = if fields.iter().any(|field| field == "totp") {
            self.run(&["get", "totp", &prepared.totp_id]).await.ok().map(|code| String::from_utf8_lossy(&code).trim().to_string())
        } else {
            None
        };
        credential_from_item(&prepared.document, fields, totp)
    }
}

/// The `bw create item` document for a new login (Bitwarden's item template, type 1).
fn new_login(request: &CreateEnvelope, folder_id: &str, password: &str) -> serde_json::Value {
    let uris: Vec<serde_json::Value> = request.uri.iter().map(|uri| serde_json::json!({ "match": null, "uri": uri })).collect();
    serde_json::json!({
        "organizationId": null,
        "collectionIds": null,
        "folderId": folder_id,
        "type": 1,
        "name": request.name,
        "notes": null,
        "favorite": false,
        "fields": [],
        "login": { "uris": uris, "username": request.username, "password": password, "totp": null },
        "reprompt": 0,
    })
}

/// Why a request was refused before approval: the listener window's line and
/// what the requester is told, which omits deny-folder items and their ids.
#[derive(Debug)]
pub struct Refusal {
    pub log: String,
    pub requester: String,
}

impl Refusal {
    pub fn plain(reason: impl Into<String>) -> Self {
        let reason = reason.into();
        Self { log: reason.clone(), requester: reason }
    }
}

fn no_item(item: &str) -> String {
    format!("no item {item:?}; find its id with `search`")
}

/// `bw get item` failures in requester terms; the ambiguity list may name deny-folder ids, so it is dropped.
fn lookup_refusal(item: &str, error: String) -> Refusal {
    if error.starts_with("Not found") {
        Refusal { log: error, requester: no_item(item) }
    } else if error.starts_with("More than one result") {
        Refusal { log: error, requester: format!("several items match {item:?}; request one by its id from `search`") }
    } else {
        Refusal::plain(error)
    }
}

/// The refusal for requested fields the item cannot supply, naming the ones it has.
fn missing_fields(name: &str, item: &BwSummary, fields: &[String]) -> Option<String> {
    let available = requestable_fields(item);
    let missing: Vec<&str> = fields.iter().filter(|field| !available.contains(field)).map(String::as_str).collect();
    if missing.is_empty() {
        return None;
    }
    let has = if available.is_empty() { "no requestable fields".to_string() } else { available.join(", ") };
    Some(format!("{name:?} has no {}; it has {has}", missing.join(", ")))
}

pub const SEARCH_LIMIT: usize = 100;
pub const MAX_ITEM_URIS: usize = 64;
const MAX_ITEM_ID_UTF16: usize = 128;
const MAX_FOLDER_ID_UTF16: usize = 128;
const MAX_FOLDER_NAME_UTF16: usize = 256;
const MAX_URI_CHARS: usize = 2048;
const MAX_USERNAME_CHARS: usize = 200;
const MAX_PREVIEW_FIELDS: usize = 16;
const MAX_PREVIEW_VALUE_CHARS: usize = 120;
const MAX_CUSTOM_NAME_CHARS: usize = 128;

pub struct Prepared {
    /// Bitwarden item id from `bw get item` when bridge-acceptable; `None` if
    /// absent or invalid (never falls back to the requester's query).
    pub item_id: Option<String>,
    /// Target passed to `bw get totp` on release (Bitwarden id, else lookup key).
    totp_id: String,
    pub name: String,
    pub folder: Option<String>,
    pub folder_id: Option<String>,
    pub uris: Vec<String>,
    document: Zeroizing<Vec<u8>>,
}

fn is_js_trim_char(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn is_c0_or_del(c: char) -> bool {
    matches!(c, '\u{0000}'..='\u{001f}' | '\u{007f}')
}

/// Returns `Some(s)` (preserving exact outer whitespace) only when pi-dish's
/// bridge `exactCleanString` would accept it: non-empty after trimming
/// whitespace/U+FEFF, at most `max_utf16` UTF-16 units, and free of C0/DEL.
fn bridge_text(s: &str, max_utf16: usize) -> Option<String> {
    if s.trim_matches(is_js_trim_char).is_empty()
        || s.encode_utf16().count() > max_utf16
        || s.chars().any(is_c0_or_del)
    {
        return None;
    }
    Some(s.to_string())
}

/// Stored login URIs for bridge origin matching: clean, non-blank, capped at [`MAX_ITEM_URIS`].
fn item_uris(summary: &BwSummary) -> Vec<String> {
    summary
        .login
        .as_ref()
        .and_then(|login| login.uris.as_ref())
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.uri.as_deref())
        .filter(|uri| !uri.chars().any(char::is_control))
        .map(|uri| uri.trim_matches(is_js_trim_char))
        .filter(|uri| !uri.is_empty() && uri.encode_utf16().count() <= MAX_URI_CHARS)
        .take(MAX_ITEM_URIS)
        .map(str::to_string)
        .collect()
}

fn prepare_summary(
    item: &str,
    summary: BwSummary,
    folders: &[BwFolder],
    deny_folder: &str,
    fields: &[String],
    document: Zeroizing<Vec<u8>>,
) -> Result<Prepared, Refusal> {
    let raw_folder_id = summary.folder_id.as_deref().filter(|id| !id.is_empty());
    let matched_folder = raw_folder_id.and_then(|fid| folders.iter().find(|entry| entry.id.as_deref() == Some(fid)));
    if matched_folder.and_then(|entry| entry.name.as_deref()) == Some(deny_folder) {
        // Search hides these items; the requester sees a missing item.
        return Err(Refusal { log: format!("the item is in the \"{deny_folder}\" folder"), requester: no_item(item) });
    }
    let folder_id = raw_folder_id.and_then(|id| bridge_text(id, MAX_FOLDER_ID_UTF16));
    let folder = matched_folder
        .and_then(|entry| entry.name.as_deref())
        .and_then(|name| bridge_text(name, MAX_FOLDER_NAME_UTF16));
    let name = summary.name.clone().unwrap_or_else(|| item.to_string());
    if let Some(error) = missing_fields(&name, &summary, fields) {
        return Err(Refusal::plain(error));
    }
    let uris = item_uris(&summary);
    let item_id = summary.id.as_deref().and_then(|id| bridge_text(id, MAX_ITEM_ID_UTF16));
    let totp_id = summary.id.filter(|id| !id.is_empty()).unwrap_or_else(|| item.to_string());
    Ok(Prepared { item_id, totp_id, name, folder, folder_id, uris, document })
}

#[derive(Deserialize)]
struct BwFolder {
    id: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BwSummary {
    id: Option<String>,
    name: Option<String>,
    folder_id: Option<String>,
    // Presence only: values are skipped, never copied out of the listing.
    notes: Option<IgnoredAny>,
    login: Option<BwLoginSummary>,
    fields: Option<Vec<BwFieldName>>,
}

#[derive(Deserialize)]
struct BwLoginSummary {
    username: Option<IgnoredAny>,
    password: Option<IgnoredAny>,
    totp: Option<IgnoredAny>,
    uris: Option<Vec<BwUri>>,
}

#[derive(Deserialize)]
struct BwFieldName {
    name: Option<String>,
    /// 0 text, 1 hidden, 2 boolean, 3 linked (no value of its own).
    #[serde(rename = "type")]
    kind: Option<u8>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct SearchEntry {
    pub id: String,
    pub name: String,
    pub kind: &'static str,
    pub uris: Vec<String>,
    /// The fields a request may name: built-ins the item has, then
    /// `field:<name>` for each custom field with a value of its own.
    pub fields: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct SearchResults {
    pub results: Vec<SearchEntry>,
    pub truncated: bool,
}

fn requestable_fields(item: &BwSummary) -> Vec<String> {
    let login = item.login.as_ref();
    let builtin = [
        ("username", login.is_some_and(|login| login.username.is_some())),
        ("password", login.is_some_and(|login| login.password.is_some())),
        ("totp", login.is_some_and(|login| login.totp.is_some())),
        ("uri", login.and_then(|login| login.uris.as_ref()).is_some_and(|uris| uris.iter().any(|uri| uri.uri.is_some()))),
        ("notes", item.notes.is_some()),
    ];
    let custom = item.fields.iter().flatten().filter(|field| field.kind != Some(3)).filter_map(|field| field.name.as_deref()).map(|name| format!("field:{name}"));
    builtin.into_iter().filter(|(_, present)| *present).map(|(name, _)| name.to_string()).chain(custom).collect()
}

#[derive(Debug, PartialEq, Eq)]
pub enum OperatorSearchError { Locked, Failed(String) }

macro_rules! ignore_non_matching_json {
    ($ret:expr, $($skip:ident),*) => {
        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str("any JSON value") }
        $(ignore_non_matching_json!(@m $skip, $ret);)*
    };
    (@m bool, $r:expr) => { fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> { Ok($r) } };
    (@m i64, $r:expr) => { fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> { Ok($r) } };
    (@m u64, $r:expr) => { fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> { Ok($r) } };
    (@m f64, $r:expr) => { fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> { Ok($r) } };
    (@m str, $r:expr) => { fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> { Ok($r) } };
    (@m unit, $r:expr) => {
        fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> { Ok($r) }
        fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> { Ok($r) }
    };
    (@m seq, $r:expr) => { fn visit_seq<A: SeqAccess<'de>>(self, mut s: A) -> Result<Self::Value, A::Error> { while s.next_element::<IgnoredAny>()?.is_some() {} Ok($r) } };
    (@m map, $r:expr) => { fn visit_map<A: MapAccess<'de>>(self, mut m: A) -> Result<Self::Value, A::Error> { while m.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {} Ok($r) } };
}

#[derive(Default)]
struct OptString(Option<String>);
impl<'de> Deserialize<'de> for OptString {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Option<String>;
            ignore_non_matching_json!(None, bool, i64, u64, f64, unit, seq, map);
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> { Ok(Some(v.to_owned())) }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> { Ok(Some(v)) }
        }
        d.deserialize_any(V).map(OptString)
    }
}

#[derive(Default)]
struct OptZString(Option<Zeroizing<String>>);
impl<'de> Deserialize<'de> for OptZString {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        OptString::deserialize(d).map(|OptString(s)| OptZString(s.map(Zeroizing::new)))
    }
}

#[derive(Default)]
struct OptU8(Option<u8>);
impl<'de> Deserialize<'de> for OptU8 {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Option<u8>;
            ignore_non_matching_json!(None, bool, f64, str, unit, seq, map);
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> { Ok(u8::try_from(v).ok()) }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> { Ok(u8::try_from(v).ok()) }
        }
        d.deserialize_any(V).map(OptU8)
    }
}

/// Streams a JSON object into `T` without buffering; non-object JSON yields `None`.
struct Lenient<T>(Option<T>);
impl<T> Default for Lenient<T> { fn default() -> Self { Self(None) } }
impl<'de, T: Deserialize<'de>> Deserialize<'de> for Lenient<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V<T>(std::marker::PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for V<T> {
            type Value = Option<T>;
            ignore_non_matching_json!(None, bool, i64, u64, f64, str, unit, seq);
            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                T::deserialize(de::value::MapAccessDeserializer::new(map)).map(Some)
            }
        }
        d.deserialize_any(V(std::marker::PhantomData)).map(Lenient)
    }
}

struct LenientSeq<T>(Vec<T>);
impl<T> Default for LenientSeq<T> { fn default() -> Self { Self(Vec::new()) } }
impl<'de, T: Deserialize<'de>> Deserialize<'de> for LenientSeq<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V<T>(std::marker::PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for V<T> {
            type Value = Vec<T>;
            ignore_non_matching_json!(Vec::new(), bool, i64, u64, f64, str, unit, map);
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let mut out = Vec::new();
                while let Some(Lenient(item)) = seq.next_element::<Lenient<T>>()? { if let Some(v) = item { out.push(v); } }
                Ok(out)
            }
        }
        d.deserialize_any(V(std::marker::PhantomData)).map(LenientSeq)
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct BwIndexUri { uri: OptString }

#[derive(Deserialize, Default)]
#[serde(default)]
struct BwIndexField {
    name: OptString,
    /// Zeroized on drop; retained ONLY when `kind` is 0 (text) or 2 (boolean).
    value: OptZString,
    /// 0 text, 1 hidden, 2 boolean, 3 linked. Any other value counts as hidden.
    #[serde(rename = "type")]
    kind: OptU8,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct BwIndexLogin {
    username: OptZString,
    password: Option<IgnoredAny>,
    totp: Option<IgnoredAny>,
    uris: LenientSeq<BwIndexUri>,
}

/// Three-state `folderId`: absent/null (`None`), a string id (`Valid`), or wrong JSON type (`Invalid` -> fail closed).
#[derive(Default)]
enum FolderIdField { #[default] None, Valid(String), Invalid }
impl<'de> Deserialize<'de> for FolderIdField {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = FolderIdField;
            ignore_non_matching_json!(FolderIdField::Invalid, bool, i64, u64, f64, seq, map);
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> { Ok(FolderIdField::None) }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> { Ok(FolderIdField::None) }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> { Ok(if v.is_empty() { FolderIdField::None } else { FolderIdField::Valid(v.to_owned()) }) }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> { Ok(if v.is_empty() { FolderIdField::None } else { FolderIdField::Valid(v) }) }
        }
        d.deserialize_any(V)
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct BwIndexItem {
    id: OptString,
    name: OptString,
    folder_id: FolderIdField,
    #[serde(rename = "type")]
    kind: OptU8,
    notes: Option<IgnoredAny>,
    login: Lenient<BwIndexLogin>,
    fields: LenientSeq<BwIndexField>,
}

struct IndexPreviewField { field: String, kind: &'static str, value: Zeroizing<String> }

struct IndexEntry {
    id: String, name: String, kind: &'static str, folder: Option<String>,
    uris: Vec<String>, fields: Vec<String>, username: Option<Zeroizing<String>>, preview_fields: Vec<IndexPreviewField>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct PreviewField { pub field: String, pub kind: &'static str, pub value: String }

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OperatorSearchEntry {
    pub id: String, pub name: String, pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    pub uris: Vec<String>, pub fields: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub preview_fields: Vec<PreviewField>,
}

#[derive(Debug, Serialize)]
pub struct OperatorSearchResults { pub results: Vec<OperatorSearchEntry>, pub truncated: bool }

fn clean_preview_text(raw: &str, max_chars: usize) -> Option<String> {
    let cleaned = raw.split(|c: char| c.is_control() || is_js_trim_char(c)).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() { return None; }
    if cleaned.chars().count() <= max_chars { Some(cleaned) } else { Some(format!("{}…", cleaned.chars().take(max_chars.saturating_sub(1)).collect::<String>())) }
}

fn index_preview_fields(raw_fields: &[BwIndexField]) -> Vec<IndexPreviewField> {
    let (mut counts, mut hidden) = (HashMap::<&str, usize>::new(), HashSet::<&str>::new());
    for field in raw_fields.iter().filter(|f| f.kind.0 != Some(3)) {
        if let Some(name) = field.name.0.as_deref() {
            *counts.entry(name).or_insert(0) += 1;
            if !matches!(field.kind.0, Some(0 | 2)) { hidden.insert(name); }
        }
    }
    raw_fields
        .iter()
        .filter_map(|field| {
            let kind = match field.kind.0 { Some(0) => "text", Some(2) => "boolean", _ => return None };
            let name = field.name.0.as_deref()?;
            if name.is_empty() || name.chars().count() > MAX_CUSTOM_NAME_CHARS || name.chars().any(char::is_control) || hidden.contains(name) || counts.get(name).copied() != Some(1) {
                return None;
            }
            let value = clean_preview_text(field.value.0.as_deref()?, MAX_PREVIEW_VALUE_CHARS)?;
            Some(IndexPreviewField { field: format!("field:{name}"), kind, value: Zeroizing::new(value) })
        })
        .take(MAX_PREVIEW_FIELDS)
        .collect()
}

/// Builds the non-secret metadata index from `bw list items` + `bw list folders`,
/// omitting every item in any `deny_folder` or an unknown folder id, and never
/// retaining passwords, TOTP seeds, notes, or hidden/unknown custom field values.
fn build_index(json: &[u8], folders: &[BwFolder], deny_folder: &str) -> Result<Vec<IndexEntry>, String> {
    let denied_ids: HashSet<&str> = folders.iter().filter(|f| f.name.as_deref() == Some(deny_folder)).filter_map(|f| f.id.as_deref().filter(|id| !id.is_empty())).collect();
    let known_ids: HashSet<&str> = folders.iter().filter_map(|f| f.id.as_deref().filter(|id| !id.is_empty())).collect();
    let folder_names: HashMap<&str, String> = folders
        .iter()
        .filter_map(|f| Some((f.id.as_deref().filter(|id| !id.is_empty())?, bridge_text(f.name.as_deref()?, MAX_FOLDER_NAME_UTF16)?)))
        .collect();
    let raw_items: Vec<Lenient<BwIndexItem>> = serde_json::from_slice(json).map_err(|e| safe_json_err(&e))?;
    Ok(raw_items
        .into_iter()
        .filter_map(|Lenient(item)| item)
        .filter(|item| match &item.folder_id {
            FolderIdField::None => true,
            FolderIdField::Valid(fid) => known_ids.contains(fid.as_str()) && !denied_ids.contains(fid.as_str()),
            FolderIdField::Invalid => false,
        })
        .filter_map(|item| {
            let id = item.id.0.filter(|id| !id.is_empty())?;
            let login = item.login.0.as_ref();
            let builtin = [
                ("username", login.is_some_and(|l| l.username.0.is_some())),
                ("password", login.is_some_and(|l| l.password.is_some())),
                ("totp", login.is_some_and(|l| l.totp.is_some())),
                ("uri", login.is_some_and(|l| l.uris.0.iter().any(|u| u.uri.0.is_some()))),
                ("notes", item.notes.is_some()),
            ];
            let custom = item.fields.0.iter().filter(|f| f.kind.0 != Some(3)).filter_map(|f| f.name.0.as_deref()).map(|n| format!("field:{n}"));
            let fields = builtin.into_iter().filter(|(_, ok)| *ok).map(|(n, _)| n.to_string()).chain(custom).collect();
            let preview_fields = index_preview_fields(&item.fields.0);
            let folder = match &item.folder_id { FolderIdField::Valid(fid) => folder_names.get(fid.as_str()).cloned(), _ => None };
            let kind = match item.kind.0 { Some(1) => "login", Some(2) => "note", Some(3) => "card", Some(4) => "identity", _ => "other" };
            let username = login.and_then(|l| l.username.0.as_deref()).and_then(|u| clean_preview_text(u, MAX_USERNAME_CHARS)).map(Zeroizing::new);
            let uris = item.login.0.map(|l| l.uris.0).unwrap_or_default().into_iter().filter_map(|u| u.uri.0)
                .filter(|u| !u.chars().any(char::is_control)).map(|u| u.trim_matches(is_js_trim_char).to_string())
                .filter(|u| !u.is_empty() && u.encode_utf16().count() <= MAX_URI_CHARS).take(MAX_ITEM_URIS).collect();
            Some(IndexEntry { id, name: item.name.0.unwrap_or_default(), kind, folder, uris, fields, username, preview_fields })
        })
        .collect())
}

fn entry_matches(entry: &IndexEntry, terms: &[String], operator: bool) -> bool {
    terms.iter().all(|term| {
        entry.name.to_lowercase().contains(term)
            || (term.len() >= 8 && entry.id.to_lowercase().starts_with(term))
            || entry.uris.iter().any(|u| u.to_lowercase().contains(term))
            || entry.fields.iter().any(|f| f.starts_with("field:") && f.to_lowercase().contains(term))
            || (operator
                && (entry.username.as_deref().is_some_and(|u| u.to_lowercase().contains(term))
                    || entry.folder.as_deref().is_some_and(|f| f.to_lowercase().contains(term))
                    || entry.preview_fields.iter().any(|pf| pf.value.to_lowercase().contains(term))))
    })
}

fn search_index<'a>(entries: &'a [IndexEntry], query: &str, limit: usize, operator: bool) -> (Vec<&'a IndexEntry>, bool) {
    let full = query.trim().to_lowercase();
    let terms: Vec<String> = full.split_whitespace().map(str::to_string).collect();
    let rank = |e: &IndexEntry| -> u8 {
        if full.is_empty() { return 4; }
        let name = e.name.to_lowercase();
        if name == full { 0 } else if name.starts_with(&full) { 1 } else if name.contains(&full) { 2 } else if operator && e.username.as_deref().is_some_and(|u| u.to_lowercase().contains(&full)) { 3 } else { 4 }
    };
    let mut matched: Vec<&IndexEntry> = entries.iter().filter(|e| terms.is_empty() || entry_matches(e, &terms, operator)).collect();
    matched.sort_by(|a, b| {
        rank(a)
            .cmp(&rank(b))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| if operator { a.username.as_deref().map(|s| s.to_lowercase()).cmp(&b.username.as_deref().map(|s| s.to_lowercase())) } else { std::cmp::Ordering::Equal })
            .then_with(|| a.id.cmp(&b.id))
    });
    let truncated = matched.len() > limit;
    matched.truncate(limit);
    (matched, truncated)
}

fn search_index_agent(entries: &[IndexEntry], query: &str, limit: usize) -> SearchResults {
    let (matched, truncated) = search_index(entries, query, limit, false);
    let results = matched.into_iter().map(|e| SearchEntry { id: e.id.clone(), name: e.name.clone(), kind: e.kind, uris: e.uris.clone(), fields: e.fields.clone() }).collect();
    SearchResults { results, truncated }
}

fn search_index_operator(entries: &[IndexEntry], query: &str, limit: usize) -> OperatorSearchResults {
    let (matched, truncated) = search_index(entries, query, limit, true);
    let results = matched
        .into_iter()
        .map(|e| OperatorSearchEntry {
            id: e.id.clone(),
            name: e.name.clone(),
            kind: e.kind,
            folder: e.folder.clone(),
            uris: e.uris.clone(),
            fields: e.fields.clone(),
            username: e.username.as_deref().cloned(),
            preview_fields: e.preview_fields.iter().map(|pf| PreviewField { field: pf.field.clone(), kind: pf.kind, value: (*pf.value).clone() }).collect(),
        })
        .collect();
    OperatorSearchResults { results, truncated }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ITEM: &str = r#"{"id":"0f1","name":"github.com","notes":"recovery codes",
      "login":{"username":"me","password":"hunter2","totp":"otpauth://seed","uris":[{"uri":null},{"uri":"https://github.com"}]}}"#;

    fn fields(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| (*name).to_string()).collect()
    }

    #[test]
    fn only_requested_fields_are_released() {
        let credential = credential_from_item(ITEM.as_bytes(), &fields(&["password"]), None).expect("password present");
        assert_eq!(credential.password.as_deref().map(String::as_str), Some("hunter2"));
        assert_eq!(credential.username, None);
        assert_eq!(credential.notes, None);
        assert_eq!(credential.totp, None);
        assert_eq!(credential.credential_id.as_deref(), Some("0f1"));
    }

    #[test]
    fn totp_is_the_current_code_never_the_seed() {
        let credential = credential_from_item(ITEM.as_bytes(), &fields(&["totp", "uri", "notes"]), Some("123456".to_string())).expect("fields present");
        assert_eq!(credential.totp.as_deref(), Some("123456"));
        assert_eq!(credential.uri.as_deref(), Some("https://github.com"));
        assert_eq!(credential.notes.as_deref(), Some("recovery codes"));
        assert!(credential_from_item(ITEM.as_bytes(), &fields(&["totp"]), None).is_err());
    }

    #[test]
    fn a_missing_field_refuses_the_release() {
        let note = r#"{"id":"n1","notes":"API_KEY=abc","login":null}"#;
        assert!(credential_from_item(note.as_bytes(), &fields(&["password"]), None).is_err());
        let credential = credential_from_item(note.as_bytes(), &fields(&["notes"]), None).expect("secure note body");
        assert_eq!(credential.notes.as_deref(), Some("API_KEY=abc"));
        assert!(credential_from_item(b"not json", &fields(&["notes"]), None).is_err());
    }

    #[test]
    fn custom_fields_travel_as_a_bundle_in_notes() {
        let note = r#"{"id":"n1","notes":"body","login":null,"fields":[
          {"name":"api-key","value":"sk-1","type":1},{"name":"region","value":"us","type":0},
          {"name":"dup","value":"a","type":0},{"name":"dup","value":"b","type":0},{"name":"blank","value":"","type":1}]}"#;
        let only = credential_from_item(note.as_bytes(), &fields(&["field:api-key"]), None).expect("hidden field present");
        let bundle: serde_json::Value = serde_json::from_str(only.notes.as_deref().expect("bundle")).expect("bundle JSON");
        assert_eq!(bundle, serde_json::json!({ "fields": { "api-key": "sk-1" }, "notes": null }));
        let both = credential_from_item(note.as_bytes(), &fields(&["notes", "field:api-key", "field:region"]), None).expect("present");
        let bundle: serde_json::Value = serde_json::from_str(both.notes.as_deref().expect("bundle")).expect("bundle JSON");
        assert_eq!(bundle, serde_json::json!({ "fields": { "api-key": "sk-1", "region": "us" }, "notes": "body" }));
        for refused in ["field:missing", "field:dup", "field:blank"] {
            assert!(credential_from_item(note.as_bytes(), &fields(&[refused]), None).is_err(), "{refused}");
        }
    }

    #[test]
    fn search_lists_metadata_only_and_hides_the_deny_folder() {
        let folders: Vec<BwFolder> = serde_json::from_str(r#"[{"id":"private","name":"no-agents"},{"id":"work","name":"Work"}]"#).expect("folders");
        let listing = r#"[
          {"id":"a","name":"github.com","type":1,"folderId":null,"login":{"username":"me","password":"hunter2","uris":[{"uri":"https://github.com"}]}},
          {"id":"b","name":"bank","type":1,"folderId":"private","login":{"password":"pin"}},
          {"id":"c","name":"api keys","type":2,"folderId":"work","notes":"KEY=1",
           "fields":[{"name":"api-key","value":"sk-secret","type":1},{"name":"linked","value":null,"type":3}]},
          {"name":"no id","type":1}
        ]"#;
        let entries = build_index(listing.as_bytes(), &folders, "no-agents").expect("valid listing");
        let found = search_index_agent(&entries, "", 10);
        assert_eq!(found.results.iter().map(|entry| entry.id.as_str()).collect::<Vec<_>>(), vec!["c", "a"]);
        assert_eq!(found.results[1].uris, vec!["https://github.com"]);
        assert_eq!(found.results[0].kind, "note");
        assert_eq!(found.results[1].fields, vec!["username", "password", "uri"]);
        assert_eq!(found.results[0].fields, vec!["notes", "field:api-key"]);
        let text = serde_json::to_string(&found.results).expect("serializable");
        assert!(!text.contains("hunter2") && !text.contains("KEY=1") && !text.contains("\"me\"") && !text.contains("sk-secret"));
        let all = build_index(listing.as_bytes(), &folders, "other").expect("valid listing");
        let capped = search_index_agent(&all, "", 2);
        assert_eq!(capped.results.len(), 2);
        assert!(capped.truncated);
    }

    #[test]
    fn missing_fields_are_named_beside_the_available_ones() {
        let note: BwSummary = serde_json::from_str(r#"{"id":"n1","name":"huggingface-read","type":2,"login":null,
          "fields":[{"name":"key","value":"hf_secret","type":1}]}"#).expect("summary");
        assert_eq!(missing_fields("huggingface-read", &note, &fields(&["field:key"])), None);
        assert_eq!(
            missing_fields("huggingface-read", &note, &fields(&["password", "field:key", "field:token"])).as_deref(),
            Some(r#""huggingface-read" has no password, field:token; it has field:key"#),
        );
        let empty: BwSummary = serde_json::from_str(r#"{"id":"e","name":"empty","type":2}"#).expect("summary");
        assert_eq!(missing_fields("empty", &empty, &fields(&["notes"])).as_deref(), Some(r#""empty" has no notes; it has no requestable fields"#));
    }

    #[test]
    fn lookup_failures_hide_ids_from_the_requester() {
        assert_eq!(lookup_refusal("hf", "Not found.".to_string()).requester, r#"no item "hf"; find its id with `search`"#);
        let ambiguous = lookup_refusal("hf", "More than one result was found. Try getting a specific object by `id` instead. The following objects were found:\nsecret-id".to_string());
        assert!(ambiguous.log.contains("secret-id") && !ambiguous.requester.contains("secret-id"));
    }

    #[test]
    fn a_new_login_holds_only_what_was_asked_for() {
        let request = CreateEnvelope {
            name: "grafana".to_string(), username: None, uri: Some("https://g.lan".to_string()),
            length: 32, reason: None, session: None, timeout_sec: 60,
        };
        let item = new_login(&request, "f1", "pw");
        assert_eq!(item["folderId"], "f1");
        assert_eq!(item["type"], 1);
        assert_eq!(item["login"], serde_json::json!({ "uris": [{ "match": null, "uri": "https://g.lan" }], "username": null, "password": "pw", "totp": null }));
    }

    #[tokio::test]
    async fn create_makes_the_folder_once_and_passes_the_password_only_on_stdin() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-create-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let bw = dir.join("bw");
        // `list folders` lists the create folder once `folder` exists; `create` logs its decoded stdin.
        std::fs::write(&bw, r#"#!/bin/sh
dir=$(dirname "$0")
echo "$*" >> "$dir/argv"
case "$1 $2" in
  "list folders") if [ -e "$dir/folder" ]; then echo '[{"id":"f1","name":"agent-created"}]'; else echo '[]'; fi ;;
  "create folder") base64 -d >> "$dir/stdin"; echo >> "$dir/stdin"; touch "$dir/folder"; echo '{"id":"f1","name":"agent-created"}' ;;
  "generate -ulns") printf 'Zq7#Zq7#Zq7#Zq7#Zq7#Zq7#Zq7#Zq7#\n' ;;
  "create item") base64 -d >> "$dir/stdin"; echo >> "$dir/stdin"; echo '{"id":"new-item","name":"grafana"}' ;;
  *) exit 1 ;;
esac
"#).expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        let vault = Vault::new(bw.to_string_lossy().into_owned(), "no-agents".to_string(), "agent-created".to_string(), Some(SecretString::from("key")));
        let request = CreateEnvelope {
            name: "grafana".to_string(), username: Some("admin".to_string()), uri: None,
            length: 32, reason: None, session: None, timeout_sec: 60,
        };
        assert_eq!(vault.create(&request).await.as_deref(), Ok("new-item"));
        assert_eq!(vault.create(&request).await.as_deref(), Ok("new-item"));
        let argv = std::fs::read_to_string(dir.join("argv")).expect("argv log");
        assert_eq!(argv.matches("create folder").count(), 1, "{argv}");
        assert!(!argv.contains("Zq7#"), "the password never reaches argv");
        let items: Vec<serde_json::Value> = std::fs::read_to_string(dir.join("stdin")).expect("stdin log").lines()
            .map(|line| serde_json::from_str(line).expect("JSON document")).filter(|value: &serde_json::Value| value["type"] == 1).collect();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["folderId"], "f1");
        assert_eq!(items[0]["login"]["username"], "admin");
        assert_eq!(items[0]["login"]["password"], "Zq7#Zq7#Zq7#Zq7#Zq7#Zq7#Zq7#Zq7#");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn prepared_maps_folder_id_name_and_capped_uris_from_summary() {
        let folders: Vec<BwFolder> = serde_json::from_str(
            r#"[
              {"id":null,"name":"No Folder"},
              {"id":"f-cu","name":"cu-sandbox"},
              {"id":"f-spaced","name":" exact-spaces "},
              {"id":"f-deny","name":"no-agents"}
            ]"#,
        )
        .expect("folders JSON");

        // Folder resolved, URIs cleaned (null/blank/control skipped, outer spaces trimmed).
        let raw = r#"{
          "id":"item-uuid-1",
          "name":"Acme Portal",
          "folderId":"f-cu",
          "type":1,
          "login":{
            "username":"alice",
            "password":"secret",
            "uris":[
              {"uri":null},
              {"uri":""},
              {"uri":"   "},
              {"uri":"\uFEFF"},
              {"uri":" \uFEFF "},
              {"uri":"https://bad.example/\n"},
              {"uri":"https://bad.example/a\nb"},
              {"uri":"\uFEFF  https://portal.acme.com/login  \uFEFF"},
              {"uri":"https://status.acme.com"}
            ]
          }
        }"#;
        let summary: BwSummary = serde_json::from_str(raw).expect("summary JSON");
        let prepared = prepare_summary("Acme Portal", summary, &folders, "no-agents", &fields(&["username", "password"]), Zeroizing::new(raw.as_bytes().to_vec()))
            .expect("prepared");
        assert_eq!(prepared.item_id.as_deref(), Some("item-uuid-1"));
        assert_eq!(prepared.name, "Acme Portal");
        assert_eq!(prepared.folder_id.as_deref(), Some("f-cu"));
        assert_eq!(prepared.folder.as_deref(), Some("cu-sandbox"));
        assert_eq!(prepared.uris, vec!["https://portal.acme.com/login", "https://status.acme.com"]);

        // Exact untrimmed folder name is preserved.
        let spaced: BwSummary = serde_json::from_str(r#"{"id":"i2","name":"Spaced","folderId":"f-spaced","type":2,"notes":"x"}"#).expect("summary");
        let prepared_spaced = prepare_summary("i2", spaced, &folders, "no-agents", &fields(&["notes"]), Zeroizing::new(Vec::new())).expect("prepared");
        assert_eq!(prepared_spaced.folder_id.as_deref(), Some("f-spaced"));
        assert_eq!(prepared_spaced.folder.as_deref(), Some(" exact-spaces "));
        assert!(prepared_spaced.uris.is_empty());

        // Unknown folderId keeps folder_id and sets folder to None.
        let unknown_folder: BwSummary = serde_json::from_str(r#"{"id":"i3","name":"Orphan","folderId":"f-missing","type":2,"notes":"x"}"#).expect("summary");
        let prepared_orphan = prepare_summary("i3", unknown_folder, &folders, "no-agents", &fields(&["notes"]), Zeroizing::new(Vec::new())).expect("prepared");
        assert_eq!(prepared_orphan.folder_id.as_deref(), Some("f-missing"));
        assert_eq!(prepared_orphan.folder, None);

        // No folder -> both None.
        let no_folder: BwSummary = serde_json::from_str(r#"{"id":"i4","name":"Plain","folderId":null,"type":2,"notes":"x"}"#).expect("summary");
        let prepared_plain = prepare_summary("i4", no_folder, &folders, "no-agents", &fields(&["notes"]), Zeroizing::new(Vec::new())).expect("prepared");
        assert_eq!(prepared_plain.folder_id, None);
        assert_eq!(prepared_plain.folder, None);

        // Deny folder is refused and hides the folder from the requester.
        let denied: BwSummary = serde_json::from_str(r#"{"id":"i5","name":"Bank","folderId":"f-deny","type":1,"login":{"password":"pin"}}"#).expect("summary");
        let refusal = prepare_summary("Bank", denied, &folders, "no-agents", &fields(&["password"]), Zeroizing::new(Vec::new()))
            .err()
            .expect("denied folder refused");
        assert!(refusal.log.contains("no-agents"));
        assert!(!refusal.requester.contains("no-agents"));

        // URIs are capped at MAX_ITEM_URIS (64).
        let many_uris: Vec<serde_json::Value> = (0..70).map(|i| serde_json::json!({ "uri": format!("https://site-{i}.example/login") })).collect();
        let capped_json = serde_json::json!({
            "id": "i6",
            "name": "Many URIs",
            "type": 1,
            "login": { "password": "pw", "uris": many_uris }
        });
        let capped_summary: BwSummary = serde_json::from_value(capped_json).expect("summary");
        let prepared_capped = prepare_summary("i6", capped_summary, &folders, "no-agents", &fields(&["password"]), Zeroizing::new(Vec::new())).expect("prepared");
        assert_eq!(prepared_capped.uris.len(), MAX_ITEM_URIS);
        assert_eq!(prepared_capped.uris.first().map(String::as_str), Some("https://site-0.example/login"));
        assert_eq!(prepared_capped.uris.last().map(String::as_str), Some("https://site-63.example/login"));
    }

    #[test]
    fn prepare_summary_drops_non_bridge_folder_values_while_keeping_valid_folder_id() {
        let long_name = "a".repeat(300);
        let wide_name = "😀".repeat(129); // 258 UTF-16 code units > 256
        let long_folder_id = "f".repeat(129);
        let folders = vec![
            BwFolder { id: Some("f-long".to_string()), name: Some(long_name) },
            BwFolder { id: Some("f-tab".to_string()), name: Some("cu\tsandbox".to_string()) },
            BwFolder { id: Some("f-del".to_string()), name: Some("cu\x7fsandbox".to_string()) },
            BwFolder { id: Some("f-bom".to_string()), name: Some(" \u{feff} ".to_string()) },
            BwFolder { id: Some("f-wide".to_string()), name: Some(wide_name) },
            BwFolder { id: Some(long_folder_id.clone()), name: Some("cu-sandbox".to_string()) },
        ];

        for fid in ["f-long", "f-tab", "f-del", "f-bom", "f-wide"] {
            let summary: BwSummary = serde_json::from_value(serde_json::json!({
                "id": "item-1",
                "name": "Acme",
                "folderId": fid,
                "type": 2,
                "notes": "x",
            }))
            .expect("summary");
            let prepared = prepare_summary("Acme", summary, &folders, "no-agents", &fields(&["notes"]), Zeroizing::new(Vec::new())).expect("prepared");
            assert_eq!(prepared.folder_id.as_deref(), Some(fid), "folder_id kept for {fid}");
            assert_eq!(prepared.folder, None, "folder dropped for {fid}");
        }

        let overlong_id_summary: BwSummary = serde_json::from_value(serde_json::json!({
            "id": "item-1",
            "name": "Acme",
            "folderId": long_folder_id,
            "type": 2,
            "notes": "x",
        }))
        .expect("summary");
        let prepared = prepare_summary("Acme", overlong_id_summary, &folders, "no-agents", &fields(&["notes"]), Zeroizing::new(Vec::new())).expect("prepared");
        assert_eq!(prepared.folder_id, None);
        assert_eq!(prepared.folder.as_deref(), Some("cu-sandbox"));
    }

    #[test]
    fn prepare_summary_item_id_comes_only_from_summary_id() {
        let missing_id: BwSummary = serde_json::from_str(r#"{"name":"Acme","type":2,"notes":"x"}"#).expect("summary");
        let prepared = prepare_summary("requester-query-item", missing_id, &[], "no-agents", &fields(&["notes"]), Zeroizing::new(Vec::new())).expect("prepared");
        assert_eq!(prepared.item_id, None);
        assert_eq!(prepared.totp_id, "requester-query-item");

        for bad_id in ["", "   ", "\u{feff}", "bad\tid", &"x".repeat(129)] {
            let summary: BwSummary = serde_json::from_value(serde_json::json!({
                "id": bad_id,
                "name": "Acme",
                "type": 2,
                "notes": "x",
            }))
            .expect("summary");
            let prepared = prepare_summary("requester-query-item", summary, &[], "no-agents", &fields(&["notes"]), Zeroizing::new(Vec::new())).expect("prepared");
            assert_eq!(prepared.item_id, None, "expected None item_id for {bad_id:?}");
        }
    }

    #[tokio::test]
    async fn prepare_resolves_folder_via_bw_and_skips_folders_when_unfoldered() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-prepare-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let bw = dir.join("bw");
        let foldered = r#"{"id":"item-1","name":"Acme","folderId":"f-cu","type":1,"login":{"password":"pw","uris":[{"uri":"https://portal.acme.com/login"}]}}"#;
        let unfoldered = r#"{"id":"item-2","name":"Note","folderId":null,"type":2,"notes":"hi"}"#;
        std::fs::write(
            &bw,
            format!(
                "#!/bin/sh\ndir=$(dirname \"$0\")\necho \"$*\" >> \"$dir/argv\"\ncase \"$1 $2 $3\" in\n  'list folders '*) echo '[{{\"id\":\"f-cu\",\"name\":\"cu-sandbox\"}}]' ;;\n  'get item item-1') echo '{foldered}' ;;\n  'get item item-2') echo '{unfoldered}' ;;\n  *) exit 1 ;;\nesac\n"
            ),
        )
        .expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        let vault = Vault::new(bw.to_string_lossy().into_owned(), "no-agents".to_string(), "agent-created".to_string(), Some(SecretString::from("key")));

        let p1 = vault.prepare("item-1", &fields(&["password"])).await.expect("foldered item");
        assert_eq!(p1.item_id.as_deref(), Some("item-1"));
        assert_eq!(p1.folder_id.as_deref(), Some("f-cu"));
        assert_eq!(p1.folder.as_deref(), Some("cu-sandbox"));
        assert_eq!(p1.uris, vec!["https://portal.acme.com/login"]);

        let p2 = vault.prepare("item-2", &fields(&["notes"])).await.expect("unfoldered item");
        assert_eq!(p2.item_id.as_deref(), Some("item-2"));
        assert_eq!(p2.folder_id, None);
        assert_eq!(p2.folder, None);
        assert!(p2.uris.is_empty());

        let argv = std::fs::read_to_string(dir.join("argv")).expect("argv log");
        assert_eq!(argv.matches("list folders").count(), 1, "{argv}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn metadata_index_keeps_non_hidden_fields_only_and_excludes_deny_folder_and_secrets() {
        let long_user = format!("{}@example.com", "a".repeat(220));
        let long_val = "v".repeat(150);
        let folders: Vec<BwFolder> = serde_json::from_str(r#"[{"id":"f-deny","name":"no-agents"},{"id":"f-work","name":"Work"}]"#).expect("folders");
        let listing = serde_json::json!([
            {
                "id": "g-personal", "name": "accounts.google.com", "type": 1, "folderId": null,
                "notes": "SUPER_SECRET_NOTE",
                "login": { "username": "alice.personal@gmail.com", "password": "PW_PERSONAL", "totp": "otpauth://SEED1", "uris": [{ "uri": "https://accounts.google.com" }] },
                "fields": [
                    { "name": "env", "value": "personal\nline2", "type": 0 },
                    { "name": "api_secret", "value": "HIDDEN_VAL_1", "type": 1 },
                    { "name": "mfa_enabled", "value": "true", "type": 2 },
                    { "name": "linked_field", "value": "LINKED_VAL", "type": 3 },
                    { "name": "future_secret", "value": "UNKNOWN_TYPE_VAL", "type": 9 },
                    { "name": "untyped_secret", "value": "UNTYPED_VAL" },
                    { "name": "ambig", "value": "text-side", "type": 0 },
                    { "name": "ambig", "value": "HIDDEN_SIDE", "type": 1 },
                    { "name": "capped", "value": long_val, "type": 0 }
                ]
            },
            {
                "id": "g-work", "name": "accounts.google.com", "type": 1, "folderId": "f-work",
                "login": { "username": long_user, "password": "PW_WORK", "uris": [{ "uri": "https://accounts.google.com" }] }
            },
            {
                "id": "bank-1", "name": "Bank Login", "type": 1, "folderId": "f-deny",
                "login": { "username": "denied@bank.example", "password": "PIN" }
            }
        ]);
        let entries = build_index(&serde_json::to_vec(&listing).expect("json"), &folders, "no-agents").expect("index");
        assert_eq!(entries.len(), 2, "no-agents folder excluded");

        // Operator search sees username, folder, and type 0/2 preview fields (length-capped) — never secrets.
        let op = search_index_operator(&entries, "google", 10);
        assert_eq!(op.results.len(), 2);
        let op_json = serde_json::to_string(&op).expect("json");
        for forbidden in ["PW_PERSONAL", "PW_WORK", "SEED1", "SUPER_SECRET_NOTE", "HIDDEN_VAL_1", "LINKED_VAL", "UNKNOWN_TYPE_VAL", "UNTYPED_VAL", "HIDDEN_SIDE", "denied@bank.example", "Bank Login"] {
            assert!(!op_json.contains(forbidden), "operator search must not leak {forbidden}");
        }
        let work = op.results.iter().find(|r| r.id == "g-work").expect("work");
        assert_eq!(work.folder.as_deref(), Some("Work"));
        assert_eq!(work.username.as_deref().map(|u| u.chars().count()), Some(MAX_USERNAME_CHARS));
        let personal = op.results.iter().find(|r| r.id == "g-personal").expect("personal");
        assert_eq!(personal.username.as_deref(), Some("alice.personal@gmail.com"));
        assert!(personal.fields.contains(&"field:api_secret".to_string()), "hidden field name kept in requestable fields");
        assert!(personal.fields.contains(&"field:future_secret".to_string()), "unknown field name kept in requestable fields");
        assert_eq!(
            personal.preview_fields,
            vec![
                PreviewField { field: "field:env".to_string(), kind: "text", value: "personal line2".to_string() },
                PreviewField { field: "field:mfa_enabled".to_string(), kind: "boolean", value: "true".to_string() },
                PreviewField { field: "field:capped".to_string(), kind: "text", value: format!("{}…", "v".repeat(MAX_PREVIEW_VALUE_CHARS - 1)) },
            ]
        );

        // Multi-term operator search matches across name + username + preview value.
        assert_eq!(search_index_operator(&entries, "google alice.personal", 10).results.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["g-personal"]);
        assert_eq!(search_index_operator(&entries, "google work", 10).results.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["g-work"]);

        // Agent search from the same index is strictly redacted and never matches on username or custom field values.
        let agent = search_index_agent(&entries, "google", 10);
        let agent_json = serde_json::to_string(&agent).expect("json");
        assert_eq!(agent.results.len(), 2);
        for redacted in ["alice.personal@gmail.com", "previewFields", "personal line2", "Work", "PW_PERSONAL"] {
            assert!(!agent_json.contains(redacted), "agent search must not expose {redacted}");
        }
        assert!(search_index_agent(&entries, "alice.personal", 10).results.is_empty(), "agent search must not oracle-match username");
        assert!(search_index_agent(&entries, "line2", 10).results.is_empty(), "agent search must not oracle-match custom field values");
    }

    #[tokio::test]
    async fn index_builds_on_unlock_sync_create_wipes_on_lock_and_fails_closed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-idx-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let bw = dir.join("bw");
        let items_file = dir.join("items.json");
        std::fs::write(
            &items_file,
            r#"[{"id":"g1","name":"accounts.google.com","type":1,"folderId":null,"login":{"username":"one@gmail.com","password":"pw1"}},
                {"id":"d1","name":"secret-bank","type":1,"folderId":"f-deny","login":{"username":"no@bank","password":"pw2"}}]"#,
        )
        .expect("write items");
        std::fs::write(
            &bw,
            r#"#!/bin/sh
dir=$(dirname "$0")
echo "$*" >> "$dir/calls"
case "$1 $2" in
  "unlock --passwordenv") echo "session-token-1" ;;
  "sync ") exit 0 ;;
  "list folders") [ ! -e "$dir/fail_folders" ] || { echo "folder boom" >&2; exit 1; }; echo '[{"id":"f-deny","name":"no-agents"},{"id":"f-ac","name":"agent-created"}]' ;;
  "list items") [ ! -e "$dir/fail_items" ] || { echo "items boom" >&2; exit 1; }; cat "$dir/items.json" ;;
  "generate -ulns") echo "Ab1!Ab1!Ab1!Ab1!Ab1!Ab1!Ab1!Ab1!" ;;
  "create item")
    cat <<'JSON' > "$dir/items.json"
[{"id":"g1","name":"accounts.google.com","type":1,"folderId":null,"login":{"username":"one@gmail.com","password":"pw1"}},
 {"id":"c1","name":"created-app","type":1,"folderId":"f-ac","login":{"username":"bot@app","password":"pw3"}}]
JSON
    echo '{"id":"c1","name":"created-app"}'
    ;;
  "get item") echo '{"id":"g1","name":"accounts.google.com","type":1,"folderId":"f-ac","login":{"password":"pw1"}}' ;;
  *) exit 1 ;;
esac
"#,
        )
        .expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        let vault = Vault::new(bw.to_string_lossy().into_owned(), "no-agents".to_string(), "agent-created".to_string(), None);
        let calls = || std::fs::read_to_string(dir.join("calls")).unwrap_or_default();

        // Locked: operator search returns Locked without running bw.
        assert_eq!(vault.operator_search("google").await.err(), Some(OperatorSearchError::Locked));
        assert_eq!(calls(), "");

        // Unlock builds the index; subsequent searches invoke bw ZERO additional times.
        vault.unlock(SecretString::from("master-pw")).await.expect("unlock");
        let after_unlock = calls();
        assert!(after_unlock.contains("list folders\nlist items\n"), "{after_unlock}");
        let op = vault.operator_search("google").await.expect("cached operator search");
        assert_eq!(op.results.len(), 1);
        assert_eq!(op.results[0].username.as_deref(), Some("one@gmail.com"));
        let agent = vault.search("google").await.expect("cached agent search");
        assert_eq!(agent.results.len(), 1);
        assert_eq!(calls(), after_unlock, "searches after unlock run no bw commands");

        // Create rebuilds the index with the new item.
        let req = CreateEnvelope { name: "created-app".to_string(), username: Some("bot@app".to_string()), uri: None, length: 32, reason: None, session: None, timeout_sec: 60 };
        assert_eq!(vault.create(&req).await.as_deref(), Ok("c1"));
        let created_hit = vault.operator_search("created-app").await.expect("indexed create");
        assert_eq!(created_hit.results.len(), 1);
        assert_eq!(created_hit.results[0].username.as_deref(), Some("bot@app"));

        // Prepare still performs a fresh `get item` + `list folders` (never uses the search index).
        let before_prepare = calls().lines().count();
        let _ = vault.prepare("g1", &fields(&["password"])).await.expect("prepare");
        let prepare_calls: Vec<String> = calls().lines().skip(before_prepare).map(str::to_string).collect();
        assert_eq!(prepare_calls, vec!["get item g1", "list folders"]);

        // Failed folder lookup on sync clears the stale index and fails closed.
        std::fs::write(dir.join("fail_folders"), "").expect("fail marker");
        vault.sync().await.expect("bw sync succeeds; refresh fails and clears index");
        assert!(matches!(vault.operator_search("google").await, Err(OperatorSearchError::Failed(_))), "fails closed with no stale index");
        assert!(vault.search("google").await.is_err(), "agent fallback also fails closed when folders fail");
        std::fs::remove_file(dir.join("fail_folders")).ok();

        // Sync recovers and rebuilds index; lock immediately wipes it.
        vault.sync().await.expect("sync recovers");
        assert_eq!(vault.operator_search("google").await.expect("recovered").results.len(), 1);
        vault.lock();
        assert_eq!(vault.operator_search("google").await.err(), Some(OperatorSearchError::Locked));
        assert!(vault.search("google").await.is_err());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn lock_during_in_flight_refresh_discards_late_index() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-race-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let bw = dir.join("bw");
        std::fs::write(
            &bw,
            "#!/bin/sh\ndir=$(dirname \"$0\")\ncase \"$1 $2\" in\n  'list folders') echo '[]' ;;\n  'list items') touch \"$dir/started\"; sleep 0.15; echo '[{\"id\":\"g1\",\"name\":\"google\",\"type\":1,\"login\":{\"username\":\"a@b\"}}]' ;;\n  *) exit 1 ;;\nesac\n",
        )
        .expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        let vault = std::sync::Arc::new(Vault::new(bw.to_string_lossy().into_owned(), "no-agents".to_string(), "agent-created".to_string(), Some(SecretString::from("k"))));
        let v2 = vault.clone();
        let refresh = tokio::spawn(async move { v2.refresh_index().await });
        let dl = std::time::Instant::now() + Duration::from_secs(3);
        while !dir.join("started").exists() {
            assert!(std::time::Instant::now() < dl, "timed out waiting for bw list items");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        vault.lock();
        assert!(refresh.await.expect("join").is_err(), "in-flight refresh aborted on lock");
        assert_eq!(vault.operator_search("google").await.err(), Some(OperatorSearchError::Locked));
        assert!(vault.index.read().expect("lock").is_none(), "late build must never populate index after lock");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn malformed_fields_items_multiple_deny_folders_unknown_folder_and_safe_json_errors() {
        let folders: Vec<BwFolder> = serde_json::from_str(
            r#"[{"id":"f-deny-1","name":"no-agents"},{"id":"f-deny-2","name":"no-agents"},{"id":"f-ok","name":"Work"}]"#,
        )
        .expect("folders");
        // Hidden field with numeric value 88776655, malformed fields/items, duplicate deny folders, unknown and malformed folderIds.
        let listing = r#"[
          123, null, {"id": 999, "name": "bad-id-type"},
          {"id":"ok-1","name":"good-item","type":1,"folderId":"f-ok",
           "login":{"username":"u@ex.com","password":"pw","uris":[{"uri":"https://ok.example"}, 42]},
           "fields":[{"name":"pin","value":88776655,"type":1},{"name":"env","value":"prod","type":0},"bad-field",{"name":"badtype","value":"x","type":"nope"}]},
          {"id":"ok-nofolder","name":"root-item","type":2,"folderId":null,"notes":"secret-note"},
          {"id":"ok-omitted","name":"omitted-folder","type":2,"notes":"ok"},
          {"id":"deny-2","name":"in-second-deny","type":1,"folderId":"f-deny-2","login":{"username":"d2@ex.com"}},
          {"id":"orphan-1","name":"unknown-folder-item","type":1,"folderId":"f-missing","login":{"username":"o@ex.com"}},
          {"id":"bad-fid-num","name":"num-folder","type":1,"folderId":7,"login":{"username":"b1@ex.com"}},
          {"id":"bad-fid-bool","name":"bool-folder","type":1,"folderId":true,"login":{"username":"b2@ex.com"}},
          {"id":"bad-fid-arr","name":"arr-folder","type":1,"folderId":["f-deny-1"],"login":{"username":"b3@ex.com"}},
          {"id":"bad-fid-obj","name":"obj-folder","type":1,"folderId":{"id":"f-deny-1"},"login":{"username":"b4@ex.com"}}
        ]"#;
        let entries = build_index(listing.as_bytes(), &folders, "no-agents").expect("skips malformed fields/items");
        let ids: Vec<&str> = entries.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec!["ok-1", "ok-nofolder", "ok-omitted"]);
        let op = search_index_operator(&entries, "", 10);
        let ok1 = op.results.iter().find(|r| r.id == "ok-1").expect("ok-1");
        assert!(ok1.fields.contains(&"field:pin".to_string()), "hidden numeric field keeps its name");
        assert_eq!(ok1.preview_fields, vec![PreviewField { field: "field:env".to_string(), kind: "text", value: "prod".to_string() }]);
        assert!(!serde_json::to_string(&op).expect("json").contains("88776655"));

        // Top-level JSON failure never echoes data values from serde.
        let err = build_index(br#"{"secret": 987654321}"#, &folders, "no-agents").err().expect("non-array fails");
        assert!(err.contains("Data") && err.contains("line 1") && !err.contains("987654321"), "{err}");
    }

    #[tokio::test]
    async fn lock_wipes_index_generation_blocks_stale_refresh_even_when_reunlocked_and_refreshes_serialize() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-gen-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let bw = dir.join("bw");
        let phase = dir.join("phase");
        std::fs::write(&phase, "v1").expect("phase");
        std::fs::write(
            &bw,
            r#"#!/bin/sh
dir=$(dirname "$0")
echo "$*" >> "$dir/calls"
p=$(cat "$dir/phase")
case "$1 $2" in
  "list folders") echo '[{"id":"f-deny","name":"no-agents"},{"id":"f-ok","name":"Work"}]' ;;
  "list items")
    if [ "$p" = "slow-v1" ]; then
      touch "$dir/slow_started"
      sleep 0.18
      echo '[{"id":"a1","name":"moved-item","type":1,"folderId":"f-ok","login":{"username":"old@ex.com"}}]'
    elif [ "$p" = "v2-denied" ]; then
      echo '[{"id":"a1","name":"moved-item","type":1,"folderId":"f-deny","login":{"username":"old@ex.com"}},{"id":"b2","name":"fresh-item","type":1,"folderId":"f-ok","login":{"username":"new@ex.com"}}]'
    else
      echo '[{"id":"u1","name":"only-item","type":1,"folderId":null,"notes":"hidden-note-word","login":{"username":"alice-only@ex.com","password":"pw"}}]'
    fi
    ;;
  *) exit 1 ;;
esac
"#,
        )
        .expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        let vault = std::sync::Arc::new(Vault::new(bw.to_string_lossy().into_owned(), "no-agents".to_string(), "agent-created".to_string(), Some(SecretString::from("k1"))));

        // F7: agent search with no index builds index on demand (no --search flag) and never matches username/notes.
        assert!(vault.search("alice-only").await.expect("agent search").results.is_empty());
        assert!(vault.search("hidden-note-word").await.expect("agent search").results.is_empty());
        assert_eq!(vault.search("only-item").await.expect("agent search").results.len(), 1);
        assert!(!std::fs::read_to_string(dir.join("calls")).expect("calls").contains("--search"));

        // Mutation check 1: lock() wipes self.index (fails if clear_index removed from lock()).
        assert!(vault.index.read().expect("r").is_some());
        vault.lock();
        assert!(vault.index.read().expect("r").is_none(), "lock must wipe index");
        // Even if session is restored without a refresh, old cached items must be gone.
        *vault.session.write().expect("w") = Some(SecretString::from("k2"));
        assert!(vault.index.read().expect("r").is_none(), "no stale index left after lock");

        // Mutation check 2: generation check discards stale in-flight refresh EVEN AFTER re-unlock (is_unlocked() == true) and retries under new generation!
        let _ = std::fs::remove_file(dir.join("slow_started"));
        std::fs::write(&phase, "slow-v1").expect("slow-v1");
        let v_stale = vault.clone();
        let stale_refresh = tokio::spawn(async move { v_stale.refresh_index().await });
        let dl = std::time::Instant::now() + Duration::from_secs(3);
        while !dir.join("slow_started").exists() {
            assert!(std::time::Instant::now() < dl, "timed out waiting for slow-v1");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        // lock() must NOT block behind the 180ms bw call.
        let t_lock = std::time::Instant::now();
        vault.lock();
        assert!(t_lock.elapsed() < std::time::Duration::from_millis(80), "lock waited on slow bw: {:?}", t_lock.elapsed());
        // Switch phase to v2-denied and immediately re-unlock so is_unlocked() is TRUE when attempt 1 finishes.
        std::fs::write(&phase, "v2-denied").expect("v2-denied");
        {
            let _idx = vault.index.write().expect("w");
            vault.generation.fetch_add(1, Ordering::SeqCst);
            *vault.session.write().expect("w") = Some(SecretString::from("k3"));
        }
        stale_refresh.await.expect("join").expect("superseded unlocked refresh retries and succeeds");
        let retried = vault.operator_search("").await.expect("retried index");
        assert_eq!(retried.results.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["b2"], "stale attempt 1 (a1) must be discarded by generation check");

        // F5: concurrent refreshes serialize so a newer refresh after moving an item to no-agents wins.
        let _ = std::fs::remove_file(dir.join("slow_started"));
        std::fs::write(&phase, "slow-v1").expect("slow-v1");
        let v1 = vault.clone();
        let r1 = tokio::spawn(async move { v1.refresh_index().await });
        let dl2 = std::time::Instant::now() + Duration::from_secs(3);
        while !dir.join("slow_started").exists() {
            assert!(std::time::Instant::now() < dl2, "timed out waiting for r1 slow-v1");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        std::fs::write(&phase, "v2-denied").expect("v2-denied");
        let v2 = vault.clone();
        let r2 = tokio::spawn(async move { v2.refresh_index().await });
        r1.await.expect("j1").expect("r1 ok");
        r2.await.expect("j2").expect("r2 ok");
        let after = vault.operator_search("").await.expect("after serialized refreshes");
        assert_eq!(after.results.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["b2"], "moved no-agents item must not reappear");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn concurrent_searches_coalesce_one_build_hung_refresh_times_out_and_create_invalidates_in_flight_refresh() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-n34-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let bw = dir.join("bw");
        let mode = dir.join("mode");
        std::fs::write(&mode, "slow-initial").expect("mode");
        std::fs::write(
            &bw,
            r#"#!/bin/sh
dir=$(dirname "$0")
echo "$*" >> "$dir/calls"
m=$(cat "$dir/mode")
case "$1 $2" in
  "unlock --passwordenv") echo "fresh-session-key" ;;
  "list folders") echo '[{"id":"f-ac","name":"agent-created"}]' ;;
  "list items")
    if [ "$m" = "hang" ]; then touch "$dir/hanging"; sleep 5; echo '[]'
    elif [ "$m" = "slow-initial" ]; then touch "$dir/slow_init"; sleep 0.12; echo '[{"id":"i1","name":"first","type":1,"folderId":null,"login":{"username":"a@b"}}]'
    elif [ "$m" = "post-create" ]; then echo '[{"id":"i1","name":"first","type":1,"folderId":null,"login":{"username":"a@b"}},{"id":"i2","name":"created-mid","type":1,"folderId":"f-ac","login":{"username":"c@d"}}]'
    else echo '[{"id":"i1","name":"first","type":1,"folderId":null,"login":{"username":"a@b"}}]'
    fi
    ;;
  "generate -ulns") echo "Ab1!Ab1!Ab1!Ab1!Ab1!Ab1!Ab1!Ab1!" ;;
  "create item") echo "post-create" > "$dir/mode"; echo '{"id":"i2","name":"created-mid"}' ;;
  *) exit 1 ;;
esac
"#,
        )
        .expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        let vault = std::sync::Arc::new(
            Vault::new(bw.to_string_lossy().into_owned(), "no-agents".to_string(), "agent-created".to_string(), Some(SecretString::from("k1")))
                .with_refresh_timeout(Duration::from_millis(180)),
        );

        // N3a: two concurrent searches on an empty index coalesce into ONE `bw list items` build.
        let (s1, s2) = tokio::join!(vault.operator_search("first"), vault.operator_search("first"));
        assert_eq!(s1.expect("s1").results.len(), 1);
        assert_eq!(s2.expect("s2").results.len(), 1);
        let list_count = std::fs::read_to_string(dir.join("calls")).expect("calls").lines().filter(|l| *l == "list items").count();
        assert_eq!(list_count, 1, "concurrent searches must share one index build");

        // N4: create() mid-refresh bumps generation so the in-flight refresh discards old data and retries cleanly while unlocked.
        let _ = std::fs::remove_file(dir.join("slow_init"));
        std::fs::write(&mode, "slow-initial").expect("slow-initial");
        let v_ref = vault.clone();
        let ref_task = tokio::spawn(async move { v_ref.refresh_index().await });
        let dl1 = std::time::Instant::now() + Duration::from_secs(3);
        while !dir.join("slow_init").exists() {
            assert!(std::time::Instant::now() < dl1, "timed out waiting for slow_init");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let create_req = CreateEnvelope { name: "created-mid".to_string(), username: Some("c@d".to_string()), uri: None, length: 32, reason: None, session: None, timeout_sec: 60 };
        assert_eq!(vault.create(&create_req).await.as_deref(), Ok("i2"));
        ref_task.await.expect("join").expect("create-superseded refresh retries while unlocked");
        let post = vault.operator_search("created-mid").await.expect("post create");
        assert_eq!(post.results.len(), 1);

        // N3b: a hung bw during refresh times out, kills the child, releases refresh_lock, and does not block unlock().
        let _ = std::fs::remove_file(dir.join("hanging"));
        std::fs::write(&mode, "hang").expect("hang");
        let v_hang = vault.clone();
        let hang_task = tokio::spawn(async move { v_hang.refresh_index().await });
        let dl2 = std::time::Instant::now() + Duration::from_secs(3);
        while !dir.join("hanging").exists() {
            assert!(std::time::Instant::now() < dl2, "timed out waiting for hanging bw");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        std::fs::write(&mode, "fast").expect("fast");
        let unlock_res = tokio::time::timeout(Duration::from_secs(3), vault.unlock(SecretString::from("pw"))).await.expect("unlock must not hang");
        assert!(unlock_res.is_ok());
        let hang_err = hang_task.await.expect("join").expect_err("hung refresh timed out");
        assert!(hang_err.contains("timed out"), "{hang_err}");

        std::fs::remove_dir_all(&dir).ok();
    }
}
