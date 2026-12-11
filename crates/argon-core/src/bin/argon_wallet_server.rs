#![allow(linker_messages)]

#[cfg(not(target_os = "android"))]
mod desktop {
use argon_core::a2ui::{
    build_ai_reply_surface, build_command_proposal_surface, build_status_surface,
    A2UiClientEvent, A2UiMessage,
};
use argon_core::ai_engine;
use argon_core::chat_templates::format_tiyin_ru;
use argon_core::coarena::{
    share_wallet_context_enabled, CoarenaClient, CoarenaConfig, PRIVACY_HIDDEN_WALLET_CONTEXT_RU,
};
use argon_core::ecdsa_p256::{derive_spki_for_secret, sign_p256_sha256_der};
use argon_core::llm::has_prompt_injection_ru;
use argon_core::types::{AuthProof, CommandProposal, ParseTier, RailMode, TxOrigin};
use argon_core::ArgonCore;
use secrecy::{ExposeSecret, SecretBox};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const MAX_CONCURRENT_CONNECTIONS: usize = 32;
const MAX_REQ_BYTES: usize = 65_536;
const HTTP_WORKER_THREADS: usize = 32;

fn now_epoch_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(1_732_200_000)
}

/// Эфемерный демо-подписант ECDSA P-256 (генерируется в памяти на каждый запуск сервера).
/// Используется исключительно локальным демо-сервером `argon_wallet_server` для криптографического
/// подтверждения транзакций в соответствии с fail-closed проверкой `ArgonCore`.
struct DemoEcdsaSigner {
    secret_scalar_be: SecretBox<[u8; 32]>,
    public_key_der: Vec<u8>,
}

impl DemoEcdsaSigner {
    fn generate_ephemeral() -> Self {
        let mut hasher = Sha256::new();
        hasher.update(b"argon-wallet-server-ephemeral-p256-v1");
        hasher.update(Uuid::new_v4().as_bytes());
        hasher.update(Uuid::new_v4().as_bytes());
        hasher.update(std::process::id().to_le_bytes());
        hasher.update(now_epoch_secs().to_le_bytes());

        let secret_scalar_be = SecretBox::init_with_mut(|secret: &mut [u8; 32]| {
            *secret = hasher.finalize().into();
            // Гарантируем 1 <= secret < N (для P-256 порядок N > 2^255)
            secret[0] &= 0x7F;
            if secret.iter().all(|&b| b == 0) {
                secret[31] = 1;
            }
        });

        let public_key_der = derive_spki_for_secret(secret_scalar_be.expose_secret())
            .expect("Valid ephemeral P-256 secret scalar");
        Self {
            secret_scalar_be,
            public_key_der,
        }
    }

    fn public_key_der(&self) -> &[u8] {
        &self.public_key_der
    }

    fn sign_payload_hash_hex(&self, payload_hash: &str) -> Result<String, argon_core::error::CoreError> {
        let sig_der =
            sign_p256_sha256_der(self.secret_scalar_be.expose_secret(), payload_hash.as_bytes())?;
        Ok(hex::encode(sig_der))
    }
}

/// Ограничитель числа одновременных клиентских соединений (RAII-счётчик).
struct ConnectionPermit {
    active: Arc<AtomicUsize>,
}

impl ConnectionPermit {
    fn try_acquire(active: &Arc<AtomicUsize>, max_connections: usize) -> Option<Self> {
        loop {
            let current = active.load(Ordering::Acquire);
            if current >= max_connections {
                return None;
            }
            if active
                .compare_exchange(current, current + 1, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
            {
                return Some(Self {
                    active: Arc::clone(active),
                });
            }
        }
    }
}

impl Drop for ConnectionPermit {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::Release);
    }
}

fn confirm_with_demo_signature(
    core: &ArgonCore,
    signer: &DemoEcdsaSigner,
    pending_tx_id: String,
    payload_hash: String,
    now_ts: i64,
) -> Result<argon_core::types::TransactionReceipt, argon_core::error::CoreError> {
    let keystore_signature_hex = signer.sign_payload_hash_hex(&payload_hash)?;
    core.confirm_and_execute_tx(
        pending_tx_id,
        AuthProof::BiometricOrButtonConfirmed {
            signed_payload_hash: payload_hash,
            keystore_signature_hex,
        },
        now_ts,
    )
}

fn seed_figma_wallet(core: &ArgonCore, signer: &DemoEcdsaSigner) {
    let existing = core.list_user_cards().unwrap_or_default();
    if !existing.is_empty() {
        return;
    }

    let now_ts = now_epoch_secs();

    // 5 карт из Figma-дизайна (итоговый суммарный баланс после стартовых операций = 20 350 000 сум):
    // 1. Uzum Bank Visa (фиолетовая): стартовый 7 950 000 сум (+750k -250k = 8 450 000 сум)
    let c_uzum = core
        .add_user_card(
            "4187 8000 0000 4911".to_string(),
            795_000_000,
            true,
            now_ts - 86_400 * 10,
        )
        .expect("Seed Uzum card");

    // 2. Kapitalbank Visa Gold (золотая): 5 200 000 сум
    let c_kapital = core
        .add_user_card(
            "4062 2800 0000 1201".to_string(),
            520_000_000,
            false,
            now_ts - 86_400 * 9,
        )
        .expect("Seed Kapitalbank card");

    // 3. Monix Visa (мятная): 3 150 000 сум (4242 4242 4242 4242 из Figma)
    let c_monix = core
        .add_user_card(
            "4242 4242 4242 4242".to_string(),
            315_000_000,
            false,
            now_ts - 86_400 * 8,
        )
        .expect("Seed Monix card");

    // 4. TBC Bank Visa (полосатая бирюзовая): 2 300 000 сум
    let c_tbc = core
        .add_user_card(
            "4790 1200 0000 8856".to_string(),
            230_000_000,
            false,
            now_ts - 86_400 * 7,
        )
        .expect("Seed TBC card");

    // 5. Tez Visa (чёрная металлическая): 1 250 000 сум
    let c_tez = core
        .add_user_card(
            "4400 7700 0000 3315".to_string(),
            125_000_000,
            false,
            now_ts - 86_400 * 6,
        )
        .expect("Seed Tez card");

    // Контакты из Figma экранов Pay / Transactions + русские алиасы
    let _matteo = core
        .add_contact_with_aliases(
            "Matteo Ricci".to_string(),
            "8600 4900 0000 0000".to_string(),
            "tok_matteo_1720".to_string(),
            vec![
                "маттео".to_string(),
                "matteo".to_string(),
                "рикки".to_string(),
            ],
            now_ts - 86_400 * 5,
        )
        .expect("Seed Matteo Ricci");

    let eva = core
        .add_contact_with_aliases(
            "Eva Novak".to_string(),
            "9860 3500 0000 0009".to_string(),
            "tok_eva_novak".to_string(),
            vec![
                "ева".to_string(),
                "еве".to_string(),
                "eva".to_string(),
                "новак".to_string(),
            ],
            now_ts - 86_400 * 5,
        )
        .expect("Seed Eva Novak");

    let _henrik = core
        .add_contact_with_aliases(
            "Henrik Jansen".to_string(),
            "8600 1200 0000 0003".to_string(),
            "tok_henrik_jansen".to_string(),
            vec![
                "хенрик".to_string(),
                "генрих".to_string(),
                "henrik".to_string(),
            ],
            now_ts - 86_400 * 5,
        )
        .expect("Seed Henrik Jansen");

    let _dad = core
        .add_contact_with_aliases(
            "Папа".to_string(),
            "8600 4900 0000 0000".to_string(),
            "tok_dad".to_string(),
            vec![
                "папа".to_string(),
                "папе".to_string(),
                "отец".to_string(),
                "отцу".to_string(),
            ],
            now_ts - 86_400 * 5,
        )
        .expect("Seed Dad");

    let _brother = core
        .add_contact_with_aliases(
            "Брат Рустам".to_string(),
            "9860 3500 0000 0009".to_string(),
            "tok_brother_rustam".to_string(),
            vec![
                "брат".to_string(),
                "брату".to_string(),
                "рустам".to_string(),
                "рустаму".to_string(),
            ],
            now_ts - 86_400 * 5,
        )
        .expect("Seed Brother");

    // Стартовые операции из макетов Figma:
    // Today: Matteo Ricci (+ 750 000 сум, Received) и Eva Novak (- 250 000 сум, Paid) на карте Uzum
    let _ = core.record_incoming_transfer(
        c_uzum.id.clone(),
        "Matteo Ricci".to_string(),
        75_000_000,
        now_ts - 1_800,
    );

    if let Ok(prop_eva) = core.create_transfer_proposal_by_contact_id(
        c_uzum.id.clone(),
        eva.id.clone(),
        25_000_000,
        "Перевод 250000 сум".to_string(),
        TxOrigin::Text,
        now_ts - 3_600,
    ) {
        confirm_with_demo_signature(
            core,
            signer,
            prop_eva.id,
            prop_eva.payload_hash,
            now_ts - 3_590,
        )
        .expect("Seed Eva today tx must confirm with ECDSA signature");
    }

    // Yesterday: Henrik Jansen (+ 5 000 000 сум, Received) и Eva Novak (- 5 000 000 сум, Paid) на карте Kapitalbank
    let _ = core.record_incoming_transfer(
        c_kapital.id.clone(),
        "Henrik Jansen".to_string(),
        500_000_000,
        now_ts - 86_400 - 2_400,
    );
    if let Ok(prop_kap) = core.create_transfer_proposal_by_contact_id(
        c_kapital.id.clone(),
        eva.id.clone(),
        500_000_000,
        "Перевод 5000000 сум".to_string(),
        TxOrigin::Text,
        now_ts - 86_400 - 1_200,
    ) {
        confirm_with_demo_signature(
            core,
            signer,
            prop_kap.id,
            prop_kap.payload_hash,
            now_ts - 86_400 - 1_190,
        )
        .expect("Seed Kapitalbank tx must confirm with ECDSA signature");
    }

    // 19 November / архивные операции для остальных карт (с сохранением целевых балансов):
    let _ = core.record_incoming_transfer(
        c_monix.id.clone(),
        "Matteo Ricci".to_string(),
        120_000_000,
        now_ts - 86_400 * 3 - 900,
    );
    if let Ok(prop_monix) = core.create_transfer_proposal_by_contact_id(
        c_monix.id,
        eva.id.clone(),
        120_000_000,
        "Перевод 1200000 сум".to_string(),
        TxOrigin::Text,
        now_ts - 86_400 * 3 - 600,
    ) {
        confirm_with_demo_signature(
            core,
            signer,
            prop_monix.id,
            prop_monix.payload_hash,
            now_ts - 86_400 * 3 - 590,
        )
        .expect("Seed Monix tx must confirm with ECDSA signature");
    }

    let _ = core.record_incoming_transfer(
        c_tbc.id.clone(),
        "Henrik Jansen".to_string(),
        50_000_000,
        now_ts - 86_400 * 4 - 900,
    );
    if let Ok(prop_tbc) = core.create_transfer_proposal_by_contact_id(
        c_tbc.id,
        eva.id.clone(),
        50_000_000,
        "Перевод 500000 сум".to_string(),
        TxOrigin::Text,
        now_ts - 86_400 * 4 - 600,
    ) {
        confirm_with_demo_signature(
            core,
            signer,
            prop_tbc.id,
            prop_tbc.payload_hash,
            now_ts - 86_400 * 4 - 590,
        )
        .expect("Seed TBC tx must confirm with ECDSA signature");
    }

    let _ = core.record_incoming_transfer(
        c_tez.id.clone(),
        "Matteo Ricci".to_string(),
        45_000_000,
        now_ts - 86_400 * 5 - 900,
    );
    if let Ok(prop_tez) = core.create_transfer_proposal_by_contact_id(
        c_tez.id,
        eva.id,
        45_000_000,
        "Перевод 450000 сум".to_string(),
        TxOrigin::Text,
        now_ts - 86_400 * 5 - 600,
    ) {
        confirm_with_demo_signature(
            core,
            signer,
            prop_tez.id,
            prop_tez.payload_hash,
            now_ts - 86_400 * 5 - 590,
        )
        .expect("Seed Tez tx must confirm with ECDSA signature");
    }
}

