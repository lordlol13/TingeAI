//! Модуль прозрачности и приватности (F6.8, I-10):
//! журнал сетевых обращений (`network_log`), реестр локальных моделей (`models`) и полное удаление данных (`wipe_all_data`).

use crate::error::CoreError;
use crate::types::{ModelKind, ModelRecord, NetworkEvent};
use rusqlite::{params, Connection};

pub fn log_network_event(
    conn: &Connection,
    host: &str,
    purpose: &str,
    bytes: i64,
    ts: i64,
) -> Result<(), CoreError> {
    conn.execute(
        "INSERT INTO network_log (host, purpose, bytes, ts) VALUES (?1, ?2, ?3, ?4)",
        params![host.trim(), purpose.trim(), bytes, ts],
    )?;
    Ok(())
}

pub fn list_network_events(conn: &Connection, limit: u32) -> Result<Vec<NetworkEvent>, CoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, host, purpose, bytes, ts
         FROM network_log
         ORDER BY ts DESC, id DESC
         LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![limit], |r| {
        Ok(NetworkEvent {
            id: r.get(0)?,
            host: r.get(1)?,
            purpose: r.get(2)?,
            bytes: r.get(3)?,
            ts: r.get(4)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

#[allow(clippy::too_many_arguments)]
pub fn register_model(
    conn: &Connection,
    kind: ModelKind,
    model_id: &str,
    path: &str,
    sha256: &str,
    size_bytes: i64,
    license: &str,
    now_ts: i64,
) -> Result<ModelRecord, CoreError> {
    conn.execute(
        "INSERT OR REPLACE INTO models (id, kind, path, sha256, size_bytes, license, registered_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            model_id.trim(),
            kind.as_str(),
            path.trim(),
            sha256.trim().to_lowercase(),
            size_bytes,
            license.trim(),
            now_ts
        ],
    )?;
    Ok(ModelRecord {
        id: model_id.trim().to_string(),
        kind,
        path: path.trim().to_string(),
        sha256: sha256.trim().to_lowercase(),
        size_bytes,
        license: license.trim().to_string(),
        registered_at: now_ts,
    })
}

pub fn list_models(conn: &Connection) -> Result<Vec<ModelRecord>, CoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, kind, path, sha256, size_bytes, license, registered_at
         FROM models
         ORDER BY registered_at DESC, id ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(ModelRecord {
            id: r.get(0)?,
            kind: ModelKind::from_db(&r.get::<_, String>(1)?),
            path: r.get(2)?,
            sha256: r.get(3)?,
            size_bytes: r.get(4)?,
            license: r.get(5)?,
            registered_at: r.get(6)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

pub fn delete_all_models(conn: &Connection) -> Result<(), CoreError> {
    conn.execute("DELETE FROM models", [])?;
    Ok(())
}

/// Полностью очищает все пользовательские данные из всех таблиц SQLCipher, сохраняя `PRAGMA user_version` (I-10).
pub fn wipe_all_data(conn: &Connection) -> Result<(), CoreError> {
    conn.execute_batch(
        "DELETE FROM chat_items;
         DELETE FROM pending_transactions;
         DELETE FROM transactions;
         DELETE FROM ingest_events;
         DELETE FROM recurring_bills;
         DELETE FROM suppressed_triggers;
         DELETE FROM contact_aliases;
         DELETE FROM contacts;
         DELETE FROM cards;
         DELETE FROM network_log;
         DELETE FROM models;
         DELETE FROM speaker_profile;
         DELETE FROM app_meta WHERE key != 'schema_version';",
    )?;
    #[cfg(feature = "experimental")]
    conn.execute_batch(
        "DELETE FROM scanned_bills;
         DELETE FROM investment_positions;
         DELETE FROM savings_goals;",
    )?;
    Ok(())
}
