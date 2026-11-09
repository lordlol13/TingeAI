use crate::error::CoreError;
use rusqlite::Connection;
use zeroize::Zeroize;

const SCHEMA_SQL: &str = include_str!("schema.sql");

pub struct EncryptedStorage {
    conn: Connection,
}

impl EncryptedStorage {
    /// Открывает или создаёт зашифрованную БД SQLCipher.
    /// Ключ должен быть ровно 32 байта (256 бит), передаётся извне и не хранится в Rust (п. 10, 4d).
    pub fn open(db_path: &str, key_bytes: &[u8]) -> Result<Self, CoreError> {
        if key_bytes.len() != 32 {
            return Err(CoreError::InvalidEncryptionKey);
        }

        let conn = Connection::open(db_path)?;

        // Формируем hex-ключ для SQLCipher PRAGMA key = "x'...'" и немедленно затираем буфер в памяти
        let mut hex_key = hex::encode(key_bytes);
        let mut pragma_stmt = format!("PRAGMA key = \"x'{hex_key}'\";");
        hex_key.zeroize();

        let pragma_res = conn.execute_batch(&pragma_stmt);
        pragma_stmt.zeroize();
        pragma_res?;

        // Проверяем, что ключ подошёл и БД читается
        conn.query_row("SELECT count(*) FROM sqlite_master;", [], |_| Ok(()))
            .map_err(|_| CoreError::InvalidEncryptionKey)?;

        conn.execute_batch(SCHEMA_SQL)?;

        Ok(Self { conn })
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    pub fn conn_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }
}