#[derive(Debug, Serialize)]
struct WalletStateResponse {
    demo_mode: bool,
    rail_mode: String,
    privacy_context_shared: bool,
    total_balance_tiyin: i64,
    cards: Vec<argon_core::types::Card>,
    contacts: Vec<argon_core::types::ContactRecord>,
    transactions: Vec<argon_core::types::TransactionRecord>,
    chat_feed: Vec<argon_core::types::ChatItem>,
    recurring_bills: Vec<argon_core::types::RecurringBill>,
}

fn build_wallet_state(core: &ArgonCore) -> Result<WalletStateResponse, String> {
    let snap = core.get_wallet_snapshot().map_err(|e| e.to_string())?;
    let rail = core.get_rail_mode().unwrap_or(RailMode::Demo);
    let is_demo = matches!(rail, RailMode::Demo);

    Ok(WalletStateResponse {
        demo_mode: is_demo,
        rail_mode: if is_demo {
            "DEMO".to_string()
        } else {
            "SMART_HANDOFF".to_string()
        },
        privacy_context_shared: share_wallet_context_enabled(),
        total_balance_tiyin: snap.total_balance_tiyin,
        cards: snap.cards,
        contacts: snap.contacts,
        transactions: snap.transactions,
        chat_feed: snap.chat_feed,
        recurring_bills: snap.recurring_bills,
    })
}

#[derive(Debug, Deserialize)]
struct RailModeRequest {
    mode: String,
}

#[derive(Debug, Deserialize)]
struct CloudAiConfigRequest {
    api_key: Option<String>,
    base_url: Option<String>,
    model: Option<String>,
}

fn mask_api_key_str(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "•".repeat(chars.len());
    }
    let prefix: String = chars[..4].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}•••{suffix}")
}

fn build_desktop_ai_status_json(cfg: &CoarenaConfig) -> serde_json::Value {
    let configured = !cfg.api_key.trim().is_empty();
    json!({
        "is_native_android": false,
        "llm_status": "not_loaded",
        "loaded_model_id": null,
        "llm_error": null,
        "recommended_model_id": null,
        "available_models": [],
        "all_models": [],
        "recommended_bundle_ids": [],
        "vad_installed": false,
        "vad_model_id": null,
        "stt_installed": false,
        "stt_ready": false,
        "stt_model_id": null,
        "speaker_onnx_installed": false,
        "speaker_onnx_ready": false,
        "speaker_model_id": null,
        "ocr_installed": false,
        "ocr_ready": false,
        "download_state": "idle",
        "download_model_id": null,
        "downloaded_bytes": 0,
        "total_bytes": 0,
        "download_error": null,
        "queue_index": 0,
        "queue_total": 0,
        "download_speed_bps": 0,
        "network_state": "UNMETERED",
        "storage_available_bytes": 0,
        "storage_required_bytes": 0,
        "storage_sufficient": true,
        "cloud_configured": configured,
        "cloud_base_url": cfg.base_url,
        "cloud_model": cfg.model,
        "cloud_key_masked": mask_api_key_str(&cfg.api_key)
    })
}

#[derive(Debug, Deserialize)]
struct SelectCardRequest {
    card_id: String,
}

