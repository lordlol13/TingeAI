#![allow(linker_messages)]
#![cfg(not(target_os = "android"))]

use argon_core::coarena::{
    parse_share_wallet_context_flag, resolve_wallet_context_ru, share_wallet_context_enabled,
    COARENA_SHARE_WALLET_CONTEXT_ENV, PRIVACY_HIDDEN_WALLET_CONTEXT_RU,
};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

struct RunningServer {
    child: Child,
    port: u16,
}

impl RunningServer {
    fn spawn() -> Self {
        let probe = TcpListener::bind("127.0.0.1:0").expect("Bind ephemeral port");
        let port = probe.local_addr().expect("Local addr").port();
        drop(probe);

        let bin = env!("CARGO_BIN_EXE_argon_wallet_server");
        let mut cmd = Command::new(bin);
        cmd.arg("--port")
            .arg(port.to_string())
            .env("COARENA_BASE_URL", "http://127.0.0.1:1")
            .env("COARENA_API_KEY", "test-unreachable-key")
            .env_remove(COARENA_SHARE_WALLET_CONTEXT_ENV)
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        let child = cmd.spawn().expect("Spawn argon_wallet_server binary");

        let deadline = Instant::now() + Duration::from_secs(10);
        let addr = format!("127.0.0.1:{port}");
        loop {
            if let Ok(mut stream) = TcpStream::connect(&addr) {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                let req = format!("GET /api/state HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
                if stream.write_all(req.as_bytes()).is_ok() {
                    let mut resp = String::new();
                    if stream.read_to_string(&mut resp).is_ok() && resp.starts_with("HTTP/1.1 200 OK") {
                        break;
                    }
                }
            }
            assert!(
                Instant::now() < deadline,
                "Timed out waiting for argon_wallet_server on {addr}"
            );
            std::thread::sleep(Duration::from_millis(40));
        }

        Self { child, port }
    }

    fn send_raw(&self, raw_request: &str) -> HttpResponse {
        let addr = format!("127.0.0.1:{}", self.port);
        let mut stream = TcpStream::connect(&addr).expect("Connect to wallet server");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("Set read timeout");
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .expect("Set write timeout");
        stream
            .write_all(raw_request.as_bytes())
            .expect("Write HTTP request");
        let _ = stream.shutdown(std::net::Shutdown::Write);

        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).expect("Read HTTP response");
        parse_http_response(&buf)
    }

    fn request(
        &self,
        method: &str,
        path: &str,
        origin: Option<&str>,
        body: Option<&str>,
    ) -> HttpResponse {
        let body_bytes = body.unwrap_or("").as_bytes();
        let mut req = format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n",
            self.port
        );
        if let Some(orig) = origin {
            req.push_str(&format!("Origin: {orig}\r\n"));
        }
        if body.is_some() {
            req.push_str("Content-Type: application/json\r\n");
            req.push_str(&format!("Content-Length: {}\r\n", body_bytes.len()));
        }
        req.push_str("\r\n");
        if let Some(b) = body {
            req.push_str(b);
        }
        self.send_raw(&req)
    }
}

impl Drop for RunningServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct HttpResponse {
    status_line: String,
    status_code: u16,
    headers: Vec<(String, String)>,
    body: String,
}

impl HttpResponse {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn json(&self) -> Value {
        serde_json::from_str(&self.body)
            .unwrap_or_else(|e| panic!("Invalid JSON body ({e}): {}", self.body))
    }
}

fn parse_http_response(raw: &[u8]) -> HttpResponse {
    let text = String::from_utf8_lossy(raw);
    let (head, body) = text
        .split_once("\r\n\r\n")
        .unwrap_or((text.as_ref(), ""));
    let mut lines = head.lines();
    let status_line = lines.next().unwrap_or("").to_string();
    let status_code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    let headers = lines
        .filter_map(|line| {
            line.split_once(':')
                .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
        })
        .collect();
    HttpResponse {
        status_line,
        status_code,
        headers,
        body: body.to_string(),
    }
}

