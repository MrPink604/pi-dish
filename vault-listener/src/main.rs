//! pi-dish-vault-listener: a Bitwarden Agent Access listener whose approvals
//! come from pi-dish (TASKS/vault-approvals.md).
//!
//! Runs in a tmux window on the hub. The operator unlocks Bitwarden once on
//! the tty; every credential request from a paired agent host is registered
//! with the local pi-dish, which pushes it to the operator's phone, and only
//! an approval there releases the requested fields of that one item, or
//! creates one new login with a generated password in the create folder.

mod bridge;
mod envelope;
mod storage;
mod vault;

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ap_client::{
    CredentialData, CredentialQuery, CredentialRequestReply, DefaultProxyClient, FingerprintVerificationReply, IdentityFingerprint,
    UserClient, UserClientRequest,
};
use secrecy::SecretString;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::oneshot;
use tokio::time::Instant;

use crate::bridge::{Bridge, Decision, Device, NewRequest, NextSearch};
use crate::storage::{FileConnections, FileIdentity};
use crate::vault::{OperatorSearchError, Vault};

const DEFAULT_RELAY_URL: &str = "wss://ap.lesspassword.dev";
const DEFAULT_DISH_URL: &str = "http://127.0.0.1:3333";
const HEARTBEAT: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_secs(1);
/// Answer before the agent's own `aac run --timeout` gives up.
const ANSWER_MARGIN: Duration = Duration::from_secs(5);
const COMMANDS: &str = "commands: pair <host-name> | status | sync | lock | unlock | quit";
const DEFAULT_DENY_FOLDER: &str = "no-agents";
const DEFAULT_CREATE_FOLDER: &str = "agent-created";

const USAGE: &str = "Usage: pi-dish-vault-listener [--relay-url URL] [--dish-url URL] [--state-dir DIR] [--token-file FILE] [--bw-bin PATH] [--deny-folder NAME] [--create-folder NAME]

Bitwarden Agent Access listener whose approvals come from pi-dish.

  --relay-url URL    Agent Access relay (default wss://ap.lesspassword.dev)
  --dish-url URL     local pi-dish server (default http://127.0.0.1:3333)
  --state-dir DIR    identity and paired hosts (default ~/.pi/dish/vault)
  --token-file FILE  pi-dish bridge token (default ~/.pi/dish/vault/bridge.token)
  --bw-bin PATH      Bitwarden CLI (default bw)
  --deny-folder NAME items in this Bitwarden folder are never listed or released (default no-agents)
  --create-folder NAME logins agents create land in this folder, made on first use (default agent-created)

Set BW_SESSION to start unlocked; otherwise the master password is read from the tty.";

struct Options {
    relay_url: String,
    dish_url: String,
    state_dir: PathBuf,
    token_file: PathBuf,
    bw_bin: String,
    deny_folder: String,
    create_folder: String,
}

fn parse_options() -> Result<Option<Options>, String> {
    let home = std::env::var_os("HOME").map(PathBuf::from).ok_or("HOME is not set")?;
    let vault_dir = home.join(".pi").join("dish").join("vault");
    let mut options = Options {
        relay_url: DEFAULT_RELAY_URL.to_string(),
        dish_url: DEFAULT_DISH_URL.to_string(),
        state_dir: vault_dir.clone(),
        token_file: vault_dir.join("bridge.token"),
        bw_bin: "bw".to_string(),
        deny_folder: DEFAULT_DENY_FOLDER.to_string(),
        create_folder: DEFAULT_CREATE_FOLDER.to_string(),
    };
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        if flag == "--help" || flag == "-h" {
            return Ok(None);
        }
        let value = args.next().ok_or_else(|| format!("{flag} needs a value"))?;
        match flag.as_str() {
            "--relay-url" => options.relay_url = value,
            "--dish-url" => options.dish_url = value,
            "--state-dir" => options.state_dir = PathBuf::from(value),
            "--token-file" => options.token_file = PathBuf::from(value),
            "--bw-bin" => options.bw_bin = value,
            "--deny-folder" => options.deny_folder = value,
            "--create-folder" => options.create_folder = value,
            _ => return Err(format!("unknown option {flag}")),
        }
    }
    if options.create_folder.trim().is_empty() || options.create_folder == options.deny_folder {
        return Err("--create-folder must be a folder name other than --deny-folder".to_string());
    }
    Ok(Some(options))
}

fn main() -> ExitCode {
    let options = match parse_options() {
        Ok(Some(options)) => options,
        Ok(None) => {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Err(error) => {
            eprintln!("pi-dish-vault-listener: {error}\n\n{USAGE}");
            return ExitCode::FAILURE;
        }
    };
    // Take the session key out of the environment before any thread exists,
    // so no child process ever inherits it.
    let session = std::env::var("BW_SESSION").ok().filter(|value| !value.is_empty()).map(SecretString::from);
    // SAFETY: no other thread exists yet; the runtime is built below.
    unsafe { std::env::remove_var("BW_SESSION") };
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn")))
        .with_writer(std::io::stderr)
        .init();
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("pi-dish-vault-listener: {error}");
            return ExitCode::FAILURE;
        }
    };
    match runtime.block_on(run(options, session)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("pi-dish-vault-listener: {error}");
            ExitCode::FAILURE
        }
    }
}

fn now_millis() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Prompts on the tty (never echoed, never through pi-dish) and unlocks.
async fn unlock_interactive(vault: &Vault) {
    match vault.status().await {
        (Some(status), _) if status == "unauthenticated" => {
            println!("Bitwarden is not logged in: run `bw login` in another shell, then `unlock`.");
            return;
        }
        (None, _) => {
            println!("Could not run the Bitwarden CLI; check --bw-bin, then `unlock`.");
            return;
        }
        _ => {}
    }
    let prompt = tokio::task::spawn_blocking(|| rpassword::prompt_password("Bitwarden master password: ")).await;
    let password = match prompt {
        Ok(Ok(password)) if !password.is_empty() => SecretString::from(password),
        _ => {
            println!("No password read; the vault stays locked. Type `unlock` to retry.");
            return;
        }
    };
    match vault.unlock(password).await {
        Ok(()) => {
            println!("Vault unlocked.");
            if let Err(error) = vault.sync().await {
                println!("bw sync failed: {error}");
            }
        }
        Err(error) => println!("Unlock failed: {error}"),
    }
}

