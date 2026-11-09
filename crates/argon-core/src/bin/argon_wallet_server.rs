#![allow(linker_messages)]

use argon_core::types::{AuthProof, CommandExecutionOutcome, TxOrigin};
use argon_core::ArgonCore;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

fn now_epoch_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(1_732_200_000)
}

fn seed_figma_wallet(core: &ArgonCore) {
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
        let _ = core.confirm_and_execute_tx(
            prop_eva.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: prop_eva.payload_hash,
                keystore_signature_hex: "seed_eva_today".to_string(),
            },
            now_ts - 3_590,
        );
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
        let _ = core.confirm_and_execute_tx(
            prop_kap.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: prop_kap.payload_hash,
                keystore_signature_hex: "seed_eva_yesterday".to_string(),
            },
            now_ts - 86_400 - 1_190,
        );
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
        let _ = core.confirm_and_execute_tx(
            prop_monix.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: prop_monix.payload_hash,
                keystore_signature_hex: "seed_monix_hist".to_string(),
            },
            now_ts - 86_400 * 3 - 590,
        );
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
        let _ = core.confirm_and_execute_tx(
            prop_tbc.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: prop_tbc.payload_hash,
                keystore_signature_hex: "seed_tbc_hist".to_string(),
            },
            now_ts - 86_400 * 4 - 590,
        );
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
        let _ = core.confirm_and_execute_tx(
            prop_tez.id,
            AuthProof::BiometricOrButtonConfirmed {
                signed_payload_hash: prop_tez.payload_hash,
                keystore_signature_hex: "seed_tez_hist".to_string(),
            },
            now_ts - 86_400 * 5 - 590,
        );
    }
}

#[derive(Debug, Serialize)]
struct WalletStateResponse {
    total_balance_tiyin: i64,
    cards: Vec<argon_core::types::Card>,
    contacts: Vec<argon_core::types::ContactRecord>,
    transactions: Vec<argon_core::types::TransactionRecord>,
    chat_feed: Vec<argon_core::types::ChatItem>,
}