#[derive(Debug, Deserialize)]
struct TransferRequest {
    source_card_id: String,
    contact_id: String,
    amount_tiyin: i64,
    note: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CommandRequest {
    source_card_id: String,
    command_ru: String,
}

#[derive(Debug, Deserialize)]
struct ConfirmPendingRequest {
    pending_tx_id: String,
    payload_hash: String,
}

#[derive(Debug, Deserialize)]
struct FeedbackRequest {
    request_id: String,
    rating: String,
    comment: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AddCardRequest {
    raw_pan: String,
    initial_balance_tiyin: Option<i64>,
    is_default: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct DeleteCardRequest {
    card_id: String,
}

#[derive(Debug, Deserialize)]
struct TopUpRequest {
    card_id: String,
    amount_tiyin: i64,
    sender_display: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AddContactRequest {
    display_name: String,
    raw_card_pan: String,
    aliases_ru: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
struct CreateBillRequest {
    title: String,
    category: Option<String>,
    recipient_display: Option<String>,
    amount_tiyin: i64,
    due_day_of_month: i32,
}

fn safe_wallet_context(core: &ArgonCore) -> String {
    safe_wallet_context_with_opt_in(core, share_wallet_context_enabled())
}

fn safe_wallet_context_with_opt_in(core: &ArgonCore, share_enabled: bool) -> String {
    if !share_enabled {
        return PRIVACY_HIDDEN_WALLET_CONTEXT_RU.to_string();
    }
    let cards = core.list_user_cards().unwrap_or_default();
    let total_sum = cards
        .iter()
        .map(|c| c.balance_tiyin)
        .fold(0i64, i64::saturating_add)
        / 100;
    let cards_summary = cards
        .into_iter()
        .map(|c| {
            let bank = c.issuer_name.as_deref().unwrap_or("Карта");
            format!("{bank} (*{}): {} сум", c.card_last4, c.balance_tiyin / 100)
        })
        .collect::<Vec<_>>()
        .join(", ");
    format!("Общий баланс: {total_sum} сум. Карты: {cards_summary}.")
}

fn status_line_for(status: u16) -> &'static str {
    match status {
        200 => "200 OK",
        204 => "204 No Content",
        400 => "400 Bad Request",
        403 => "403 Forbidden",
        404 => "404 Not Found",
        405 => "405 Method Not Allowed",
        413 => "413 Payload Too Large",
        429 => "429 Too Many Requests",
        500 => "500 Internal Server Error",
        502 => "502 Bad Gateway",
        503 => "503 Service Unavailable",
        _ => "500 Internal Server Error",
    }
}

fn is_allowed_localhost_origin(origin: &str, bound_port: u16) -> bool {
    let trimmed = origin.trim();
    trimmed == format!("http://127.0.0.1:{bound_port}")
        || trimmed == format!("http://localhost:{bound_port}")
}

fn make_header(name: &str, value: &str) -> tiny_http::Header {
    tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes())
        .expect("Valid HTTP response header")
}

fn request_header<'a>(request: &'a tiny_http::Request, name: &'static str) -> Option<&'a str> {
    request
        .headers()
        .iter()
        .find(|h| h.field.equiv(name))
        .map(|h| h.value.as_str().trim())
        .filter(|s| !s.is_empty())
}

fn respond_json(
    request: tiny_http::Request,
    status: u16,
    allowed_origin: Option<&str>,
    body: &serde_json::Value,
) {
    let payload = serde_json::to_vec(body).unwrap_or_default();
    let mut resp = tiny_http::Response::from_data(payload)
        .with_status_code(tiny_http::StatusCode(status))
        .with_header(make_header("Content-Type", "application/json; charset=utf-8"))
        .with_header(make_header("X-Content-Type-Options", "nosniff"))
        .with_header(make_header("Referrer-Policy", "no-referrer"))
        .with_header(make_header("Vary", "Origin"));
    if let Some(origin) = allowed_origin {
        resp = resp
            .with_header(make_header("Access-Control-Allow-Origin", origin))
            .with_header(make_header(
                "Access-Control-Allow-Methods",
                "GET, POST, OPTIONS",
            ))
            .with_header(make_header("Access-Control-Allow-Headers", "Content-Type"));
    }
    let _ = request.respond(resp);
}

fn send_503_overflow(stream: &mut TcpStream) {
    let payload = serde_json::to_vec(&json!({
        "error": "Service unavailable: too many concurrent connections"
    }))
    .unwrap_or_default();
    let status_text = status_line_for(503);
    let header = format!(
        "HTTP/1.1 {status_text}\r\nContent-Type: application/json; charset=utf-8\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nVary: Origin\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        payload.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(&payload);
    let _ = stream.flush();
    let _ = stream.shutdown(Shutdown::Write);
}

fn content_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

fn find_static_asset(root: Option<&Path>, rel_path: &str) -> Option<PathBuf> {
    let canon_root = root?;
    let canon_path = std::fs::canonicalize(canon_root.join(rel_path)).ok()?;
    if canon_path.starts_with(canon_root) && canon_path.is_file() {
        Some(canon_path)
    } else {
        None
    }
}

fn serve_static_file(
    request: tiny_http::Request,
    canon_ui_dist_root: Option<&Path>,
    canon_ui_root: Option<&Path>,
    req_path: &str,
    allowed_origin: Option<&str>,
) {
    let clean_rel = req_path.trim_start_matches('/');
    let rel_path = if clean_rel.is_empty() {
        "index.html"
    } else {
        clean_rel
    };

    if rel_path.contains("..") || rel_path.contains('\\') || rel_path.starts_with('/') {
        respond_json(
            request,
            400,
            allowed_origin,
            &json!({ "error": "Invalid path" }),
        );
        return;
    }

    if canon_ui_dist_root.is_none() && canon_ui_root.is_none() {
        respond_json(
            request,
            500,
            allowed_origin,
            &json!({ "error": "UI root unavailable" }),
        );
        return;
    }

    let Some(canon_path) = find_static_asset(canon_ui_dist_root, rel_path)
        .or_else(|| find_static_asset(canon_ui_root, rel_path))
    else {
        respond_json(
            request,
            404,
            allowed_origin,
            &json!({ "error": "Not found", "path": rel_path }),
        );
        return;
    };

    if let Ok(file) = std::fs::File::open(&canon_path) {
        let ctype = content_type_for(&canon_path);
        let resp = tiny_http::Response::from_file(file)
            .with_status_code(tiny_http::StatusCode(200))
            .with_header(make_header("Content-Type", ctype))
            .with_header(make_header("X-Content-Type-Options", "nosniff"))
            .with_header(make_header("Referrer-Policy", "no-referrer"))
            .with_header(make_header("Cache-Control", "no-cache"));
        let _ = request.respond(resp);
    } else {
        respond_json(
            request,
            404,
            allowed_origin,
            &json!({ "error": "Not found", "path": rel_path }),
        );
    }
}

fn read_request_body_bounded(request: &mut tiny_http::Request) -> Result<String, &'static str> {
    if request
        .body_length()
        .is_some_and(|len| len > MAX_REQ_BYTES)
    {
        return Err("Request body too large");
    }
    let mut body_buf = Vec::new();
    let limit = (MAX_REQ_BYTES + 1) as u64;
    if request
        .as_reader()
        .take(limit)
        .read_to_end(&mut body_buf)
        .is_err()
    {
        return Ok(String::new());
    }
    if body_buf.len() > MAX_REQ_BYTES {
        return Err("Request exceeds 64 KiB limit");
    }
    Ok(String::from_utf8_lossy(&body_buf).into_owned())
}

fn is_known_api_route(path: &str) -> bool {
    matches!(
        path,
        "/api/state"
            | "/api/select-card"
            | "/api/cards"
            | "/api/cards/delete"
            | "/api/topup"
            | "/api/contacts"
            | "/api/analytics"
            | "/api/bills"
            | "/api/transfer"
            | "/api/command"
            | "/api/a2ui/action"
            | "/api/feedback"
            | "/api/coarena/models"
            | "/api/confirm-pending"
            | "/api/rail-mode"
            | "/api/ai/status"
            | "/api/ai/cloud-config"
            | "/api/models/status"
            | "/api/models/test"
            | "/api/system/permissions"
            | "/api/notifications/test-ingest"
            | "/api/voice/speaker-status"
            | "/api/qr/record-receipt"
            | "/api/chat-feed"
    )
}

fn ctx_str<'a>(
    ctx: &'a serde_json::Map<String, serde_json::Value>,
    key: &str,
) -> Option<&'a str> {
    ctx.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn ctx_i64(ctx: &serde_json::Map<String, serde_json::Value>, key: &str) -> Option<i64> {
    ctx.get(key).and_then(|v| {
        v.as_i64()
            .or_else(|| v.as_f64().filter(|n| n.is_finite()).map(|n| n.round() as i64))
            .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
    })
}

fn handle_request(
    mut request: tiny_http::Request,
    core: &ArgonCore,
    signer: &DemoEcdsaSigner,
    coarena_lock: &RwLock<Arc<CoarenaClient>>,
    canon_ui_dist_root: Option<&Path>,
    canon_ui_root: Option<&Path>,
    bound_port: u16,
) {
    let coarena = Arc::clone(&*coarena_lock.read().unwrap_or_else(|e| e.into_inner()));
    let origin_header = request_header(&request, "Origin").map(ToString::to_string);
    let origin_is_cross_site = origin_header
        .as_deref()
        .is_some_and(|o| !is_allowed_localhost_origin(o, bound_port));
    let allowed_origin_owned = origin_header
        .as_deref()
        .filter(|o| is_allowed_localhost_origin(o, bound_port))
        .map(ToString::to_string);
    let allowed_origin = allowed_origin_owned.as_deref();

    let method = request.method().as_str().to_string();
    let path = request
        .url()
        .split('?')
        .next()
        .unwrap_or("/")
        .to_string();

    if method == "OPTIONS" {
        if origin_is_cross_site {
            respond_json(
                request,
                403,
                None,
                &json!({ "error": "Cross-origin preflight forbidden" }),
            );
            return;
        }
        respond_json(request, 200, allowed_origin, &json!({ "ok": true }));
        return;
    }

    if method == "POST" && origin_is_cross_site {
        respond_json(
            request,
            403,
            None,
            &json!({ "error": "Cross-origin POST request forbidden" }),
        );
        return;
    }

    let body_owned = match read_request_body_bounded(&mut request) {
        Ok(b) => b,
        Err(msg) => {
            respond_json(request, 413, allowed_origin, &json!({ "error": msg }));
            return;
        }
    };
    let body_str = body_owned.as_str();

    match (method.as_str(), path.as_str()) {
        ("GET", "/api/state") => match build_wallet_state(core) {
            Ok(st) => match serde_json::to_value(st) {
                Ok(val) => respond_json(request, 200, allowed_origin, &val),
                Err(e) => respond_json(
                    request,
                    500,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            },
            Err(e) => respond_json(request, 500, allowed_origin, &json!({ "error": e })),
        },
        ("POST", "/api/select-card") => {
            let parsed: Result<SelectCardRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => match core.set_default_card(req.card_id) {
                    Ok(active_card) => match build_wallet_state(core) {
                        Ok(state) => respond_json(
                            request,
                            200,
                            allowed_origin,
                            &json!({
                                "active_card": active_card,
                                "state": state
                            }),
                        ),
                        Err(e) => {
                            respond_json(request, 500, allowed_origin, &json!({ "error": e }))
                        }
                    },
                    Err(e) => respond_json(
                        request,
                        400,
                        allowed_origin,
                        &json!({ "error": e.to_string() }),
                    ),
                },
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        ("POST", "/api/cards") => {
            let parsed: Result<AddCardRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => {
                    let initial_balance_tiyin = req.initial_balance_tiyin.unwrap_or(0);
                    if initial_balance_tiyin < 0 {
                        respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": "initial_balance_tiyin must be >= 0" }),
                        );
                        return;
                    }
                    let now_ts = now_epoch_secs();
                    match core.add_user_card(
                        req.raw_pan,
                        initial_balance_tiyin,
                        req.is_default.unwrap_or(false),
                        now_ts,
                    ) {
                        Ok(card) => match build_wallet_state(core) {
                            Ok(state) => respond_json(
                                request,
                                200,
                                allowed_origin,
                                &json!({
                                    "card": card,
                                    "state": state
                                }),
                            ),
                            Err(e) => {
                                respond_json(request, 500, allowed_origin, &json!({ "error": e }))
                            }
                        },
                        Err(e) => respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": e.to_string() }),
                        ),
                    }
                }
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        ("POST", "/api/cards/delete") => {
            let parsed: Result<DeleteCardRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => match core.delete_user_card(req.card_id) {
                    Ok(()) => match build_wallet_state(core) {
                        Ok(state) => respond_json(
                            request,
                            200,
                            allowed_origin,
                            &json!({
                                "ok": true,
                                "state": state
                            }),
                        ),
                        Err(e) => {
                            respond_json(request, 500, allowed_origin, &json!({ "error": e }))
                        }
                    },
                    Err(e) => respond_json(
                        request,
                        400,
                        allowed_origin,
                        &json!({ "error": e.to_string() }),
                    ),
                },
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        ("POST", "/api/topup") => {
            let parsed: Result<TopUpRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => {
                    if req.amount_tiyin <= 0 {
                        respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": "amount_tiyin must be > 0" }),
                        );
                        return;
                    }
                    let now_ts = now_epoch_secs();
                    let sender = req
                        .sender_display
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Пополнение счёта")
                        .to_string();
                    match core.record_incoming_transfer(
                        req.card_id,
                        sender,
                        req.amount_tiyin,
                        now_ts,
                    ) {
                        Ok(receipt) => match build_wallet_state(core) {
                            Ok(state) => respond_json(
                                request,
                                200,
                                allowed_origin,
                                &json!({
                                    "receipt": receipt,
                                    "state": state
                                }),
                            ),
                            Err(e) => {
                                respond_json(request, 500, allowed_origin, &json!({ "error": e }))
                            }
                        },
                        Err(e) => respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": e.to_string() }),
                        ),
                    }
                }
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        ("POST", "/api/contacts") => {
            let parsed: Result<AddContactRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => {
                    let display_name = req.display_name.trim().to_string();
                    if display_name.is_empty() {
                        respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": "display_name must not be empty" }),
                        );
                        return;
                    }
                    let now_ts = now_epoch_secs();
                    let card_token = format!("tok_{}", Uuid::new_v4().simple());
                    let aliases = req.aliases_ru.unwrap_or_else(|| vec![display_name.to_lowercase()]);
                    match core.add_contact_with_aliases(
                        display_name,
                        req.raw_card_pan,
                        card_token,
                        aliases,
                        now_ts,
                    ) {
                        Ok(contact) => match build_wallet_state(core) {
                            Ok(state) => respond_json(
                                request,
                                200,
                                allowed_origin,
                                &json!({
                                    "contact": contact,
                                    "state": state
                                }),
                            ),
                            Err(e) => {
                                respond_json(request, 500, allowed_origin, &json!({ "error": e }))
                            }
                        },
                        Err(e) => respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": e.to_string() }),
                        ),
                    }
                }
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        ("GET", "/api/analytics") => {
            let now_ts = now_epoch_secs();
            match (
                core.get_monthly_spend_by_category(now_ts),
                core.list_recent_transactions(200),
            ) {
                (Ok(categories), Ok(txs)) => {
                    let mut total_income_tiyin: i64 = 0;
                    let mut total_spend_tiyin: i64 = 0;
                    let mut weekly_buckets = [0i64; 4];
                    let week_secs = 7 * 86_400;

                    for tx in &txs {
                        if tx.status != "COMPLETED" {
                            continue;
                        }
                        if tx.direction == "INFLOW" {
                            total_income_tiyin = total_income_tiyin.saturating_add(tx.amount_tiyin);
                        } else if tx.direction == "OUTFLOW" {
                            total_spend_tiyin = total_spend_tiyin.saturating_add(tx.amount_tiyin);
                            let age = (now_ts - tx.occurred_at).max(0);
                            let bucket_from_now = age / week_secs;
                            if bucket_from_now < 4 {
                                let idx = 3 - (bucket_from_now as usize);
                                weekly_buckets[idx] =
                                    weekly_buckets[idx].saturating_add(tx.amount_tiyin);
                            }
                        }
                    }

                    let weekly_spend = vec![
                        json!({ "id": "w1", "label": "1 нед", "amount_tiyin": weekly_buckets[0] }),
                        json!({ "id": "w2", "label": "2 нед", "amount_tiyin": weekly_buckets[1] }),
                        json!({ "id": "w3", "label": "3 нед", "amount_tiyin": weekly_buckets[2] }),
                        json!({ "id": "w4", "label": "4 нед", "amount_tiyin": weekly_buckets[3] }),
                    ];

                    respond_json(
                        request,
                        200,
                        allowed_origin,
                        &json!({
                            "categories": categories,
                            "total_income_tiyin": total_income_tiyin,
                            "total_spend_tiyin": total_spend_tiyin,
                            "weekly_spend": weekly_spend
                        }),
                    );
                }
                (Err(e), _) | (_, Err(e)) => respond_json(
                    request,
                    500,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        ("POST", "/api/bills") => {
            let parsed: Result<CreateBillRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => {
                    let title = req.title.trim().to_string();
                    if title.is_empty() {
                        respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": "title must not be empty" }),
                        );
                        return;
                    }
                    if req.amount_tiyin <= 0 {
                        respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": "amount_tiyin must be > 0" }),
                        );
                        return;
                    }
                    if !(1..=31).contains(&req.due_day_of_month) {
                        respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": "due_day_of_month must be in 1..=31" }),
                        );
                        return;
                    }
                    let now_ts = now_epoch_secs();
                    let next_due_at = match core.compute_next_due_at(req.due_day_of_month, now_ts) {
                        Ok(ts) => ts,
                        Err(e) => {
                            respond_json(
                                request,
                                400,
                                allowed_origin,
                                &json!({ "error": e.to_string() }),
                            );
                            return;
                        }
                    };
                    let category = req
                        .category
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("OTHER")
                        .to_string();
                    let recipient_display = req
                        .recipient_display
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&title)
                        .to_string();
                    let recipient_token = format!("bill_token:{}", category.to_lowercase());
                    match core.confirm_schedule_bill_proposal(
                        title,
                        category,
                        recipient_display,
                        recipient_token,
                        req.amount_tiyin,
                        req.due_day_of_month,
                        next_due_at,
                    ) {
                        Ok(bill) => match build_wallet_state(core) {
                            Ok(state) => respond_json(
                                request,
                                200,
                                allowed_origin,
                                &json!({
                                    "bill": bill,
                                    "state": state
                                }),
                            ),
                            Err(e) => {
                                respond_json(request, 500, allowed_origin, &json!({ "error": e }))
                            }
                        },
                        Err(e) => respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": e.to_string() }),
                        ),
                    }
                }
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        ("POST", "/api/transfer") => {
            let parsed: Result<TransferRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => {
                    let now_ts = now_epoch_secs();
                    let uzs_whole = req.amount_tiyin / 100;
                    let raw_text = match &req.note {
                        Some(note) if !note.trim().is_empty() => {
                            format!("Перевод {uzs_whole} сум ({})", note.trim())
                        }
                        _ => format!("Перевод {uzs_whole} сум"),
                    };
                    match core.create_transfer_proposal_by_contact_id(
                        req.source_card_id,
                        req.contact_id,
                        req.amount_tiyin,
                        raw_text,
                        TxOrigin::Text,
                        now_ts,
                    ) {
                        Ok(pending) => match confirm_with_demo_signature(
                            core,
                            signer,
                            pending.id,
                            pending.payload_hash,
                            now_ts + 1,
                        ) {
                            Ok(receipt) => match build_wallet_state(core) {
                                Ok(state) => respond_json(
                                    request,
                                    200,
                                    allowed_origin,
                                    &json!({
                                        "receipt": receipt,
                                        "state": state
                                    }),
                                ),
                                Err(e) => respond_json(
                                    request,
                                    500,
                                    allowed_origin,
                                    &json!({ "error": e }),
                                ),
                            },
                            Err(e) => respond_json(
                                request,
                                400,
                                allowed_origin,
                                &json!({ "error": e.to_string() }),
                            ),
                        },
                        Err(e) => respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": e.to_string() }),
                        ),
                    }
                }
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        ("POST", "/api/command") => {
            let parsed: Result<CommandRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => {
                    let now_ts = now_epoch_secs();
                    if has_prompt_injection_ru(&req.command_ru) {
                        respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": "Запрос отклонён системой безопасности ArgonCore." }),
                        );
                        return;
                    }

                    let mut coarena_req_id: Option<String> = None;
                    let mut coarena_model: Option<String> = None;
                    let mut coarena_raw_json: Option<String> = None;
                    let mut coarena_latency_ms: u32 = 0;

                    let has_coarena_key = coarena.has_api_key();
                    if has_coarena_key && ai_engine::parse_command_tier0_ru(&req.command_ru).is_err() {
                        if let Ok(intent_res) = coarena.parse_intent_v2_ru(&req.command_ru) {
                            coarena_req_id = Some(intent_res.request_id);
                            coarena_model = Some(intent_res.model);
                            coarena_raw_json = Some(intent_res.raw_json);
                            coarena_latency_ms = intent_res.latency_ms;
                        }
                    }

                    let ext_tier1 = match (&coarena_model, &coarena_raw_json) {
                        (Some(m), Some(j)) => Some((m.as_str(), j.as_str(), coarena_latency_ms)),
                        _ => None,
                    };

                    match core.propose_command_with_external_tier1_ru(
                        req.source_card_id,
                        req.command_ru.clone(),
                        TxOrigin::Text,
                        now_ts,
                        ext_tier1,
                    ) {
                        Ok(proposal) => {
                            let a2ui_messages = build_command_proposal_surface(
                                "assistant_proposal",
                                &proposal,
                                coarena_req_id.as_deref(),
                                coarena_model.as_deref(),
                            );
                            match proposal {
                                CommandProposal::PaymentProposed {
                                    pending_tx,
                                    summary_ru,
                                    ..
                                } => respond_json(
                                    request,
                                    200,
                                    allowed_origin,
                                    &json!({
                                        "kind": "PENDING_PAYMENT",
                                        "summary_ru": summary_ru,
                                        "pending_tx": pending_tx,
                                        "request_id": coarena_req_id,
                                        "model": coarena_model,
                                        "a2ui_messages": a2ui_messages
                                    }),
                                ),
                                CommandProposal::SpendSummary {
                                    category,
                                    total_amount_tiyin,
                                    summary_ru,
                                    ..
                                } => respond_json(
                                    request,
                                    200,
                                    allowed_origin,
                                    &json!({
                                        "kind": "SPEND_REPORT",
                                        "category": category,
                                        "total_amount_tiyin": total_amount_tiyin,
                                        "summary_ru": summary_ru,
                                        "request_id": coarena_req_id,
                                        "model": coarena_model,
                                        "a2ui_messages": a2ui_messages
                                    }),
                                ),
                                CommandProposal::Disambiguation {
                                    alias,
                                    candidates,
                                    amount_tiyin,
                                    ..
                                } => respond_json(
                                    request,
                                    200,
                                    allowed_origin,
                                    &json!({
                                        "kind": "DISAMBIGUATION",
                                        "alias": alias,
                                        "candidates": candidates,
                                        "amount_tiyin": amount_tiyin,
                                        "summary_ru": format!("Найдено несколько контактов для «{alias}». Уточните имя получателя."),
                                        "request_id": coarena_req_id,
                                        "model": coarena_model,
                                        "a2ui_messages": a2ui_messages
                                    }),
                                ),
                                CommandProposal::BillScheduleProposed { summary_ru, .. } => {
                                    respond_json(
                                        request,
                                        200,
                                        allowed_origin,
                                        &json!({
                                            "kind": "BILL_SCHEDULE",
                                            "summary_ru": summary_ru,
                                            "request_id": coarena_req_id,
                                            "model": coarena_model,
                                            "a2ui_messages": a2ui_messages
                                        }),
                                    )
                                }
                                CommandProposal::NeedsClarification { question_ru } => {
                                    let is_non_financial = coarena_raw_json
                                        .as_deref()
                                        .and_then(|j| serde_json::from_str::<serde_json::Value>(j).ok())
                                        .is_some_and(|v| {
                                            v.get("intent")
                                                .and_then(|s| s.as_str())
                                                .is_some_and(|s| s.eq_ignore_ascii_case("UNKNOWN"))
                                                || (v.get("tool").and_then(|s| s.as_str())
                                                    == Some("ask_clarification")
                                                    && v.get("reason").and_then(|s| s.as_str())
                                                        == Some("NOT_FINANCIAL"))
                                        });

                                    if has_coarena_key
                                        && (is_non_financial || coarena_raw_json.is_none())
                                    {
                                        if let Ok(reply) = coarena.chat_assistant_ru(
                                            &req.command_ru,
                                            &safe_wallet_context(core),
                                        ) {
                                            let ai_a2ui = build_ai_reply_surface(
                                                "assistant_proposal",
                                                &reply.content,
                                                Some(&reply.request_id),
                                                Some(&reply.model),
                                            );
                                            respond_json(
                                                request,
                                                200,
                                                allowed_origin,
                                                &json!({
                                                    "kind": "AI_REPLY",
                                                    "summary_ru": reply.content,
                                                    "request_id": reply.request_id,
                                                    "model": reply.model,
                                                    "a2ui_messages": ai_a2ui
                                                }),
                                            );
                                            return;
                                        }
                                    }

                                    respond_json(
                                        request,
                                        200,
                                        allowed_origin,
                                        &json!({
                                            "kind": "NEEDS_CLARIFICATION",
                                            "summary_ru": question_ru,
                                            "request_id": coarena_req_id,
                                            "model": coarena_model,
                                            "a2ui_messages": a2ui_messages
                                        }),
                                    )
                                }
                            }
                        }
                        Err(e) => respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": e.to_string() }),
                        ),
                    }
                }
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        ("POST", "/api/a2ui/action") => {
            let parsed: Result<A2UiClientEvent, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(evt) => {
                    let action = evt.user_action;
                    let surface_id = if action.surface_id.trim().is_empty() {
                        "assistant_proposal".to_string()
                    } else {
                        action.surface_id.clone()
                    };
                    let ctx = &action.context;
                    let now_ts = now_epoch_secs();

                    match action.name.as_str() {
                        "confirm_payment" => {
                            let Some(pending_tx_id) = ctx_str(ctx, "pending_tx_id") else {
                                respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "Missing pending_tx_id in A2UI context" }),
                                );
                                return;
                            };
                            let Some(payload_hash) = ctx_str(ctx, "payload_hash") else {
                                respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "Missing payload_hash in A2UI context" }),
                                );
                                return;
                            };
                            match confirm_with_demo_signature(
                                core,
                                signer,
                                pending_tx_id.to_string(),
                                payload_hash.to_string(),
                                now_ts,
                            ) {
                                Ok(receipt) => match build_wallet_state(core) {
                                    Ok(state) => {
                                        let mut msgs = vec![A2UiMessage::DeleteSurface {
                                            surface_id: surface_id.clone(),
                                        }];
                                        msgs.extend(build_status_surface(
                                            &surface_id,
                                            "Готово",
                                            &format!(
                                                "Перевод на {} исполнен в ArgonCore.",
                                                format_tiyin_ru(receipt.amount_tiyin)
                                            ),
                                            "success",
                                        ));
                                        respond_json(
                                            request,
                                            200,
                                            allowed_origin,
                                            &json!({
                                                "ok": true,
                                                "kind": "EXECUTED",
                                                "receipt": receipt,
                                                "state": state,
                                                "a2ui_messages": msgs
                                            }),
                                        );
                                    }
                                    Err(e) => respond_json(
                                        request,
                                        500,
                                        allowed_origin,
                                        &json!({ "error": e }),
                                    ),
                                },
                                Err(e) => respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": e.to_string() }),
                                ),
                            }
                        }
                        "cancel_payment" => {
                            let Some(pending_tx_id) = ctx_str(ctx, "pending_tx_id") else {
                                respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "Missing pending_tx_id in A2UI context" }),
                                );
                                return;
                            };
                            match core.cancel_pending_tx(pending_tx_id.to_string()) {
                                Ok(()) => {
                                    let mut msgs = vec![A2UiMessage::DeleteSurface {
                                        surface_id: surface_id.clone(),
                                    }];
                                    msgs.extend(build_status_surface(
                                        &surface_id,
                                        "Отменено",
                                        "Подготовленный платёж отменён.",
                                        "info",
                                    ));
                                    respond_json(
                                        request,
                                        200,
                                        allowed_origin,
                                        &json!({
                                            "ok": true,
                                            "kind": "CANCELLED",
                                            "a2ui_messages": msgs
                                        }),
                                    );
                                }
                                Err(e) => respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": e.to_string() }),
                                ),
                            }
                        }
                        "cancel_proposal" => {
                            let mut msgs = vec![A2UiMessage::DeleteSurface {
                                surface_id: surface_id.clone(),
                            }];
                            msgs.extend(build_status_surface(
                                &surface_id,
                                "Закрыто",
                                "Предложение отменено.",
                                "info",
                            ));
                            respond_json(
                                request,
                                200,
                                allowed_origin,
                                &json!({
                                    "ok": true,
                                    "kind": "CANCELLED",
                                    "a2ui_messages": msgs
                                }),
                            );
                        }
                        "select_contact" => {
                            let Some(contact_id) = ctx_str(ctx, "contact_id") else {
                                respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "Missing contact_id in A2UI context" }),
                                );
                                return;
                            };
                            let Some(amount_tiyin) = ctx_i64(ctx, "amount_tiyin") else {
                                respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "Missing amount_tiyin in A2UI context" }),
                                );
                                return;
                            };
                            let resolved_card_id = ctx_str(ctx, "source_card_id")
                                .map(ToString::to_string)
                                .or_else(|| {
                                    core.list_user_cards().ok().and_then(|cards| {
                                        cards
                                            .iter()
                                            .find(|c| c.is_default)
                                            .or_else(|| cards.first())
                                            .map(|c| c.id.clone())
                                    })
                                });
                            let Some(source_card_id) = resolved_card_id else {
                                respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "No user card available" }),
                                );
                                return;
                            };
                            let display_name = ctx_str(ctx, "display_name").unwrap_or("получателю");
                            let raw_command_ru = ctx_str(ctx, "raw_command_ru")
                                .map(ToString::to_string)
                                .unwrap_or_else(|| {
                                    format!("Перевод {} сум для {display_name}", amount_tiyin / 100)
                                });
                            match core.create_transfer_proposal_by_contact_id(
                                source_card_id,
                                contact_id.to_string(),
                                amount_tiyin,
                                raw_command_ru,
                                TxOrigin::Text,
                                now_ts,
                            ) {
                                Ok(pending_tx) => {
                                    let summary_ru = format!(
                                        "Подготовлен перевод {} для «{}»",
                                        format_tiyin_ru(pending_tx.amount_tiyin),
                                        pending_tx.recipient_display
                                    );
                                    let proposal = CommandProposal::PaymentProposed {
                                        pending_tx: pending_tx.clone(),
                                        summary_ru: summary_ru.clone(),
                                        tier: ParseTier::Tier0,
                                    };
                                    let msgs = build_command_proposal_surface(
                                        &surface_id,
                                        &proposal,
                                        None,
                                        None,
                                    );
                                    respond_json(
                                        request,
                                        200,
                                        allowed_origin,
                                        &json!({
                                            "ok": true,
                                            "kind": "PENDING_PAYMENT",
                                            "summary_ru": summary_ru,
                                            "pending_tx": pending_tx,
                                            "a2ui_messages": msgs
                                        }),
                                    );
                                }
                                Err(e) => respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": e.to_string() }),
                                ),
                            }
                        }
                        "confirm_bill_schedule" => {
                            let Some(title) = ctx_str(ctx, "title") else {
                                respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "Missing title in A2UI context" }),
                                );
                                return;
                            };
                            let category = ctx_str(ctx, "category").unwrap_or("OTHER");
                            let recipient_display =
                                ctx_str(ctx, "recipient_display").unwrap_or(title);
                            let recipient_token =
                                ctx_str(ctx, "recipient_token").unwrap_or("bill_token:other");
                            let Some(amount_tiyin) = ctx_i64(ctx, "amount_tiyin") else {
                                respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "Missing amount_tiyin in A2UI context" }),
                                );
                                return;
                            };
                            let raw_due_day = ctx_i64(ctx, "due_day_of_month").unwrap_or(1);
                            let Ok(due_day) = i32::try_from(raw_due_day) else {
                                respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "Invalid due_day_of_month in A2UI context" }),
                                );
                                return;
                            };
                            if !(1..=31).contains(&due_day) {
                                respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "due_day_of_month must be in 1..=31" }),
                                );
                                return;
                            }
                            let next_due_at = match core.compute_next_due_at(due_day, now_ts) {
                                Ok(ts) => ts,
                                Err(e) => {
                                    respond_json(
                                        request,
                                        400,
                                        allowed_origin,
                                        &json!({ "error": e.to_string() }),
                                    );
                                    return;
                                }
                            };
                            match core.confirm_schedule_bill_proposal(
                                title.to_string(),
                                category.to_string(),
                                recipient_display.to_string(),
                                recipient_token.to_string(),
                                amount_tiyin,
                                due_day,
                                next_due_at,
                            ) {
                                Ok(bill) => match build_wallet_state(core) {
                                    Ok(state) => {
                                        let mut msgs = vec![A2UiMessage::DeleteSurface {
                                            surface_id: surface_id.clone(),
                                        }];
                                        msgs.extend(build_status_surface(
                                            &surface_id,
                                            "Автоплатёж сохранён",
                                            &format!(
                                                "Напоминание «{}» ({}-го числа) на {} сохранено.",
                                                bill.title,
                                                bill.due_day_of_month,
                                                format_tiyin_ru(bill.expected_amount_tiyin)
                                            ),
                                            "success",
                                        ));
                                        respond_json(
                                            request,
                                            200,
                                            allowed_origin,
                                            &json!({
                                                "ok": true,
                                                "kind": "BILL_SCHEDULE_SAVED",
                                                "bill": bill,
                                                "state": state,
                                                "a2ui_messages": msgs
                                            }),
                                        );
                                    }
                                    Err(e) => respond_json(
                                        request,
                                        500,
                                        allowed_origin,
                                        &json!({ "error": e }),
                                    ),
                                },
                                Err(e) => respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": e.to_string() }),
                                ),
                            }
                        }
                        "feedback_up" | "feedback_down" => {
                            let Some(req_id) = ctx_str(ctx, "request_id") else {
                                respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "Missing request_id in A2UI context" }),
                                );
                                return;
                            };
                            let rating = if action.name == "feedback_up" {
                                "up"
                            } else {
                                "down"
                            };
                            let comment = ctx_str(ctx, "comment");
                            match coarena.send_feedback(req_id, rating, comment) {
                                Ok(resp) => respond_json(
                                    request,
                                    200,
                                    allowed_origin,
                                    &json!({
                                        "ok": true,
                                        "kind": "FEEDBACK_SAVED",
                                        "feedback": resp
                                    }),
                                ),
                                Err(e) => respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": e.to_string() }),
                                ),
                            }
                        }
                        other => respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": format!("Unsupported A2UI userAction: {other}") }),
                        ),
                    }
                }
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        ("POST", "/api/feedback") => {
            let parsed: Result<FeedbackRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => match coarena.send_feedback(
                    &req.request_id,
                    &req.rating,
                    req.comment.as_deref(),
                ) {
                    Ok(resp) => respond_json(
                        request,
                        200,
                        allowed_origin,
                        &json!({ "ok": true, "feedback": resp }),
                    ),
                    Err(e) => respond_json(
                        request,
                        400,
                        allowed_origin,
                        &json!({ "error": e.to_string() }),
                    ),
                },
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        ("POST", "/api/rail-mode") => {
            let parsed: Result<RailModeRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => {
                    let target = match req.mode.trim().to_ascii_uppercase().as_str() {
                        "DEMO" => RailMode::Demo,
                        "SMART_HANDOFF" => RailMode::SmartHandoff,
                        other => {
                            return respond_json(
                                request,
                                400,
                                allowed_origin,
                                &json!({ "error": format!("Неизвестный режим: {other}") }),
                            );
                        }
                    };
                    if let Err(e) = core.set_rail_mode(target) {
                        return respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": e.to_string() }),
                        );
                    }
                    match build_wallet_state(core) {
                        Ok(state) => respond_json(
                            request,
                            200,
                            allowed_origin,
                            &json!({
                                "ok": true,
                                "rail_mode": state.rail_mode,
                                "demo_mode": state.demo_mode,
                                "state": state
                            }),
                        ),
                        Err(e) => respond_json(
                            request,
                            500,
                            allowed_origin,
                            &json!({ "error": e }),
                        ),
                    }
                }
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": format!("Некорректный JSON /api/rail-mode: {e}") }),
                ),
            }
        }
        ("GET", "/api/ai/status") | ("GET", "/api/models/status") => respond_json(
            request,
            200,
            allowed_origin,
            &build_desktop_ai_status_json(coarena.config()),
        ),
        ("POST", "/api/models/test") => respond_json(
            request,
            200,
            allowed_origin,
            &json!({
                "results": [],
                "ai_status": build_desktop_ai_status_json(coarena.config())
            }),
        ),
        ("GET", "/api/system/permissions") => respond_json(
            request,
            200,
            allowed_origin,
            &json!({
                "is_native_android": false,
                "notification_access_granted": false,
                "battery_optimization_ignored": false,
                "microphone_granted": false,
                "camera_granted": false,
                "oem_vendor": "OTHER",
                "capture_all_apps": true,
                "recent_notifications": []
            }),
        ),
        ("POST", "/api/notifications/test-ingest") => {
            let now_ts = now_epoch_secs();
            let raw_text = serde_json::from_str::<serde_json::Value>(body_str)
                .ok()
                .and_then(|v| v.get("text").and_then(|t| t.as_str()).map(str::to_string))
                .unwrap_or_else(|| "Pokupka: Karta *4911, 24 500.00 UZS, KORZINKA TEST".to_string());
            let accepted = core.ingest_shared_text(raw_text, now_ts).is_ok();
            let state = build_wallet_state(core)
                .ok()
                .and_then(|s| serde_json::to_value(s).ok())
                .unwrap_or_else(|| json!({}));
            respond_json(
                request,
                200,
                allowed_origin,
                &json!({
                    "ok": accepted,
                    "summary_ru": "Тестовое уведомление обработано на десктопе",
                    "permissions": {
                        "is_native_android": false,
                        "notification_access_granted": false,
                        "battery_optimization_ignored": false,
                        "microphone_granted": false,
                        "camera_granted": false,
                        "oem_vendor": "OTHER",
                        "capture_all_apps": true,
                        "recent_notifications": []
                    },
                    "state": state
                }),
            )
        }
        ("GET", "/api/voice/speaker-status") => {
            let profile = core.speaker_profile_info();
            respond_json(
                request,
                200,
                allowed_origin,
                &json!({
                    "enrolled": profile.is_some(),
                    "profile": profile,
                    "onnx_installed": false,
                    "onnx_ready": false,
                    "active_model_id": "spectral-cepstral-heuristic-v1"
                }),
            )
        }
        ("POST", "/api/qr/record-receipt") => {
            let now_ts = now_epoch_secs();
            let val = serde_json::from_str::<serde_json::Value>(body_str).unwrap_or_else(|_| json!({}));
            let merchant = val.get("merchant").and_then(|m| m.as_str()).unwrap_or("Чек QR");
            let amount_tiyin = val.get("amount_tiyin").and_then(|a| a.as_i64()).unwrap_or(0);
            let card_last4 = core
                .list_user_cards()
                .ok()
                .and_then(|cards| cards.into_iter().next().map(|c| c.card_last4))
                .unwrap_or_else(|| "4911".to_string());
            if amount_tiyin > 0 {
                let text = format!("Оплата: {} сум, карта *{card_last4}, {merchant}", amount_tiyin / 100);
                let _ = core.ingest_shared_text(text, now_ts);
            }
            let state = build_wallet_state(core)
                .ok()
                .and_then(|s| serde_json::to_value(s).ok())
                .unwrap_or_else(|| json!({}));
            respond_json(
                request,
                200,
                allowed_origin,
                &json!({
                    "ok": true,
                    "summary_ru": format!("Чек ({merchant}) учтён"),
                    "state": state
                }),
            )
        }
        ("GET", "/api/chat-feed") => {
            let now_ts = now_epoch_secs();
            let items = core.get_active_chat_feed(now_ts).unwrap_or_default();
            respond_json(request, 200, allowed_origin, &json!({ "items": items }))
        }
        ("POST", "/api/ai/cloud-config") => {
            let parsed: Result<CloudAiConfigRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => {
                    let mut cfg = coarena.config().clone();
                    if let Some(key) = req.api_key {
                        cfg.api_key = key.trim().to_string();
                    }
                    if let Some(base) = req.base_url {
                        let clean = base.trim().trim_end_matches('/').to_string();
                        if !clean.is_empty() {
                            if !clean.starts_with("https://") {
                                return respond_json(
                                    request,
                                    400,
                                    allowed_origin,
                                    &json!({ "error": "Cloud Base URL должен начинаться с https://" }),
                                );
                            }
                            cfg.base_url = clean;
                        }
                    }
                    if let Some(model) = req.model {
                        let clean = model.trim().to_string();
                        if !clean.is_empty() {
                            cfg.model = clean;
                        }
                    }
                    let status_json = build_desktop_ai_status_json(&cfg);
                    *coarena_lock.write().unwrap_or_else(|e| e.into_inner()) =
                        Arc::new(CoarenaClient::new(cfg));
                    respond_json(request, 200, allowed_origin, &status_json)
                }
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": format!("Некорректный JSON /api/ai/cloud-config: {e}") }),
                ),
            }
        }
        ("GET", "/api/coarena/models") => match coarena.list_models() {
            Ok(models) => respond_json(
                request,
                200,
                allowed_origin,
                &json!({
                    "active_model": coarena.config().model,
                    "base_url": coarena.config().base_url,
                    "models": models
                }),
            ),
            Err(e) => respond_json(
                request,
                502,
                allowed_origin,
                &json!({ "error": e.to_string() }),
            ),
        },
        ("POST", "/api/confirm-pending") => {
            let parsed: Result<ConfirmPendingRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => {
                    let now_ts = now_epoch_secs();
                    match confirm_with_demo_signature(
                        core,
                        signer,
                        req.pending_tx_id,
                        req.payload_hash,
                        now_ts,
                    ) {
                        Ok(receipt) => match build_wallet_state(core) {
                            Ok(state) => respond_json(
                                request,
                                200,
                                allowed_origin,
                                &json!({
                                    "receipt": receipt,
                                    "state": state
                                }),
                            ),
                            Err(e) => respond_json(
                                request,
                                500,
                                allowed_origin,
                                &json!({ "error": e }),
                            ),
                        },
                        Err(e) => respond_json(
                            request,
                            400,
                            allowed_origin,
                            &json!({ "error": e.to_string() }),
                        ),
                    }
                }
                Err(e) => respond_json(
                    request,
                    400,
                    allowed_origin,
                    &json!({ "error": e.to_string() }),
                ),
            }
        }
        (_, p) if is_known_api_route(p) => respond_json(
            request,
            405,
            allowed_origin,
            &json!({ "error": "Method not allowed" }),
        ),
        (_, p) if p.starts_with("/api/") => respond_json(
            request,
            404,
            allowed_origin,
            &json!({ "error": "API route not found" }),
        ),
        ("GET", _) => serve_static_file(
            request,
            canon_ui_dist_root,
            canon_ui_root,
            &path,
            allowed_origin,
        ),
        _ => respond_json(
            request,
            405,
            allowed_origin,
            &json!({ "error": "Method not allowed" }),
        ),
    }
}