async fn report(vault: &Vault, bridge: &Bridge, state_dir: &Path) {
    let state = if vault.is_unlocked() { "ready" } else { "locked" };
    let account = vault.account();
    let devices: Vec<Device> = FileConnections::load(state_dir)
        .map(|connections| connections.devices())
        .unwrap_or_default()
        .into_iter()
        .map(|(name, fingerprint)| Device { name, fingerprint })
        .collect();
    if let Err(error) = bridge.report_status(state, account.as_deref(), &devices).await {
        tracing::warn!("status heartbeat: {error}");
    }
}

fn deny(reply: oneshot::Sender<CredentialRequestReply>) {
    let _ = reply.send(CredentialRequestReply { approved: false, credential: None, credential_id: None });
}

/// Answers a probe the listener handles itself; carries no secret.
fn answer(reply: oneshot::Sender<CredentialRequestReply>, notes: Option<String>) {
    let credential = CredentialData { username: None, password: None, totp: None, uri: None, notes, credential_id: None, domain: None };
    let _ = reply.send(CredentialRequestReply { approved: true, credential: Some(credential), credential_id: None });
}

/// Registers a request with pi-dish and waits for the operator until `deadline`.
async fn ask_operator(bridge: &Arc<Bridge>, request: &NewRequest<'_>, deadline: Instant) -> Result<Decision, String> {
    let first = bridge.create(request).await?;
    let poller = bridge.clone();
    let id = request.id.to_string();
    let decision = bridge::await_decision(first, deadline, POLL, || {
        let poller = poller.clone();
        let id = id.clone();
        async move { poller.poll(&id).await }
    })
    .await;
    if decision == Decision::Expired {
        bridge.abandon(&id).await;
    }
    Ok(decision)
}

/// A create request: refusals before approval and the new item's id travel as JSON in `notes`.
async fn handle_create(vault: &Arc<Vault>, bridge: &Arc<Bridge>, device: Device, request: Result<envelope::CreateEnvelope, String>, reply: oneshot::Sender<CredentialRequestReply>) {
    let name = device.name.clone();
    let request = match request {
        Ok(request) => match vault.check_create(&request.name).await {
            Ok(()) => request,
            Err(error) => {
                println!("Refused to create {:?} for {name}: {error}", request.name);
                return answer(reply, Some(serde_json::json!({ "error": error }).to_string()));
            }
        },
        Err(error) => {
            println!("Refused a malformed create from {name}: {error}");
            return answer(reply, Some(serde_json::json!({ "error": error }).to_string()));
        }
    };
    let id = uuid::Uuid::new_v4().to_string();
    let short = id.get(..8).unwrap_or(&id).to_string();
    let lifetime = Duration::from_secs(request.timeout_sec).saturating_sub(ANSWER_MARGIN);
    let fields = request.fields();
    let new_request = NewRequest {
        id: &id,
        action: "create",
        device,
        item_id: None,
        item: &request.name,
        fields: &fields,
        folder_id: None,
        folder: Some(vault.create_folder()),
        origin: None,
        item_uris: None,
        reason: request.reason.as_deref(),
        session: request.session.as_ref(),
        expires_at: now_millis() + lifetime.as_millis() as u64,
    };
    println!("[{short}] {name} wants to create {:?} ({}) in {:?} — waiting for pi-dish", request.name, fields.join(", "), vault.create_folder());
    match ask_operator(bridge, &new_request, Instant::now() + lifetime).await {
        Ok(Decision::Approved) => {}
        Ok(decision) => {
            println!("[{short}] {decision:?}");
            return deny(reply);
        }
        Err(error) => {
            println!("[{short}] not asked: {error}");
            return deny(reply);
        }
    }
    match vault.create(&request).await {
        Ok(item) => {
            println!("[{short}] approved — created {item}");
            answer(reply, Some(serde_json::json!({ "id": item, "name": request.name, "folder": vault.create_folder() }).to_string()));
            // Refresh the search index after replying so `aac` never races its 5 s answer margin.
            let bg = Arc::clone(vault);
            tokio::spawn(async move {
                if let Err(error) = bg.refresh_index().await {
                    tracing::warn!("index build after create failed: {error}");
                }
            });
        }
        Err(error) => {
            println!("[{short}] approved but not created: {error}");
            answer(reply, Some(serde_json::json!({ "error": format!("approved, but Bitwarden refused the item: {error}") }).to_string()));
        }
    }
}