fn build_wallet_state(core: &ArgonCore) -> Result<WalletStateResponse, String> {
    let now_ts = now_epoch_secs();
    let total_balance_tiyin = core
        .get_total_balance_tiyin()
        .map_err(|e| e.to_string())?;
    let cards = core.list_user_cards().map_err(|e| e.to_string())?;
    let contacts = core.list_contacts().map_err(|e| e.to_string())?;
    let transactions = core
        .list_recent_transactions(100)
        .map_err(|e| e.to_string())?;
    let chat_feed = core
        .get_active_chat_feed(now_ts)
        .map_err(|e| e.to_string())?;

    Ok(WalletStateResponse {
        total_balance_tiyin,
        cards,
        contacts,
        transactions,
        chat_feed,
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

fn send_json(stream: &mut TcpStream, status: u16, body: &serde_json::Value) {
    let status_text = match status {
        200 => "200 OK",
        400 => "400 Bad Request",
        404 => "404 Not Found",
        500 => "500 Internal Server Error",
        _ => "200 OK",
    };
    let payload = serde_json::to_vec(body).unwrap_or_default();
    let header = format!(
        "HTTP/1.1 {status_text}\r\nContent-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        payload.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(&payload);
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
        "js" => "application/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        _ => "application/octet-stream",
    }
}

fn serve_static_file(stream: &mut TcpStream, ui_root: &Path, req_path: &str) {
    let clean_rel = req_path.trim_start_matches('/');
    let rel_path = if clean_rel.is_empty() {
        "index.html"
    } else {
        clean_rel
    };

    if rel_path.contains("..") {
        send_json(stream, 400, &json!({ "error": "Invalid path" }));
        return;
    }

    let full_path = ui_root.join(rel_path);
    if let Ok(bytes) = std::fs::read(&full_path) {
        let ctype = content_type_for(&full_path);
        let header = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {ctype}\r\nCache-Control: no-cache\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            bytes.len()
        );
        let _ = stream.write_all(header.as_bytes());
        let _ = stream.write_all(&bytes);
    } else {
        send_json(stream, 404, &json!({ "error": "Not found", "path": rel_path }));
    }
}

fn handle_client(mut stream: TcpStream, core: &ArgonCore, ui_root: &Path) {
    let mut buf = [0u8; 65536];
    let n = match stream.read(&mut buf) {
        Ok(n) if n > 0 => n,
        _ => return,
    };

    let raw_req = String::from_utf8_lossy(&buf[..n]);
    let mut lines = raw_req.lines();
    let first_line = lines.next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let full_uri = parts.next().unwrap_or("/");
    let path = full_uri.split('?').next().unwrap_or("/");

    if method == "OPTIONS" {
        send_json(&mut stream, 200, &json!({ "ok": true }));
        return;
    }

    let body_str = raw_req
        .split_once("\r\n\r\n")
        .map(|(_, b)| b)
        .or_else(|| raw_req.split_once("\n\n").map(|(_, b)| b))
        .unwrap_or("");

    match (method, path) {
        ("GET", "/api/state") => match build_wallet_state(core) {
            Ok(st) => send_json(&mut stream, 200, &serde_json::to_value(st).unwrap()),
            Err(e) => send_json(&mut stream, 500, &json!({ "error": e })),
        },
        ("POST", "/api/select-card") => {
            let parsed: Result<SelectCardRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => match core.set_default_card(req.card_id) {
                    Ok(active_card) => match build_wallet_state(core) {
                        Ok(state) => send_json(
                            &mut stream,
                            200,
                            &json!({
                                "active_card": active_card,
                                "state": state
                            }),
                        ),
                        Err(e) => send_json(&mut stream, 500, &json!({ "error": e })),
                    },
                    Err(e) => send_json(&mut stream, 400, &json!({ "error": e.to_string() })),
                },
                Err(e) => send_json(&mut stream, 400, &json!({ "error": e.to_string() })),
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
                        Ok(pending) => match core.confirm_and_execute_tx(
                            pending.id,
                            AuthProof::BiometricOrButtonConfirmed {
                                signed_payload_hash: pending.payload_hash,
                                keystore_signature_hex: "ui_pay_send_confirmed".to_string(),
                            },
                            now_ts + 1,
                        ) {
                            Ok(receipt) => match build_wallet_state(core) {
                                Ok(state) => send_json(
                                    &mut stream,
                                    200,
                                    &json!({
                                        "receipt": receipt,
                                        "state": state
                                    }),
                                ),
                                Err(e) => send_json(&mut stream, 500, &json!({ "error": e })),
                            },
                            Err(e) => {
                                send_json(&mut stream, 400, &json!({ "error": e.to_string() }))
                            }
                        },
                        Err(e) => send_json(&mut stream, 400, &json!({ "error": e.to_string() })),
                    }
                }
                Err(e) => send_json(&mut stream, 400, &json!({ "error": e.to_string() })),
            }
        }
        ("POST", "/api/command") => {
            let parsed: Result<CommandRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => {
                    let now_ts = now_epoch_secs();
                    match core.propose_from_command_ru(
                        req.source_card_id,
                        req.command_ru,
                        TxOrigin::Voice,
                        now_ts,
                    ) {
                        Ok(outcome) => match outcome {
                            CommandExecutionOutcome::PendingPaymentCreated {
                                pending_tx,
                                summary_ru,
                            } => send_json(
                                &mut stream,
                                200,
                                &json!({
                                    "kind": "PENDING_PAYMENT",
                                    "summary_ru": summary_ru,
                                    "pending_tx": pending_tx
                                }),
                            ),
                            CommandExecutionOutcome::SpendSummaryReport {
                                category,
                                total_amount_tiyin,
                                summary_ru,
                            } => send_json(
                                &mut stream,
                                200,
                                &json!({
                                    "kind": "SPEND_REPORT",
                                    "category": category,
                                    "total_amount_tiyin": total_amount_tiyin,
                                    "summary_ru": summary_ru
                                }),
                            ),
                        },
                        Err(e) => send_json(&mut stream, 400, &json!({ "error": e.to_string() })),
                    }
                }
                Err(e) => send_json(&mut stream, 400, &json!({ "error": e.to_string() })),
            }
        }
        ("POST", "/api/confirm-pending") => {
            let parsed: Result<ConfirmPendingRequest, _> = serde_json::from_str(body_str);
            match parsed {
                Ok(req) => {
                    let now_ts = now_epoch_secs();
                    match core.confirm_and_execute_tx(
                        req.pending_tx_id,
                        AuthProof::BiometricOrButtonConfirmed {
                            signed_payload_hash: req.payload_hash,
                            keystore_signature_hex: "assistant_confirmed".to_string(),
                        },
                        now_ts,
                    ) {
                        Ok(receipt) => match build_wallet_state(core) {
                            Ok(state) => send_json(
                                &mut stream,
                                200,
                                &json!({
                                    "receipt": receipt,
                                    "state": state
                                }),
                            ),
                            Err(e) => send_json(&mut stream, 500, &json!({ "error": e })),
                        },
                        Err(e) => send_json(&mut stream, 400, &json!({ "error": e.to_string() })),
                    }
                }
                Err(e) => send_json(&mut stream, 400, &json!({ "error": e.to_string() })),
            }
        }
        _ => serve_static_file(&mut stream, ui_root, path),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let check_only = args.iter().any(|a| a == "--check");
    let port = args
        .windows(2)
        .find(|w| w[0] == "--port")
        .and_then(|w| w[1].parse::<u16>().ok())
        .unwrap_or(8787);

    let core = Arc::new(
        ArgonCore::new(
            ":memory:".to_string(),
            b"0123456789abcdef0123456789abcdef".to_vec(),
            include_str!("../../../../config/test_card_bins.json").to_string(),
            include_str!("../../../../config/test_notification_rules.json").to_string(),
            include_str!("../../../../config/test_engine_limits.json").to_string(),
        )
        .expect("Failed to initialize ArgonCore"),
    );

    seed_figma_wallet(&core);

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

    let addr = format!("127.0.0.1:{port}");
    let listener = TcpListener::bind(&addr).expect("Failed to bind HTTP server");
    println!("TingeAI / Argon Wallet Server listening on http://{addr}");

    for stream in listener.incoming().flatten() {
        let core_ref = Arc::clone(&core);
        let ui_dir = ui_root.clone();
        std::thread::spawn(move || {
            handle_client(stream, &core_ref, &ui_dir);
        });
    }
}