#[test]
fn wallet_server_cors_restricts_origins_and_rejects_cross_origin_posts_with_403() {
    let server = RunningServer::spawn();
    let loopback_origin = format!("http://127.0.0.1:{}", server.port);
    let localhost_origin = format!("http://localhost:{}", server.port);

    // 1. Same-origin / no Origin header: never emits wildcard '*'
    let no_origin = server.request("GET", "/api/state", None, None);
    assert_eq!(no_origin.status_code, 200);
    assert_eq!(no_origin.header("Access-Control-Allow-Origin"), None);
    let state = no_origin.json();
    assert_eq!(state["demo_mode"], json!(true));
    assert_eq!(state["privacy_context_shared"], json!(false));
    assert_eq!(state["cards"].as_array().map(Vec::len), Some(5));
    assert_eq!(state["total_balance_tiyin"], json!(2_035_000_000i64));

    // 2. Allowed 127.0.0.1:<port> origin is echoed back
    let ok_ip = server.request("GET", "/api/state", Some(&loopback_origin), None);
    assert_eq!(ok_ip.status_code, 200);
    assert_eq!(
        ok_ip.header("Access-Control-Allow-Origin"),
        Some(loopback_origin.as_str())
    );

    // 3. Allowed localhost:<port> origin is echoed back
    let ok_host = server.request("GET", "/api/state", Some(&localhost_origin), None);
    assert_eq!(ok_host.status_code, 200);
    assert_eq!(
        ok_host.header("Access-Control-Allow-Origin"),
        Some(localhost_origin.as_str())
    );

    // 4. Evil origin on GET gets no ACAO header (never '*')
    let evil_get = server.request("GET", "/api/state", Some("https://evil.example"), None);
    assert_eq!(evil_get.status_code, 200);
    assert_eq!(evil_get.header("Access-Control-Allow-Origin"), None);

    // 5. Cross-origin OPTIONS preflight is rejected with 403 Forbidden
    let evil_opts = server.request("OPTIONS", "/api/transfer", Some("https://evil.example"), None);
    assert_eq!(evil_opts.status_code, 403);
    assert_eq!(evil_opts.status_line, "HTTP/1.1 403 Forbidden");
    assert_eq!(evil_opts.header("Access-Control-Allow-Origin"), None);

    // 6. Cross-origin POST to /api/transfer is rejected with 403 Forbidden
    let evil_transfer = server.request(
        "POST",
        "/api/transfer",
        Some("https://evil.example"),
        Some(r#"{"source_card_id":"x","contact_id":"y","amount_tiyin":10000}"#),
    );
    assert_eq!(evil_transfer.status_code, 403);
    assert_eq!(evil_transfer.status_line, "HTTP/1.1 403 Forbidden");
    assert_eq!(evil_transfer.header("Access-Control-Allow-Origin"), None);

    // 7. Cross-origin POST to /api/confirm-pending is rejected with 403 Forbidden
    let evil_confirm = server.request(
        "POST",
        "/api/confirm-pending",
        Some("https://evil.example"),
        Some(r#"{"pending_tx_id":"p1","payload_hash":"h1"}"#),
    );
    assert_eq!(evil_confirm.status_code, 403);
    assert_eq!(evil_confirm.status_line, "HTTP/1.1 403 Forbidden");

    // 8. Wrong port on localhost is also rejected with 403 Forbidden
    let wrong_port_origin = format!("http://localhost:{}", server.port.wrapping_add(1));
    let wrong_port_post = server.request(
        "POST",
        "/api/transfer",
        Some(&wrong_port_origin),
        Some(r#"{"source_card_id":"x","contact_id":"y","amount_tiyin":10000}"#),
    );
    assert_eq!(wrong_port_post.status_code, 403);
}

#[test]
fn wallet_server_returns_proper_http_status_codes_400_405_413_502() {
    let server = RunningServer::spawn();
    let origin = format!("http://127.0.0.1:{}", server.port);

    // 400 Bad Request on malformed JSON
    let bad_json = server.request("POST", "/api/transfer", Some(&origin), Some("{not-json"));
    assert_eq!(bad_json.status_code, 400);
    assert_eq!(bad_json.status_line, "HTTP/1.1 400 Bad Request");

    // 405 Method Not Allowed on unsupported HTTP verb for API route
    let wrong_method = server.request("DELETE", "/api/state", Some(&origin), None);
    assert_eq!(wrong_method.status_code, 405);
    assert_eq!(wrong_method.status_line, "HTTP/1.1 405 Method Not Allowed");

    // 413 Payload Too Large when Content-Length exceeds 64 KiB
    let huge_req = format!(
        "POST /api/transfer HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: {origin}\r\nContent-Type: application/json\r\nContent-Length: 70000\r\nConnection: close\r\n\r\n{{}}",
        server.port
    );
    let too_large = server.send_raw(&huge_req);
    assert_eq!(too_large.status_code, 413);
    assert_eq!(too_large.status_line, "HTTP/1.1 413 Payload Too Large");

    // 502 Bad Gateway when upstream Coarena API fails
    let upstream_fail = server.request("GET", "/api/coarena/models", Some(&origin), None);
    assert_eq!(upstream_fail.status_code, 502);
    assert_eq!(upstream_fail.status_line, "HTTP/1.1 502 Bad Gateway");
}

#[test]
fn wallet_server_executes_valid_ecdsa_signed_transfer_and_confirm_pending() {
    let server = RunningServer::spawn();
    let origin_ip = format!("http://127.0.0.1:{}", server.port);
    let origin_localhost = format!("http://localhost:{}", server.port);

    let initial = server
        .request("GET", "/api/state", Some(&origin_ip), None)
        .json();
    let initial_total = initial["total_balance_tiyin"]
        .as_i64()
        .expect("total_balance_tiyin");
    let source_card_id = initial["cards"][0]["id"]
        .as_str()
        .expect("first card id")
        .to_string();
    let eva_contact_id = initial["contacts"]
        .as_array()
        .expect("contacts")
        .iter()
        .find(|c| c["display_name"] == "Eva Novak")
        .and_then(|c| c["id"].as_str())
        .expect("Eva Novak contact")
        .to_string();

    // 1. Direct /api/transfer signed with ephemeral ECDSA P-256 key
    let transfer_payload = json!({
        "source_card_id": source_card_id,
        "contact_id": eva_contact_id,
        "amount_tiyin": 10_000_000i64,
        "note": "ECDSA test transfer"
    })
    .to_string();
    let transfer_resp = server.request(
        "POST",
        "/api/transfer",
        Some(&origin_ip),
        Some(&transfer_payload),
    );
    assert_eq!(
        transfer_resp.status_code, 200,
        "ECDSA-signed transfer must succeed: {}",
        transfer_resp.body
    );
    let transfer_json = transfer_resp.json();
    assert_eq!(
        transfer_json["state"]["total_balance_tiyin"],
        json!(initial_total - 10_000_000)
    );

    // 2. /api/command -> PENDING_PAYMENT -> /api/confirm-pending signed with ephemeral ECDSA P-256 key
    let cmd_payload = json!({
        "source_card_id": source_card_id,
        "command_ru": "Узум, скинь папе 50 тысяч сум"
    })
    .to_string();
    let cmd_resp = server.request(
        "POST",
        "/api/command",
        Some(&origin_localhost),
        Some(&cmd_payload),
    );
    assert_eq!(cmd_resp.status_code, 200, "Command failed: {}", cmd_resp.body);
    let cmd_json = cmd_resp.json();
    assert_eq!(cmd_json["kind"], json!("PENDING_PAYMENT"));
    let pending_tx_id = cmd_json["pending_tx"]["id"]
        .as_str()
        .expect("pending_tx.id")
        .to_string();
    let payload_hash = cmd_json["pending_tx"]["payload_hash"]
        .as_str()
        .expect("pending_tx.payload_hash")
        .to_string();

    let confirm_payload = json!({
        "pending_tx_id": pending_tx_id,
        "payload_hash": payload_hash
    })
    .to_string();
    let confirm_resp = server.request(
        "POST",
        "/api/confirm-pending",
        Some(&origin_localhost),
        Some(&confirm_payload),
    );
    assert_eq!(
        confirm_resp.status_code, 200,
        "ECDSA-signed confirm-pending must succeed: {}",
        confirm_resp.body
    );
    let confirm_json = confirm_resp.json();
    assert_eq!(
        confirm_json["state"]["total_balance_tiyin"],
        json!(initial_total - 15_000_000)
    );
}

#[test]
fn wallet_server_bounds_concurrency_with_503_when_saturated() {
    let server = RunningServer::spawn();
    let addr = format!("127.0.0.1:{}", server.port);

    // Hold 32 idle TCP sockets open to saturate MAX_CONCURRENT_CONNECTIONS = 32
    let mut held_sockets = Vec::with_capacity(32);
    for _ in 0..32 {
        let sock = TcpStream::connect(&addr).expect("Open holding TCP socket");
        held_sockets.push(sock);
    }

    // Give the accept loop a brief moment to acquire all 32 permits
    std::thread::sleep(Duration::from_millis(200));

    // 33rd connection must immediately receive 503 Service Unavailable
    let overflow_resp = server.request("GET", "/api/state", None, None);
    assert_eq!(overflow_resp.status_code, 503);
    assert_eq!(overflow_resp.status_line, "HTTP/1.1 503 Service Unavailable");

    // Release held sockets and confirm server recovers cleanly
    drop(held_sockets);
    std::thread::sleep(Duration::from_millis(150));

    let recovered = server.request("GET", "/api/state", None, None);
    assert_eq!(recovered.status_code, 200);
}

#[test]
fn coarena_privacy_context_opt_in_is_off_by_default() {
    assert!(!parse_share_wallet_context_flag(None));
    assert!(!parse_share_wallet_context_flag(Some("0")));
    assert!(!parse_share_wallet_context_flag(Some("false")));
    assert!(parse_share_wallet_context_flag(Some("1")));

    let raw_summary = "Общий баланс: 20350000 сум. Карты: Uzum Bank (*4911): 8450000 сум.";
    let protected = resolve_wallet_context_ru(raw_summary, false);
    assert_eq!(protected, PRIVACY_HIDDEN_WALLET_CONTEXT_RU);
    assert!(!protected.contains("Uzum"));
    assert!(!protected.contains("4911"));
    assert!(!protected.contains("20350000"));

    assert_eq!(resolve_wallet_context_ru(raw_summary, true), raw_summary);

    if std::env::var(COARENA_SHARE_WALLET_CONTEXT_ENV)
        .ok()
        .as_deref()
        != Some("1")
    {
        assert!(!share_wallet_context_enabled());
    }
}

#[test]
fn wallet_server_emits_a2ui_messages_and_handles_user_actions() {
    let server = RunningServer::spawn();
    let origin = format!("http://127.0.0.1:{}", server.port);

    let initial = server
        .request("GET", "/api/state", Some(&origin), None)
        .json();
    let initial_total = initial["total_balance_tiyin"]
        .as_i64()
        .expect("total_balance_tiyin");
    let source_card_id = initial["cards"][0]["id"]
        .as_str()
        .expect("first card id")
        .to_string();

    // 1. /api/command returns valid A2UI v0.8 messages (surfaceUpdate -> dataModelUpdate -> beginRendering)
    let cmd_payload = json!({
        "source_card_id": source_card_id,
        "command_ru": "Узум, скинь папе 50 тысяч сум"
    })
    .to_string();
    let cmd_resp = server.request("POST", "/api/command", Some(&origin), Some(&cmd_payload));
    assert_eq!(cmd_resp.status_code, 200, "Command failed: {}", cmd_resp.body);
    let cmd_json = cmd_resp.json();
    let a2ui_msgs = cmd_json["a2ui_messages"]
        .as_array()
        .expect("a2ui_messages array");
    assert_eq!(a2ui_msgs.len(), 3);
    assert!(a2ui_msgs[0].get("surfaceUpdate").is_some());
    assert!(a2ui_msgs[1].get("dataModelUpdate").is_some());
    assert!(a2ui_msgs[2].get("beginRendering").is_some());

    let pending_tx_id = cmd_json["pending_tx"]["id"]
        .as_str()
        .expect("pending_tx.id")
        .to_string();
    let payload_hash = cmd_json["pending_tx"]["payload_hash"]
        .as_str()
        .expect("pending_tx.payload_hash")
        .to_string();

    // 2. Cross-origin POST /api/a2ui/action must be rejected with 403 Forbidden
    let action_confirm = json!({
        "userAction": {
            "name": "confirm_payment",
            "surfaceId": "assistant_proposal",
            "sourceComponentId": "confirm_btn",
            "timestamp": "2026-11-22T14:00:00Z",
            "context": {
                "pending_tx_id": pending_tx_id,
                "payload_hash": payload_hash
            }
        }
    })
    .to_string();
    let evil_action = server.request(
        "POST",
        "/api/a2ui/action",
        Some("https://evil.example"),
        Some(&action_confirm),
    );
    assert_eq!(evil_action.status_code, 403);

    // 3. Same-origin POST /api/a2ui/action confirm_payment executes via ECDSA and updates balance
    let ok_confirm = server.request(
        "POST",
        "/api/a2ui/action",
        Some(&origin),
        Some(&action_confirm),
    );
    assert_eq!(ok_confirm.status_code, 200, "A2UI confirm failed: {}", ok_confirm.body);
    let confirm_json = ok_confirm.json();
    assert_eq!(confirm_json["ok"], json!(true));
    assert_eq!(confirm_json["kind"], json!("EXECUTED"));
    assert_eq!(
        confirm_json["state"]["total_balance_tiyin"],
        json!(initial_total - 5_000_000)
    );
    let resp_a2ui = confirm_json["a2ui_messages"]
        .as_array()
        .expect("status a2ui_messages");
    assert!(resp_a2ui[0].get("deleteSurface").is_some());

    // 4. Create another pending tx and cancel it via A2UI cancel_payment
    let cmd2_resp = server.request("POST", "/api/command", Some(&origin), Some(&cmd_payload));
    assert_eq!(cmd2_resp.status_code, 200);
    let cmd2_json = cmd2_resp.json();
    let ptx2 = cmd2_json["pending_tx"]["id"].as_str().unwrap();

    let action_cancel = json!({
        "userAction": {
            "name": "cancel_payment",
            "surfaceId": "assistant_proposal",
            "sourceComponentId": "cancel_btn",
            "context": {
                "pending_tx_id": ptx2
            }
        }
    })
    .to_string();
    let cancel_resp = server.request(
        "POST",
        "/api/a2ui/action",
        Some(&origin),
        Some(&action_cancel),
    );
    assert_eq!(cancel_resp.status_code, 200, "A2UI cancel failed: {}", cancel_resp.body);
    assert_eq!(cancel_resp.json()["kind"], json!("CANCELLED"));

    // Balance must remain unchanged after cancellation
    let final_state = server
        .request("GET", "/api/state", Some(&origin), None)
        .json();
    assert_eq!(
        final_state["total_balance_tiyin"],
        json!(initial_total - 5_000_000)
    );
}

#[test]
fn wallet_server_serves_static_ui_assets_with_security_headers_and_blocks_traversal() {
    let server = RunningServer::spawn();

    for (path, expected_ctype) in [
        ("/", "text/html; charset=utf-8"),
        ("/a2ui-renderer.js", "application/javascript; charset=utf-8"),
        ("/gestures.js", "application/javascript; charset=utf-8"),
        ("/app.js", "application/javascript; charset=utf-8"),
        ("/styles.css", "text/css; charset=utf-8"),
    ] {
        let resp = server.request("GET", path, None, None);
        assert_eq!(resp.status_code, 200, "Failed to serve {path}");
        assert_eq!(resp.header("Content-Type"), Some(expected_ctype));
        assert_eq!(resp.header("X-Content-Type-Options"), Some("nosniff"));
        assert_eq!(resp.header("Referrer-Policy"), Some("no-referrer"));
        assert!(!resp.body.is_empty());
    }

    if std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../ui/dist/assets/tiyin-coin-obverse.webp")
        .exists()
    {
        let coin = server.request("GET", "/assets/tiyin-coin-obverse.webp", None, None);
        assert_eq!(coin.status_code, 200, "Failed to serve built ui/dist asset");
        assert_eq!(coin.header("Content-Type"), Some("image/webp"));
        assert!(!coin.body.is_empty());
    }

    let traversal = server.request("GET", "/../Cargo.toml", None, None);
    assert_eq!(traversal.status_code, 400);
    assert_eq!(traversal.status_line, "HTTP/1.1 400 Bad Request");
}

#[test]
fn wallet_server_a2ui_select_contact_bill_schedule_and_error_edges() {
    let server = RunningServer::spawn();
    let origin = format!("http://127.0.0.1:{}", server.port);

    let initial = server
        .request("GET", "/api/state", Some(&origin), None)
        .json();
    let source_card_id = initial["cards"][0]["id"]
        .as_str()
        .expect("card id")
        .to_string();
    let eva_id = initial["contacts"]
        .as_array()
        .expect("contacts")
        .iter()
        .find(|c| c["display_name"] == "Eva Novak")
        .and_then(|c| c["id"].as_str())
        .expect("Eva Novak")
        .to_string();

    // 1. select_contact accepts stringified amount_tiyin and produces PENDING_PAYMENT A2UI surface
    let select_payload = json!({
        "userAction": {
            "name": "select_contact",
            "surfaceId": "assistant_proposal",
            "sourceComponentId": "candidate_0",
            "context": {
                "contact_id": eva_id,
                "source_card_id": source_card_id,
                "amount_tiyin": "7500000",
                "display_name": "Eva Novak"
            }
        }
    })
    .to_string();
    let select_resp = server.request(
        "POST",
        "/api/a2ui/action",
        Some(&origin),
        Some(&select_payload),
    );
    assert_eq!(
        select_resp.status_code, 200,
        "select_contact failed: {}",
        select_resp.body
    );
    let select_json = select_resp.json();
    assert_eq!(select_json["kind"], json!("PENDING_PAYMENT"));
    assert!(select_json["a2ui_messages"].as_array().is_some());

    // 2. confirm_bill_schedule rejects out-of-range and overflowing due_day_of_month
    for bad_day in [json!(0), json!(32), json!(999_999_999_999i64)] {
        let bad_bill = json!({
            "userAction": {
                "name": "confirm_bill_schedule",
                "surfaceId": "assistant_proposal",
                "sourceComponentId": "confirm_bill_btn",
                "context": {
                    "title": "Интернет Uzonline",
                    "category": "INTERNET",
                    "amount_tiyin": 15_000_000,
                    "due_day_of_month": bad_day
                }
            }
        })
        .to_string();
        let bad_resp = server.request("POST", "/api/a2ui/action", Some(&origin), Some(&bad_bill));
        assert_eq!(bad_resp.status_code, 400);
    }

    // 3. Valid confirm_bill_schedule saves recurring bill and exposes it in state.recurring_bills
    let valid_bill = json!({
        "userAction": {
            "name": "confirm_bill_schedule",
            "surfaceId": "assistant_proposal",
            "sourceComponentId": "confirm_bill_btn",
            "context": {
                "title": "Интернет Uzonline",
                "category": "INTERNET",
                "amount_tiyin": 15_000_000,
                "due_day_of_month": 15
            }
        }
    })
    .to_string();
    let bill_resp = server.request(
        "POST",
        "/api/a2ui/action",
        Some(&origin),
        Some(&valid_bill),
    );
    assert_eq!(
        bill_resp.status_code, 200,
        "confirm_bill_schedule failed: {}",
        bill_resp.body
    );
    let bill_json = bill_resp.json();
    assert_eq!(bill_json["kind"], json!("BILL_SCHEDULE_SAVED"));
    let bills = bill_json["state"]["recurring_bills"]
        .as_array()
        .expect("recurring_bills in state");
    assert_eq!(bills.len(), 1);
    assert_eq!(bills[0]["title"], json!("Интернет Uzonline"));
    assert_eq!(bills[0]["due_day_of_month"], json!(15));

    // 4. Unsupported A2UI action returns 400
    let unknown_action = json!({
        "userAction": {
            "name": "delete_everything",
            "surfaceId": "assistant_proposal",
            "sourceComponentId": "x",
            "context": {}
        }
    })
    .to_string();
    let unknown_resp = server.request(
        "POST",
        "/api/a2ui/action",
        Some(&origin),
        Some(&unknown_action),
    );
    assert_eq!(unknown_resp.status_code, 400);
}

#[test]
fn wallet_server_supports_mvp_cards_topup_contacts_bills_and_analytics() {
    let server = RunningServer::spawn();
    let origin = format!("http://127.0.0.1:{}", server.port);

    let initial = server
        .request("GET", "/api/state", Some(&origin), None)
        .json();
    let initial_cards = initial["cards"].as_array().expect("cards").len();
    let initial_total = initial["total_balance_tiyin"].as_i64().expect("total");
    let first_card_id = initial["cards"][0]["id"].as_str().expect("first card").to_string();

    // 1. Cross-origin POST to new endpoints must be rejected with 403
    for (route, payload) in [
        ("/api/cards", r#"{"raw_pan":"4890 1055 2841 9034"}"#),
        ("/api/cards/delete", r#"{"card_id":"x"}"#),
        ("/api/topup", r#"{"card_id":"x","amount_tiyin":10000}"#),
        ("/api/contacts", r#"{"display_name":"Test","raw_card_pan":"8600 1200 0000 0004"}"#),
        ("/api/bills", r#"{"title":"Test","amount_tiyin":10000,"due_day_of_month":5}"#),
    ] {
        let evil = server.request("POST", route, Some("https://evil.example"), Some(payload));
        assert_eq!(evil.status_code, 403, "Cross-origin POST {route} must be 403");
    }

    // 2. Wrong HTTP verb on new routes must return 405
    let bad_analytics = server.request("POST", "/api/analytics", Some(&origin), Some("{}"));
    assert_eq!(bad_analytics.status_code, 405);
    let bad_topup = server.request("GET", "/api/topup", Some(&origin), None);
    assert_eq!(bad_topup.status_code, 405);

    // 3. Add a card with initial balance (500 000 UZS = 50 000 000 tiyin)
    let add_card_payload = json!({
        "raw_pan": "4890 1055 2841 9031",
        "initial_balance_tiyin": 50_000_000i64,
        "is_default": false
    })
    .to_string();
    let add_card_resp = server.request("POST", "/api/cards", Some(&origin), Some(&add_card_payload));
    assert_eq!(add_card_resp.status_code, 200, "Add card failed: {}", add_card_resp.body);
    let add_card_json = add_card_resp.json();
    let added_card_id = add_card_json["card"]["id"].as_str().expect("added card id").to_string();
    assert_eq!(add_card_json["state"]["cards"].as_array().map(Vec::len), Some(initial_cards + 1));
    assert_eq!(add_card_json["state"]["total_balance_tiyin"], json!(initial_total + 50_000_000));

    // 4. Top up first card (+250 000 UZS = 25 000 000 tiyin)
    let topup_payload = json!({
        "card_id": first_card_id,
        "amount_tiyin": 25_000_000i64,
        "sender_display": "Пополнение с карты"
    })
    .to_string();
    let topup_resp = server.request("POST", "/api/topup", Some(&origin), Some(&topup_payload));
    assert_eq!(topup_resp.status_code, 200, "Topup failed: {}", topup_resp.body);
    let topup_json = topup_resp.json();
    assert_eq!(topup_json["state"]["total_balance_tiyin"], json!(initial_total + 75_000_000));

    // 5. Delete the added card
    let del_payload = json!({ "card_id": added_card_id }).to_string();
    let del_resp = server.request("POST", "/api/cards/delete", Some(&origin), Some(&del_payload));
    assert_eq!(del_resp.status_code, 200, "Delete card failed: {}", del_resp.body);
    let del_json = del_resp.json();
    assert_eq!(del_json["ok"], json!(true));
    assert_eq!(del_json["state"]["cards"].as_array().map(Vec::len), Some(initial_cards));

    // 6. Add a contact
    let contact_payload = json!({
        "display_name": "Азиз",
        "raw_card_pan": "8600 1200 0000 6109",
        "aliases_ru": ["азиз", "азизу"]
    })
    .to_string();
    let contact_resp = server.request("POST", "/api/contacts", Some(&origin), Some(&contact_payload));
    assert_eq!(contact_resp.status_code, 200, "Add contact failed: {}", contact_resp.body);
    assert!(contact_resp.json()["contact"]["id"].as_str().is_some());

    // 7. Create a recurring bill
    let bill_payload = json!({
        "title": "Детский сад №14",
        "category": "EDUCATION",
        "recipient_display": "Детский сад №14",
        "amount_tiyin": 120_000_000i64,
        "due_day_of_month": 10
    })
    .to_string();
    let bill_resp = server.request("POST", "/api/bills", Some(&origin), Some(&bill_payload));
    assert_eq!(bill_resp.status_code, 200, "Create bill failed: {}", bill_resp.body);
    assert_eq!(bill_resp.json()["bill"]["title"], json!("Детский сад №14"));

    // 8. Query analytics
    let analytics_resp = server.request("GET", "/api/analytics", Some(&origin), None);
    assert_eq!(analytics_resp.status_code, 200, "Analytics failed: {}", analytics_resp.body);
    let analytics_json = analytics_resp.json();
    assert!(analytics_json["total_income_tiyin"].as_i64().unwrap_or(0) > 0);
    assert!(analytics_json["total_spend_tiyin"].as_i64().unwrap_or(0) > 0);
    assert_eq!(analytics_json["weekly_spend"].as_array().map(Vec::len), Some(4));

    // 9. Toggle RailMode via /api/rail-mode & read/update AI status
    assert_eq!(initial["rail_mode"], json!("DEMO"));
    let rail_handoff = server.request(
        "POST",
        "/api/rail-mode",
        Some(&origin),
        Some(r#"{"mode":"SMART_HANDOFF"}"#),
    );
    assert_eq!(rail_handoff.status_code, 200);
    assert_eq!(rail_handoff.json()["rail_mode"], json!("SMART_HANDOFF"));
    let rail_demo = server.request(
        "POST",
        "/api/rail-mode",
        Some(&origin),
        Some(r#"{"mode":"DEMO"}"#),
    );
    assert_eq!(rail_demo.status_code, 200);
    assert_eq!(rail_demo.json()["rail_mode"], json!("DEMO"));

    let ai_status = server.request("GET", "/api/ai/status", Some(&origin), None);
    assert_eq!(ai_status.status_code, 200);
    assert_eq!(ai_status.json()["is_native_android"], json!(false));

    let cloud_save = server.request(
        "POST",
        "/api/ai/cloud-config",
        Some(&origin),
        Some(r#"{"api_key":"sk-test-1234567890","model":"gemini-3-8-flash"}"#),
    );
    assert_eq!(cloud_save.status_code, 200);
    assert_eq!(cloud_save.json()["cloud_configured"], json!(true));
    assert_eq!(cloud_save.json()["cloud_key_masked"], json!("sk-t•••7890"));
}