async fn handle_request(
    vault: Arc<Vault>,
    bridge: Arc<Bridge>,
    state_dir: PathBuf,
    query: CredentialQuery,
    identity: IdentityFingerprint,
    reply: oneshot::Sender<CredentialRequestReply>,
) {
    let fingerprint = identity.to_hex();
    let device = FileConnections::load(&state_dir)
        .ok()
        .and_then(|connections| connections.name_of(&identity))
        .unwrap_or_else(|| format!("device {}", fingerprint.get(..8).unwrap_or(&fingerprint)));
    if query.search_string() == envelope::PAIR_PROBE {
        println!("Paired {device}.");
        return answer(reply, None);
    }
    if query.search_string() == envelope::SYNC_PROBE {
        let synced = if vault.is_unlocked() { vault.sync().await } else { Err("the vault is locked (type `unlock`)".to_string()) };
        return match synced {
            Ok(()) => {
                println!("{device} synced the vault.");
                answer(reply, None);
            }
            Err(error) => {
                println!("Refused a sync from {device}: {error}");
                deny(reply);
            }
        };
    }
    if let Some(search) = envelope::search_query(&query) {
        let listing = match search {
            Ok(text) => vault.search(&text).await.map(|found| (text, found)),
            Err(error) => Err(error),
        };
        return match listing.and_then(|(text, found)| serde_json::to_string(&found).map(|json| (text, found.results.len(), json)).map_err(|e| e.to_string())) {
            Ok((text, count, json)) => {
                println!("{device} searched {text:?}: {count} item(s) listed.");
                answer(reply, Some(json));
            }
            Err(error) => {
                println!("Refused a search from {device}: {error}");
                deny(reply);
            }
        };
    }
    if let Some(create) = envelope::create_query(&query) {
        return handle_create(&vault, &bridge, Device { name: device, fingerprint }, create, reply).await;
    }
    if let Some(check) = envelope::check_query(&query) {
        let (item, verdict) = match check {
            Ok(request) => {
                let verdict = vault.prepare(&request.item, &request.fields).await.map(drop);
                (request.item, verdict)
            }
            Err(error) => ("a malformed request".to_string(), Err(vault::Refusal::plain(error))),
        };
        let reply_json = match verdict {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(refusal) => {
                println!("{device} checked {item}: {}", refusal.log);
                serde_json::json!({ "error": refusal.requester })
            }
        };
        return answer(reply, Some(reply_json.to_string()));
    }
    let request = match envelope::decode(&query) {
        Ok(request) => request,
        Err(error) => {
            println!("Refused a malformed request from {device}: {error}");
            return deny(reply);
        }
    };
    // Resolve the item before asking: the card names it, and refusals (locked
    // vault, missing item or field, deny folder) never reach pi-dish.
    let prepared = match vault.prepare(&request.item, &request.fields).await {
        Ok(prepared) => prepared,
        Err(refusal) => {
            println!("Denied {} for {device}: {}", request.item, refusal.log);
            return deny(reply);
        }
    };
    let id = uuid::Uuid::new_v4().to_string();
    let lifetime = Duration::from_secs(request.timeout_sec).saturating_sub(ANSWER_MARGIN);
    let deadline = Instant::now() + lifetime;
    let new_request = NewRequest {
        id: &id,
        action: "release",
        device: Device { name: device.clone(), fingerprint },
        item_id: prepared.item_id.as_deref(),
        item: &prepared.name,
        fields: &request.fields,
        folder_id: prepared.folder_id.as_deref(),
        folder: prepared.folder.as_deref(),
        origin: request.origin.as_deref(),
        item_uris: Some(&prepared.uris),
        reason: request.reason.as_deref(),
        session: request.session.as_ref(),
        expires_at: now_millis() + lifetime.as_millis() as u64,
    };
    let short = id.get(..8).unwrap_or(&id).to_string();
    println!("[{short}] {device} wants {} ({}) — waiting for pi-dish", prepared.name, request.fields.join(", "));
    match ask_operator(&bridge, &new_request, deadline).await {
        Ok(Decision::Approved) => {}
        Ok(decision) => {
            println!("[{short}] {decision:?}");
            return deny(reply);
        }
        Err(error) => {
            println!("Denied {} for {device}: {error}", request.item);
            return deny(reply);
        }
    }
    match vault.release(&prepared, &request.fields).await {
        Ok(credential) => {
            let credential_id = credential.credential_id.clone();
            let delivered = reply.send(CredentialRequestReply { approved: true, credential: Some(credential), credential_id }).is_ok();
            println!("[{short}] approved — {}", if delivered { "released" } else { "the requester had already gone" });
        }
        Err(error) => {
            println!("[{short}] approved but not released: {error}");
            deny(reply);
        }
    }
}

async fn serve_bridge_search(vault: Arc<Vault>, bridge: Arc<Bridge>) {
    loop {
        match bridge.next_search().await {
            Ok(NextSearch::Job { id, text }) => {
                let payload = match vault.operator_search(&text).await {
                    Ok(found) => serde_json::json!({
                        "ok": true,
                        "results": found.results,
                        "truncated": found.truncated,
                    }),
                    Err(OperatorSearchError::Locked) => serde_json::json!({
                        "ok": false,
                        "status": 409,
                        "error": "Vault is locked",
                    }),
                    Err(OperatorSearchError::Failed(error)) => serde_json::json!({
                        "ok": false,
                        "status": 502,
                        "error": error,
                    }),
                };
                if let Err(error) = bridge.reply_search(&id, &payload).await {
                    tracing::warn!("bridge search reply failed: {error}");
                }
            }
            Ok(NextSearch::Empty) => {}
            Ok(NextSearch::Unsupported) => tokio::time::sleep(Duration::from_secs(30)).await,
            Err(_) => tokio::time::sleep(Duration::from_secs(2)).await,
        }
    }
}