fn relay_connection_to_tiny_http(mut client: TcpStream, tiny_addr: SocketAddr) {
    let Ok(mut backend) = TcpStream::connect(tiny_addr) else {
        let _ = client.shutdown(Shutdown::Both);
        return;
    };
    let (Ok(mut client_reader), Ok(mut backend_writer)) = (client.try_clone(), backend.try_clone())
    else {
        let _ = client.shutdown(Shutdown::Both);
        return;
    };

    let upstream_pump = std::thread::spawn(move || {
        let _ = std::io::copy(&mut client_reader, &mut backend_writer);
        let _ = backend_writer.shutdown(Shutdown::Write);
    });

    let _ = std::io::copy(&mut backend, &mut client);
    let _ = client.shutdown(Shutdown::Write);
    let _ = backend.shutdown(Shutdown::Both);
    let _ = upstream_pump.join();
}

pub fn main() {
    let args: Vec<String> = std::env::args().collect();
    let check_only = args.iter().any(|a| a == "--check");
    let port = args
        .windows(2)
        .find(|w| w[0] == "--port")
        .and_then(|w| w[1].parse::<u16>().ok())
        .unwrap_or(8787);
    let db_path = args
        .windows(2)
        .find(|w| w[0] == "--db")
        .map(|w| w[1].clone())
        .unwrap_or_else(|| ":memory:".to_string());

    let core = Arc::new(
        ArgonCore::new(
            db_path,
            b"0123456789abcdef0123456789abcdef".to_vec(),
            include_str!("../../../../config/test_card_bins.json").to_string(),
            include_str!("../../../../config/test_notification_rules.json").to_string(),
            include_str!("../../../../config/test_engine_limits.json").to_string(),
        )
        .expect("Failed to initialize ArgonCore"),
    );

    let signer = Arc::new(DemoEcdsaSigner::generate_ephemeral());
    core.register_confirmation_public_key(signer.public_key_der().to_vec())
        .expect("Failed to register ephemeral demo ECDSA P-256 public key");
    core.set_rail_mode(RailMode::Demo)
        .expect("Failed to initialize desktop demo rail mode");

    seed_figma_wallet(&core, &signer);

    if check_only {
        let st = build_wallet_state(&core).expect("Must build wallet state");
        println!(
            "ARGON_WALLET_SERVER_OK cards={} total_balance_tiyin={} contacts={} txs={}",
            st.cards.len(),
            st.total_balance_tiyin,
            st.contacts.len(),
            st.transactions.len()
        );
        return;
    }

    let ui_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .map(|p| p.join("ui"))
        .unwrap_or_else(|| PathBuf::from("ui"));
    let canon_ui_dist_root: Option<Arc<Path>> =
        std::fs::canonicalize(ui_root.join("dist")).ok().map(Arc::from);
    let canon_ui_root: Option<Arc<Path>> = std::fs::canonicalize(&ui_root).ok().map(Arc::from);

    let coarena = Arc::new(RwLock::new(Arc::new(CoarenaClient::from_env())));
    {
        let guard = coarena.read().unwrap_or_else(|e| e.into_inner());
        println!(
            "Coarena Model API configured: base_url={}, model={}, share_wallet_context={}",
            guard.config().base_url,
            guard.config().model,
            share_wallet_context_enabled()
        );
    }

    let tiny_server = Arc::new(
        tiny_http::Server::http("127.0.0.1:0").expect("Failed to start tiny_http server"),
    );
    let tiny_addr = tiny_server
        .server_addr()
        .to_ip()
        .expect("tiny_http bound to IP");

    let addr = format!("127.0.0.1:{port}");
    let listener = TcpListener::bind(&addr).expect("Failed to bind HTTP server");
    let bound_port = listener
        .local_addr()
        .map(|a| a.port())
        .unwrap_or(port);
    println!("Tiyin / Argon Wallet Server listening on http://127.0.0.1:{bound_port}");

    for _ in 0..HTTP_WORKER_THREADS {
        let server_ref = Arc::clone(&tiny_server);
        let core_ref = Arc::clone(&core);
        let signer_ref = Arc::clone(&signer);
        let coarena_ref = Arc::clone(&coarena);
        let ui_dist_dir = canon_ui_dist_root.clone();
        let ui_dir = canon_ui_root.clone();
        std::thread::spawn(move || {
            while let Ok(request) = server_ref.recv() {
                handle_request(
                    request,
                    &core_ref,
                    &signer_ref,
                    &coarena_ref,
                    ui_dist_dir.as_deref(),
                    ui_dir.as_deref(),
                    bound_port,
                );
            }
        });
    }

    let active_connections = Arc::new(AtomicUsize::new(0));
    let active_reject_workers = Arc::new(AtomicUsize::new(0));
    const MAX_REJECT_WORKERS: usize = 16;

    for stream in listener.incoming().flatten() {
        let Some(permit) =
            ConnectionPermit::try_acquire(&active_connections, MAX_CONCURRENT_CONNECTIONS)
        else {
            // Отправка 503 и дренирование сокета вынесены с accept-потока в ограниченный пул воркеров
            if let Some(reject_permit) =
                ConnectionPermit::try_acquire(&active_reject_workers, MAX_REJECT_WORKERS)
            {
                std::thread::spawn(move || {
                    let _reject_permit = reject_permit;
                    let mut s = stream;
                    let _ = s.set_write_timeout(Some(Duration::from_millis(500)));
                    let _ = s.set_read_timeout(Some(Duration::from_millis(50)));
                    send_503_overflow(&mut s);
                    let mut drain = [0u8; 512];
                    let _ = s.read(&mut drain);
                });
            }
            continue;
        };

        std::thread::spawn(move || {
            let _permit = permit;
            relay_connection_to_tiny_http(stream, tiny_addr);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_line_mapping_covers_all_required_codes() {
        assert_eq!(status_line_for(200), "200 OK");
        assert_eq!(status_line_for(400), "400 Bad Request");
        assert_eq!(status_line_for(403), "403 Forbidden");
        assert_eq!(status_line_for(404), "404 Not Found");
        assert_eq!(status_line_for(405), "405 Method Not Allowed");
        assert_eq!(status_line_for(413), "413 Payload Too Large");
        assert_eq!(status_line_for(429), "429 Too Many Requests");
        assert_eq!(status_line_for(500), "500 Internal Server Error");
        assert_eq!(status_line_for(502), "502 Bad Gateway");
        assert_eq!(status_line_for(503), "503 Service Unavailable");
        assert_eq!(status_line_for(418), "500 Internal Server Error");
    }

    #[test]
    fn cors_origin_validation_is_strict_localhost_only() {
        assert!(is_allowed_localhost_origin("http://127.0.0.1:8787", 8787));
        assert!(is_allowed_localhost_origin("http://localhost:8787", 8787));
        assert!(!is_allowed_localhost_origin("http://127.0.0.1:8788", 8787));
        assert!(!is_allowed_localhost_origin("http://localhost:3000", 8787));
        assert!(!is_allowed_localhost_origin("https://evil.example", 8787));
        assert!(!is_allowed_localhost_origin(
            "http://127.0.0.1:8787.evil.com",
            8787
        ));
        assert!(!is_allowed_localhost_origin("null", 8787));
        assert!(!is_allowed_localhost_origin("*", 8787));
    }

    #[test]
    fn connection_permit_enforces_bounded_concurrency() {
        let active = Arc::new(AtomicUsize::new(0));
        let mut permits = Vec::new();
        for _ in 0..MAX_CONCURRENT_CONNECTIONS {
            let permit = ConnectionPermit::try_acquire(&active, MAX_CONCURRENT_CONNECTIONS)
                .expect("Should acquire permit up to limit");
            permits.push(permit);
        }
        assert_eq!(active.load(Ordering::Acquire), MAX_CONCURRENT_CONNECTIONS);
        assert!(
            ConnectionPermit::try_acquire(&active, MAX_CONCURRENT_CONNECTIONS).is_none(),
            "33rd permit must be rejected when saturated"
        );

        permits.pop();
        assert_eq!(
            active.load(Ordering::Acquire),
            MAX_CONCURRENT_CONNECTIONS - 1
        );
        let reacquired = ConnectionPermit::try_acquire(&active, MAX_CONCURRENT_CONNECTIONS);
        assert!(reacquired.is_some());
        drop(reacquired);
        drop(permits);
        assert_eq!(active.load(Ordering::Acquire), 0);
    }

    #[test]
    fn wallet_context_hides_balances_when_opt_in_disabled() {
        let core = ArgonCore::new(
            ":memory:".to_string(),
            b"0123456789abcdef0123456789abcdef".to_vec(),
            include_str!("../../../../config/test_card_bins.json").to_string(),
            include_str!("../../../../config/test_notification_rules.json").to_string(),
            include_str!("../../../../config/test_engine_limits.json").to_string(),
        )
        .expect("ArgonCore init");
        let signer = DemoEcdsaSigner::generate_ephemeral();
        core.register_confirmation_public_key(signer.public_key_der().to_vec())
            .expect("Register pubkey");
        seed_figma_wallet(&core, &signer);

        let hidden = safe_wallet_context_with_opt_in(&core, false);
        assert_eq!(hidden, PRIVACY_HIDDEN_WALLET_CONTEXT_RU);
        assert!(!hidden.contains("4911"));
        assert!(!hidden.contains("Uzum"));
        assert!(!hidden.contains("20350000"));

        let shared = safe_wallet_context_with_opt_in(&core, true);
        assert!(shared.contains("Общий баланс: 20350000 сум"));
        assert!(shared.contains("4911"));
    }
}
}

fn main() {
    #[cfg(not(target_os = "android"))]
    desktop::main();
    #[cfg(target_os = "android")]
    eprintln!("argon_wallet_server is only supported on desktop hosts.");
}