async fn run(options: Options, session: Option<SecretString>) -> Result<(), String> {
    storage::ensure_dir(&options.state_dir).map_err(|e| format!("{}: {e}", options.state_dir.display()))?;
    let vault = Arc::new(Vault::new(options.bw_bin.clone(), options.deny_folder.clone(), options.create_folder.clone(), session));
    if vault.is_unlocked() {
        if let Err(error) = vault.sync().await {
            println!("bw sync failed: {error}");
            if let Err(index_err) = vault.refresh_index().await {
                tracing::warn!("initial index build failed: {index_err}");
            }
        }
    } else {
        unlock_interactive(&vault).await;
    }

    let identity = FileIdentity::load_or_generate(&options.state_dir).map_err(|e| e.to_string())?;
    let connections = FileConnections::load(&options.state_dir).map_err(|e| e.to_string())?;
    let proxy = DefaultProxyClient::from_url(options.relay_url.clone());
    let handle = UserClient::connect(Box::new(identity), Box::new(connections), Box::new(proxy), None, None)
        .await
        .map_err(|e| format!("could not reach the relay {}: {e}", options.relay_url))?;
    let client = handle.client;
    let mut notifications = handle.notifications;
    tokio::spawn(async move {
        while let Some(notification) = notifications.recv().await {
            tracing::debug!(?notification, "agent access");
        }
    });

    let bridge = Arc::new(Bridge::new(options.dish_url.clone(), options.token_file.clone()));
    {
        let (vault, bridge) = (vault.clone(), bridge.clone());
        tokio::spawn(serve_bridge_search(vault, bridge));
    }
    {
        let (vault, bridge, dir) = (vault.clone(), bridge.clone(), options.state_dir.clone());
        tokio::spawn(async move {
            // Heartbeats report the account learned here and refreshed by
            // `unlock` and `status`; running `bw status` every beat rewrote
            // Bitwarden's whole data.json several times every 15 seconds.
            vault.status().await;
            loop {
                report(&vault, &bridge, &dir).await;
                tokio::time::sleep(HEARTBEAT).await;
            }
        });
    }
    {
        let (vault, bridge, dir) = (vault.clone(), bridge.clone(), options.state_dir.clone());
        let mut requests = handle.requests;
        tokio::spawn(async move {
            while let Some(request) = requests.recv().await {
                match request {
                    // Pairing is PSK-only; a rendezvous handshake is never ours.
                    UserClientRequest::VerifyFingerprint { reply, .. } => {
                        println!("Refused a rendezvous pairing; pair hosts with `pair <host-name>`.");
                        let _ = reply.send(FingerprintVerificationReply { approved: false, name: None });
                    }
                    UserClientRequest::CredentialRequest { query, identity, reply } => {
                        tokio::spawn(handle_request(vault.clone(), bridge.clone(), dir.clone(), query, identity, reply));
                    }
                }
            }
        });
    }

    println!("Listening via {} for pi-dish at {}; {COMMANDS}", options.relay_url, options.dish_url);
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    // Commands run one at a time, so no stdin read is outstanding while
    // `unlock` reads the password from the tty.
    while let Ok(Some(line)) = lines.next_line().await {
        let mut words = line.split_whitespace();
        match (words.next(), words.next()) {
            (None, _) => {}
            (Some("pair"), Some(name)) if name.len() <= 64 => match client.get_psk_token(Some(name.to_string()), false).await {
                Ok(token) => println!(
                    "Single-use token for {name} (valid 10 minutes). On {name} run:\n  node ~/.pi/agent/skills/pi-dish-vault/scripts/pi-dish-vault.js pair {token}"
                ),
                Err(error) => println!("Could not create a pairing token: {error}"),
            },
            (Some("status"), None) => {
                let (status, account) = vault.status().await;
                let devices = FileConnections::load(&options.state_dir).map(|c| c.devices()).unwrap_or_default();
                println!(
                    "Vault {} ({}, bw: {}); paired: {}",
                    if vault.is_unlocked() { "unlocked" } else { "locked" },
                    account.unwrap_or_else(|| "no account".to_string()),
                    status.unwrap_or_else(|| "unavailable".to_string()),
                    if devices.is_empty() { "none".to_string() } else { devices.into_iter().map(|(name, _)| name).collect::<Vec<_>>().join(", ") },
                );
            }
            (Some("sync"), None) => match vault.sync().await {
                Ok(()) => println!("Synced."),
                Err(error) => println!("bw sync failed: {error}"),
            },
            (Some("lock"), None) => {
                vault.lock();
                println!("Vault locked; requests are denied until `unlock`.");
                report(&vault, &bridge, &options.state_dir).await;
            }
            (Some("unlock"), None) => {
                unlock_interactive(&vault).await;
                report(&vault, &bridge, &options.state_dir).await;
            }
            (Some("quit" | "exit"), None) => break,
            // Never echo the input: a mistyped line could be a password.
            _ => println!("Unrecognized; {COMMANDS}"),
        }
    }
    vault.lock();
    report(&vault, &bridge, &options.state_dir).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A `bw` that logs its arguments beside itself and fails while a `fail` file exists.
    fn stub_bw(dir: &Path) -> String {
        let bw = dir.join("bw");
        std::fs::write(
            &bw,
            "#!/bin/sh\ndir=$(dirname \"$0\")\necho \"$*\" >> \"$dir/calls\"\n[ ! -e \"$dir/fail\" ] || { echo 'sync failed' >&2; exit 1; }\ncase \"$1 $2\" in\n  'list folders'|'list items') echo '[]' ;;\nesac\n",
        )
        .expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        bw.to_string_lossy().into_owned()
    }

    async fn sync_probe(vault: Vault, dir: &Path) -> bool {
        let (reply, answer) = oneshot::channel();
        let bridge = Arc::new(Bridge::new("http://127.0.0.1:9".to_string(), dir.join("bridge.token")));
        let query = CredentialQuery::Domain(envelope::SYNC_PROBE.to_string());
        handle_request(Arc::new(vault), bridge, dir.to_path_buf(), query, IdentityFingerprint([7; 32]), reply).await;
        answer.await.expect("a reply").approved
    }

    #[tokio::test]
    async fn a_sync_probe_runs_bw_sync_only_while_unlocked() {
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-sync-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let bw = stub_bw(&dir);
        let unlocked = || Vault::new(bw.clone(), DEFAULT_DENY_FOLDER.to_string(), DEFAULT_CREATE_FOLDER.to_string(), Some(SecretString::from("session-key")));
        let calls = || std::fs::read_to_string(dir.join("calls")).unwrap_or_default();

        assert!(!sync_probe(Vault::new(bw.clone(), DEFAULT_DENY_FOLDER.to_string(), DEFAULT_CREATE_FOLDER.to_string(), None), &dir).await, "locked: refused");
        assert_eq!(calls(), "", "locked: bw never runs");
        assert!(sync_probe(unlocked(), &dir).await, "unlocked: approved");
        assert_eq!(calls(), "sync\nlist folders\nlist items\n");
        std::fs::write(dir.join("fail"), "").expect("fail marker");
        assert!(!sync_probe(unlocked(), &dir).await, "a failed sync is refused");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_check_probe_explains_a_refusal_without_asking_pi_dish() {
        use base64::Engine;
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-check-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let bw = dir.join("bw");
        let note = r#"{"id":"n1","name":"huggingface-read","type":2,"folderId":null,"fields":[{"name":"key","value":"hf_x","type":1}]}"#;
        std::fs::write(&bw, format!("#!/bin/sh\ncase \"$1 $2 $3\" in\n'list folders '*) echo '[]';;\n'get item n1') echo '{note}';;\n*) echo 'Not found.' >&2; exit 1;;\nesac\n")).expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        let vault = Arc::new(Vault::new(bw.to_string_lossy().into_owned(), DEFAULT_DENY_FOLDER.to_string(), DEFAULT_CREATE_FOLDER.to_string(), Some(SecretString::from("session-key"))));
        let bridge = Arc::new(Bridge::new("http://127.0.0.1:9".to_string(), dir.join("bridge.token")));
        let check = |json: &str| {
            let query = CredentialQuery::Domain(format!("{}{}", envelope::CHECK_PREFIX, base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json)));
            let (vault, bridge, dir) = (vault.clone(), bridge.clone(), dir.clone());
            async move {
                let (reply, answer) = oneshot::channel();
                handle_request(vault, bridge, dir, query, IdentityFingerprint([7; 32]), reply).await;
                let reply = answer.await.expect("a reply");
                assert!(reply.approved, "a check is always answered");
                serde_json::from_str::<serde_json::Value>(&reply.credential.and_then(|c| c.notes).expect("verdict")).expect("JSON verdict")
            }
        };
        assert_eq!(check(r#"{"item":"n1","fields":["field:key"]}"#).await, serde_json::json!({ "ok": true }));
        assert_eq!(check(r#"{"item":"n1","fields":["password"]}"#).await["error"], r#""huggingface-read" has no password; it has field:key"#);
        assert_eq!(check(r#"{"item":"hf","fields":["password"]}"#).await["error"], r#"no item "hf"; find its id with `search`"#);
        let _ = std::fs::remove_dir_all(&dir);
    }

    async fn capture_one_bridge_post() -> (String, tokio::task::JoinHandle<serde_json::Value>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind loopback");
        let addr = listener.local_addr().expect("local addr");
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept");
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            let header_end = loop {
                let n = socket.read(&mut chunk).await.expect("read");
                assert!(n > 0, "unexpected EOF before headers");
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            };
            let headers = String::from_utf8_lossy(&buf[..header_end]);
            let content_len: usize = headers
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length").then(|| value.trim().parse().expect("content-length"))
                })
                .expect("Content-Length header");
            while buf.len() < header_end + content_len {
                let n = socket.read(&mut chunk).await.expect("read body");
                assert!(n > 0, "unexpected EOF in body");
                buf.extend_from_slice(&chunk[..n]);
            }
            let body: serde_json::Value = serde_json::from_slice(&buf[header_end..header_end + content_len]).expect("JSON body");
            let reply = r#"{"status":"denied"}"#;
            let response = format!(
                "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                reply.len()
            );
            socket.write_all(response.as_bytes()).await.expect("write response");
            body
        });
        (format!("http://{addr}"), server)
    }

    #[tokio::test]
    async fn a_heartbeat_reports_the_known_account_without_running_bw() {
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-heartbeat-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        std::fs::write(dir.join("bridge.token"), "test-token\n").expect("write token");
        let bw = dir.join("bw");
        std::fs::write(&bw, "#!/bin/sh\necho \"$*\" >> \"$(dirname \"$0\")/calls\"\necho '{\"status\":\"unlocked\",\"userEmail\":\"op@example.com\"}'\n").expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        let vault = Vault::new(bw.to_string_lossy().into_owned(), DEFAULT_DENY_FOLDER.to_string(), DEFAULT_CREATE_FOLDER.to_string(), Some(SecretString::from("session-key")));
        vault.status().await;

        let (base, server) = capture_one_bridge_post().await;
        report(&vault, &Bridge::new(base, dir.join("bridge.token")), &dir).await;
        let posted = server.await.expect("captured heartbeat");
        assert_eq!(posted["state"], "ready");
        assert_eq!(posted["account"], "op@example.com");
        assert_eq!(posted["bridgeSearch"], true);
        assert_eq!(std::fs::read_to_string(dir.join("calls")).expect("calls"), "status\n", "the heartbeat itself runs no bw");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn handle_request_and_create_post_expected_bridge_fields() {
        use base64::Engine;
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-bridge-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        std::fs::write(dir.join("bridge.token"), "test-token\n").expect("write token");
        let bw = dir.join("bw");
        let item = r#"{"id":"item-uuid-1","name":"Acme Portal","folderId":"f-cu","type":1,"login":{"username":"alice","password":"pw","uris":[{"uri":"https://portal.acme.com/login"},{"uri":"https://status.acme.com"}]}}"#;
        std::fs::write(
            &bw,
            format!(
                "#!/bin/sh\ncase \"$1 $2 $3\" in\n  'list folders '*) echo '[{{\"id\":\"f-cu\",\"name\":\"cu-sandbox\"}}]' ;;\n  'list items '*) echo '[]' ;;\n  'get item item-uuid-1') echo '{item}' ;;\n  *) echo 'Not found.' >&2; exit 1 ;;\nesac\n"
            ),
        )
        .expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        let vault = Arc::new(Vault::new(bw.to_string_lossy().into_owned(), DEFAULT_DENY_FOLDER.to_string(), DEFAULT_CREATE_FOLDER.to_string(), Some(SecretString::from("session-key"))));

        // Release request carries itemId, folderId, folder, origin, and itemUris.
        let (base, server) = capture_one_bridge_post().await;
        let bridge = Arc::new(Bridge::new(base, dir.join("bridge.token")));
        let release_query = CredentialQuery::Domain(format!(
            "{}{}",
            envelope::PREFIX,
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(r#"{"item":"item-uuid-1","fields":["username","password"],"origin":"https://portal.acme.com"}"#)
        ));
        let (reply, answer) = oneshot::channel();
        handle_request(vault.clone(), bridge, dir.clone(), release_query, IdentityFingerprint([7; 32]), reply).await;
        assert!(!answer.await.expect("reply").approved);
        let posted = server.await.expect("captured release");
        assert_eq!(posted["action"], "release");
        assert_eq!(posted["itemId"], "item-uuid-1");
        assert_eq!(posted["item"], "Acme Portal");
        assert_eq!(posted["folderId"], "f-cu");
        assert_eq!(posted["folder"], "cu-sandbox");
        assert_eq!(posted["origin"], "https://portal.acme.com");
        assert_eq!(posted["itemUris"], serde_json::json!(["https://portal.acme.com/login", "https://status.acme.com"]));

        // Create request carries folder and omits itemId, folderId, origin, and itemUris.
        let (base, server) = capture_one_bridge_post().await;
        let bridge = Arc::new(Bridge::new(base, dir.join("bridge.token")));
        let create_query = CredentialQuery::Domain(format!(
            "{}{}",
            envelope::CREATE_PREFIX,
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(r#"{"name":"new-login","username":"u"}"#)
        ));
        let (reply, answer) = oneshot::channel();
        handle_request(vault, bridge, dir.clone(), create_query, IdentityFingerprint([7; 32]), reply).await;
        assert!(!answer.await.expect("reply").approved);
        let created = server.await.expect("captured create");
        assert_eq!(created["action"], "create");
        assert_eq!(created["folder"], DEFAULT_CREATE_FOLDER);
        let obj = created.as_object().expect("JSON object");
        for omitted in ["itemId", "folderId", "origin", "itemUris"] {
            assert!(!obj.contains_key(omitted), "create should omit {omitted}");
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn aac_search_probe_stays_redacted_while_bridge_search_returns_operator_fields_and_old_hub_404_is_unsupported() {
        use base64::Engine;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-search-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        std::fs::write(dir.join("bridge.token"), "bridge-tok\n").expect("token");
        let bw = dir.join("bw");
        let listing = r#"[
          {"id":"g1","name":"accounts.google.com","type":1,"folderId":null,
           "login":{"username":"personal@gmail.com","password":"SECRET_PW","totp":"otpauth://SEED","uris":[{"uri":"https://accounts.google.com"}]},
           "fields":[{"name":"workspace","value":"home","type":0},{"name":"api_key","value":"SECRET_CUSTOM","type":1},{"name":"primary","value":"true","type":2}]},
          {"id":"d1","name":"no-agent-google","type":1,"folderId":"f-deny","login":{"username":"hidden@gmail.com","password":"pw"}}
        ]"#;
        std::fs::write(
            &bw,
            format!("#!/bin/sh\ncase \"$1 $2\" in\n  'list folders') echo '[{{\"id\":\"f-deny\",\"name\":\"no-agents\"}}]' ;;\n  'list items'*) echo '{listing}' ;;\n  *) exit 1 ;;\nesac\n"),
        )
        .expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        let vault = Arc::new(Vault::new(bw.to_string_lossy().into_owned(), DEFAULT_DENY_FOLDER.to_string(), DEFAULT_CREATE_FOLDER.to_string(), Some(SecretString::from("session-key"))));
        vault.refresh_index().await.expect("build index");

        // 1. Agent search over aac (SEARCH_PREFIX) stays strictly redacted.
        let (reply, answer) = oneshot::channel();
        let query = CredentialQuery::Domain(format!("{}{}", envelope::SEARCH_PREFIX, base64::engine::general_purpose::URL_SAFE_NO_PAD.encode("google")));
        handle_request(vault.clone(), Arc::new(Bridge::new("http://127.0.0.1:9".to_string(), dir.join("bridge.token"))), dir.clone(), query, IdentityFingerprint([7; 32]), reply).await;
        let aac_notes = answer.await.expect("reply").credential.and_then(|c| c.notes).expect("search json");
        assert!(aac_notes.contains("accounts.google.com"));
        for forbidden in ["personal@gmail.com", "previewFields", "workspace", "SECRET_PW", "SECRET_CUSTOM", "no-agent-google"] {
            assert!(!aac_notes.contains(forbidden) || forbidden == "workspace", "aac leaked {forbidden}: {aac_notes}");
        }
        assert!(aac_notes.contains("field:workspace") && !aac_notes.contains("\"home\""), "aac keeps field name only: {aac_notes}");

        // 2. Old hub returning 404 on /api/vault/bridge/search/next yields NextSearch::Unsupported.
        let old_hub = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let old_addr = old_hub.local_addr().expect("addr");
        let old_task = tokio::spawn(async move {
            let (mut sock, _) = tokio::time::timeout(Duration::from_secs(5), old_hub.accept()).await.expect("accept old").expect("accept");
            let mut buf = [0u8; 2048];
            let n = tokio::time::timeout(Duration::from_secs(5), sock.read(&mut buf)).await.expect("read old").expect("read");
            let req = String::from_utf8_lossy(&buf[..n]).into_owned();
            let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            sock.write_all(resp.as_bytes()).await.expect("write");
            req
        });
        let old_bridge = Bridge::new(format!("http://{old_addr}"), dir.join("bridge.token"));
        assert_eq!(old_bridge.next_search().await, Ok(NextSearch::Unsupported));
        let seen_req = old_task.await.expect("old hub req");
        assert!(seen_req.contains("GET /api/vault/bridge/search/next") && seen_req.to_lowercase().contains("x-pi-dish-vault-bridge: bridge-tok"));

        // 3. New hub serving a job over bridge receives username + non-hidden previewFields and zero secrets.
        let new_hub = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let new_addr = new_hub.local_addr().expect("addr");
        let hub_task = tokio::spawn(async move {
            // Request 1: GET /api/vault/bridge/search/next -> return job
            let (mut s1, _) = tokio::time::timeout(Duration::from_secs(5), new_hub.accept()).await.expect("accept 1").expect("accept 1");
            let mut buf = [0u8; 2048];
            let _ = tokio::time::timeout(Duration::from_secs(5), s1.read(&mut buf)).await.expect("read 1").expect("read 1");
            let job = r#"{"id":"job-1","text":"google"}"#;
            let r1 = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{job}", job.len());
            s1.write_all(r1.as_bytes()).await.expect("write 1");
            // Request 2: POST /api/vault/bridge/search/job-1 -> capture body
            let (mut s2, _) = tokio::time::timeout(Duration::from_secs(5), new_hub.accept()).await.expect("accept 2").expect("accept 2");
            let mut body_buf = Vec::new();
            let mut chunk = [0u8; 4096];
            let header_end = loop {
                let n = tokio::time::timeout(Duration::from_secs(5), s2.read(&mut chunk)).await.expect("read 2").expect("read 2");
                body_buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = body_buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            };
            let hdrs = String::from_utf8_lossy(&body_buf[..header_end]);
            let cl: usize = hdrs.lines().find_map(|l| l.split_once(':').and_then(|(k, v)| k.eq_ignore_ascii_case("content-length").then(|| v.trim().parse().expect("cl")))).expect("cl");
            while body_buf.len() < header_end + cl {
                let n = tokio::time::timeout(Duration::from_secs(5), s2.read(&mut chunk)).await.expect("read body").expect("read body");
                body_buf.extend_from_slice(&chunk[..n]);
            }
            let posted: serde_json::Value = serde_json::from_slice(&body_buf[header_end..header_end + cl]).expect("json");
            s2.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n").await.expect("write 2");
            posted
        });
        let bridge = Arc::new(Bridge::new(format!("http://{new_addr}"), dir.join("bridge.token")));
        let job = bridge.next_search().await.expect("job");
        assert_eq!(job, NextSearch::Job { id: "job-1".to_string(), text: "google".to_string() });
        let found = vault.operator_search("google").await.expect("op search");
        bridge.reply_search("job-1", &serde_json::json!({ "ok": true, "results": found.results, "truncated": found.truncated })).await.expect("reply");
        let posted = hub_task.await.expect("hub captured");
        assert_eq!(posted["results"][0]["username"], "personal@gmail.com");
        assert_eq!(posted["results"][0]["previewFields"], serde_json::json!([
            { "field": "field:workspace", "kind": "text", "value": "home" },
            { "field": "field:primary", "kind": "boolean", "value": "true" }
        ]));
        let posted_str = posted.to_string();
        assert!(!posted_str.contains("SECRET_PW") && !posted_str.contains("SECRET_CUSTOM") && !posted_str.contains("no-agent-google"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn serve_bridge_search_loop_handles_jobs_and_locked_against_local_hub_and_create_refreshes_in_background() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let dir = std::env::temp_dir().join(format!("pi-dish-vault-loop-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        std::fs::write(dir.join("bridge.token"), "loop-tok\n").expect("token");
        let bw = dir.join("bw");
        let created_marker = dir.join("created");
        std::fs::write(
            &bw,
            r#"#!/bin/sh
dir=$(dirname "$0")
echo "$*" >> "$dir/calls"
case "$1 $2" in
  "list folders") echo '[{"id":"f-ac","name":"agent-created"},{"id":"f-deny","name":"no-agents"}]' ;;
  "list items")
    if [ -e "$dir/slow_list" ]; then sleep 0.25; fi
    if [ -e "$dir/created" ]; then
      echo '[{"id":"g1","name":"accounts.google.com","type":1,"folderId":null,"login":{"username":"p@gmail.com","password":"PW"}},{"id":"c-bg","name":"bg-created","type":1,"folderId":"f-ac","login":{"username":"bot@bg"}}]'
    else
      echo '[{"id":"g1","name":"accounts.google.com","type":1,"folderId":null,"login":{"username":"p@gmail.com","password":"PW"}}]'
    fi
    ;;
  "generate -ulns") echo "Ab1!Ab1!Ab1!Ab1!Ab1!Ab1!Ab1!Ab1!" ;;
  "create item") touch "$dir/created"; echo '{"id":"c-bg","name":"bg-created"}' ;;
  *) exit 1 ;;
esac
"#,
        )
        .expect("write stub");
        std::fs::set_permissions(&bw, std::fs::Permissions::from_mode(0o755)).expect("chmod stub");
        let vault = Arc::new(Vault::new(bw.to_string_lossy().into_owned(), DEFAULT_DENY_FOLDER.to_string(), DEFAULT_CREATE_FOLDER.to_string(), Some(SecretString::from("session-key"))));
        vault.refresh_index().await.expect("initial index");

        // Mutation checks: run the REAL `serve_bridge_search` loop against a local fake hub (unlocked AND locked!).
        let hub = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = hub.local_addr().expect("addr");
        let bridge = Arc::new(Bridge::new(format!("http://{addr}"), dir.join("bridge.token")));
        let loop_task = tokio::spawn(serve_bridge_search(vault.clone(), bridge.clone()));

        async fn read_http(sock: &mut tokio::net::TcpStream) -> (String, String) {
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            let header_end = loop {
                let n = tokio::time::timeout(Duration::from_secs(5), sock.read(&mut chunk)).await.expect("read timeout").expect("read");
                assert!(n > 0, "unexpected EOF");
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") { break pos + 4; }
            };
            let hdrs = String::from_utf8_lossy(&buf[..header_end]).into_owned();
            let cl: usize = hdrs.lines().find_map(|l| l.split_once(':').and_then(|(k, v)| k.eq_ignore_ascii_case("content-length").then(|| v.trim().parse().ok()).flatten())).unwrap_or(0);
            while buf.len() < header_end + cl {
                let n = tokio::time::timeout(Duration::from_secs(5), sock.read(&mut chunk)).await.expect("read body timeout").expect("read body");
                assert!(n > 0, "unexpected EOF body");
                buf.extend_from_slice(&chunk[..n]);
            }
            (hdrs, String::from_utf8_lossy(&buf[header_end..header_end + cl]).into_owned())
        }

        // Poll 1 (unlocked): deliver job -> real loop executes operator_search and POSTs rich results.
        let (mut s1, _) = tokio::time::timeout(Duration::from_secs(5), hub.accept()).await.expect("accept 1").expect("s1");
        let (h1, _) = read_http(&mut s1).await;
        assert!(h1.starts_with("GET /api/vault/bridge/search/next "));
        let job1 = r#"{"id":"real-loop-1","text":"google"}"#;
        s1.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{job1}", job1.len()).as_bytes()).await.expect("w1");

        let (mut s2, _) = tokio::time::timeout(Duration::from_secs(5), hub.accept()).await.expect("accept 2").expect("s2");
        let (h2, b2) = read_http(&mut s2).await;
        assert!(h2.starts_with("POST /api/vault/bridge/search/real-loop-1 "));
        let reply1: serde_json::Value = serde_json::from_str(&b2).expect("reply1 json");
        assert_eq!(reply1["ok"], true);
        assert_eq!(reply1["results"][0]["username"], "p@gmail.com");
        assert!(!b2.contains("\"PW\""));
        s2.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n").await.expect("w2");

        // Poll 2 (locked): real loop MUST reply ok: false, status: 409 (catches mutant answering ok: true when locked).
        vault.lock();
        let (mut s3, _) = tokio::time::timeout(Duration::from_secs(5), hub.accept()).await.expect("accept 3").expect("s3");
        let (h3, _) = read_http(&mut s3).await;
        assert!(h3.starts_with("GET /api/vault/bridge/search/next "));
        let job2 = r#"{"id":"real-loop-2","text":"google"}"#;
        s3.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{job2}", job2.len()).as_bytes()).await.expect("w3");

        let (mut s4, _) = tokio::time::timeout(Duration::from_secs(5), hub.accept()).await.expect("accept 4").expect("s4");
        let (h4, b4) = read_http(&mut s4).await;
        assert!(h4.starts_with("POST /api/vault/bridge/search/real-loop-2 "));
        let reply2: serde_json::Value = serde_json::from_str(&b4).expect("reply2 json");
        assert_eq!(reply2["ok"], false);
        assert_eq!(reply2["status"], 409);
        s4.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n").await.expect("w4");
        loop_task.abort();

        // F10: handle_create replies BEFORE the 250ms background index refresh completes, AND the background refresh itself populates the index before any search runs.
        let vault2 = Arc::new(Vault::new(bw.to_string_lossy().into_owned(), DEFAULT_DENY_FOLDER.to_string(), DEFAULT_CREATE_FOLDER.to_string(), Some(SecretString::from("session-key"))));
        vault2.refresh_index().await.expect("index2");
        std::fs::write(dir.join("slow_list"), "").expect("slow marker");
        std::fs::write(dir.join("calls"), "").expect("reset calls");
        let create_hub = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind create hub");
        let create_addr = create_hub.local_addr().expect("create addr");
        let approve_task = tokio::spawn(async move {
            let (mut s, _) = tokio::time::timeout(Duration::from_secs(5), create_hub.accept()).await.expect("accept create").expect("accept create");
            let _ = read_http(&mut s).await;
            let body = r#"{"status":"approved"}"#;
            s.write_all(format!("HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.expect("approve");
        });
        let create_bridge = Arc::new(Bridge::new(format!("http://{create_addr}"), dir.join("bridge.token")));
        let req = envelope::CreateEnvelope { name: "bg-created".to_string(), username: Some("bot@bg".to_string()), uri: None, length: 32, reason: None, session: None, timeout_sec: 60 };
        let (reply_tx, reply_rx) = oneshot::channel();
        let t0 = Instant::now();
        handle_create(&vault2, &create_bridge, Device { name: "desktop".to_string(), fingerprint: "aa".repeat(32) }, Ok(req), reply_tx).await;
        let ans = reply_rx.await.expect("create answer");
        let reply_elapsed = t0.elapsed();
        approve_task.await.expect("approve task");
        assert!(ans.approved && created_marker.exists());
        assert!(reply_elapsed < Duration::from_millis(200), "create replied after slow refresh: {reply_elapsed:?}");
        // Wait for the background refresh to complete WITHOUT calling operator_search first (catches mutant removing background refresh).
        let deadline = Instant::now() + Duration::from_secs(3);
        while !std::fs::read_to_string(dir.join("calls")).unwrap_or_default().lines().any(|l| l == "list items") {
            assert!(Instant::now() < deadline, "background refresh after create never ran");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        tokio::time::sleep(Duration::from_millis(280)).await;
        let calls_before_search = std::fs::read_to_string(dir.join("calls")).expect("calls");
        let found = vault2.operator_search("bg-created").await.expect("bg indexed");
        assert_eq!(found.results.len(), 1);
        assert_eq!(found.results[0].username.as_deref(), Some("bot@bg"));
        assert_eq!(std::fs::read_to_string(dir.join("calls")).expect("calls"), calls_before_search, "operator_search hit the background-built index without running bw");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
