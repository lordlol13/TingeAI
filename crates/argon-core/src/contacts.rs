use crate::card::inspect_card_input;
use crate::config::CardBinsConfig;
use crate::error::CoreError;
use crate::types::{CardNetwork, ContactCandidate, ContactRecord};
use rusqlite::{params, Connection};
use uuid::Uuid;

pub struct ResolvedRecipient {
    pub contact_id: String,
    pub display_name: String,
    pub card_pan_masked: String,
    pub card_token: String,
    pub network: CardNetwork,
}

pub fn normalize_ru_alias(input: &str) -> String {
    input
        .trim()
        .to_lowercase()
        .replace('ё', "е")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Детерминированно генерирует русские падежные формы для родственных слов и частых имён (F4.2).
/// Возвращает уникальные нормализованные формы (не включая исходную `norm`, если она уже передана отдельно).
pub fn alias_forms_ru(raw_alias: &str) -> Vec<String> {
    let norm = normalize_ru_alias(raw_alias);
    if norm.is_empty() {
        return Vec::new();
    }

    let mut forms = Vec::new();
    let mut push_unique = |s: String| {
        if !s.is_empty() && !forms.contains(&s) {
            forms.push(s);
        }
    };
    push_unique(norm.clone());

    // 1. Словарь частых родственных обращений
    let kinship_groups: &[&[&str]] = &[
        &["папа", "папы", "папе", "папу", "папой", "отец", "отца", "отцу", "отцом", "батя", "бате", "батю"],
        &["мама", "мамы", "маме", "маму", "мамой", "мать", "матери"],
        &["брат", "брата", "брату", "братом", "братишка", "братишке", "братишку"],
        &["сестра", "сестры", "сестре", "сестру", "сестрой", "сестренка", "сестренке", "сестренку"],
        &["жена", "жены", "жене", "жену", "женой", "супруга", "супруге", "супругу"],
        &["муж", "мужа", "мужу", "мужем", "супруг", "супруга", "супругу"],
        &["сын", "сына", "сыну", "сыном"],
        &["дочь", "дочери", "дочка", "дочки", "дочке", "дочку", "дочкой"],
        &["дедушка", "дедушки", "дедушке", "дедушку", "дедушкой", "дед", "деда", "деду", "дедом"],
        &["бабушка", "бабушки", "бабушке", "бабушку", "бабушкой"],
        &["дядя", "дяди", "дяде", "дядю", "дядей"],
        &["тетя", "тети", "тете", "тетю", "тетей"],
        &["друг", "друга", "другу", "другом"],
        &["подруга", "подруги", "подруге", "подругу", "подругой"],
    ];

    for group in kinship_groups {
        if group.contains(&norm.as_str()) {
            for &w in *group {
                push_unique(w.to_string());
            }
            return forms;
        }
    }

    // 2. Морфологические правила для однословных русских и узбекских имён
    if !norm.contains(' ') && norm.chars().all(|c| c.is_alphabetic()) {
        if let Some(stem) = norm.strip_suffix("ия") {
            if !stem.is_empty() {
                for suf in ["ия", "ии", "ию", "ией"] {
                    push_unique(format!("{stem}{suf}"));
                }
            }
        } else if let Some(stem) = norm.strip_suffix('а') {
            if !stem.is_empty() {
                for suf in ["а", "е", "ы", "и", "у", "ой", "ей"] {
                    push_unique(format!("{stem}{suf}"));
                }
            }
        } else if let Some(stem) = norm.strip_suffix('я') {
            if !stem.is_empty() {
                for suf in ["я", "е", "и", "ю", "ей"] {
                    push_unique(format!("{stem}{suf}"));
                }
            }
        } else if let Some(stem) = norm.strip_suffix('й') {
            if !stem.is_empty() {
                for suf in ["й", "я", "ю", "ем"] {
                    push_unique(format!("{stem}{suf}"));
                }
            }
        } else if let Some(stem) = norm.strip_suffix('ь') {
            if !stem.is_empty() {
                for suf in ["ь", "я", "ю", "ем", "и"] {
                    push_unique(format!("{stem}{suf}"));
                }
            }
        } else {
            // Согласная на конце («рустам», «тимур», «сардор», «алишер», «азиз», «иван», «максим»)
            for suf in ["", "а", "у", "ом"] {
                push_unique(format!("{norm}{suf}"));
            }
        }
    }

    forms
}

/// Добавляет контакт получателя и его русские алиасы («папа», «папе», «отец»),
/// автоматически генерируя падежные формы с `is_generated = 1` (F4.2).
/// Полный номер карты маскируется до записи в БД (п. 6).
pub fn add_contact_with_aliases(
    conn: &Connection,
    bins_cfg: &CardBinsConfig,
    display_name: &str,
    raw_card_pan: &str,
    card_token: &str,
    aliases_ru: &[String],
    now_ts: i64,
) -> Result<ContactRecord, CoreError> {
    let inspection = inspect_card_input(raw_card_pan, bins_cfg);
    if !inspection.is_luhn_valid {
        return Err(CoreError::InvalidCardNumber);
    }

    let contact_id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO contacts (id, display_name, card_pan_masked, card_token, network, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            contact_id,
            display_name.trim(),
            inspection.pan_masked_preview,
            card_token,
            inspection.network.as_str(),
            now_ts
        ],
    )?;

    let mut normalized_aliases = Vec::new();
    for alias in aliases_ru {
        let norm = normalize_ru_alias(alias);
        if !norm.is_empty() {
            conn.execute(
                "INSERT OR IGNORE INTO contact_aliases (contact_id, alias_normalized, is_generated)
                 VALUES (?1, ?2, 0)",
                params![contact_id, norm],
            )?;
            if !normalized_aliases.contains(&norm) {
                normalized_aliases.push(norm.clone());
            }
            for gen_form in alias_forms_ru(&norm) {
                if gen_form != norm {
                    conn.execute(
                        "INSERT OR IGNORE INTO contact_aliases (contact_id, alias_normalized, is_generated)
                         VALUES (?1, ?2, 1)",
                        params![contact_id, gen_form],
                    )?;
                }
            }
        }
    }

    Ok(ContactRecord {
        id: contact_id,
        display_name: display_name.trim().to_string(),
        card_pan_masked: inspection.pan_masked_preview,
        card_token: card_token.to_string(),
        network: inspection.network,
        aliases_ru: normalized_aliases,
    })
}

/// Удаляет контакт и каскадно удаляет его алиасы (F4.1).
pub fn delete_contact(conn: &Connection, contact_id: &str) -> Result<(), CoreError> {
    conn.execute(
        "DELETE FROM contact_aliases WHERE contact_id = ?1",
        params![contact_id],
    )?;
    conn.execute("DELETE FROM contacts WHERE id = ?1", params![contact_id])?;
    Ok(())
}

/// Возвращает список всех сохранённых контактов с их русскими алиасами.
pub fn list_contacts(conn: &Connection) -> Result<Vec<ContactRecord>, CoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, display_name, card_pan_masked, card_token, network
         FROM contacts
         ORDER BY created_at ASC, display_name ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            CardNetwork::from_db(&row.get::<_, String>(4)?),
        ))
    })?;

    let mut contacts = Vec::new();
    for r in rows {
        let (id, display_name, card_pan_masked, card_token, network) = r?;
        let mut alias_stmt = conn.prepare(
            "SELECT alias_normalized FROM contact_aliases WHERE contact_id = ?1 ORDER BY id ASC",
        )?;
        let alias_rows = alias_stmt.query_map(params![id], |ar| ar.get::<_, String>(0))?;
        let aliases_ru = alias_rows.collect::<Result<Vec<_>, _>>()?;
        contacts.push(ContactRecord {
            id,
            display_name,
            card_pan_masked,
            card_token,
            network,
            aliases_ru,
        });
    }
    Ok(contacts)
}

pub fn resolve_recipient_by_id(
    conn: &Connection,
    contact_id: &str,
) -> Result<ResolvedRecipient, CoreError> {
    conn.query_row(
        "SELECT id, display_name, card_pan_masked, card_token, network
         FROM contacts WHERE id = ?1",
        params![contact_id],
        |row| {
            Ok(ResolvedRecipient {
                contact_id: row.get(0)?,
                display_name: row.get(1)?,
                card_pan_masked: row.get(2)?,
                card_token: row.get(3)?,
                network: CardNetwork::from_db(&row.get::<_, String>(4)?),
            })
        },
    )
    .map_err(|_| CoreError::RecipientNotFound {
        query: contact_id.to_string(),
    })
}

/// Ищет контакт по русскому алиасу.
/// Если алиас совпал у нескольких контактов, возвращает DisambiguationRequired (п. 12).
pub fn resolve_recipient_by_alias(
    conn: &Connection,
    raw_query_ru: &str,
) -> Result<ResolvedRecipient, CoreError> {
    let norm = normalize_ru_alias(raw_query_ru);
    if norm.is_empty() {
        return Err(CoreError::RecipientNotFound {
            query: raw_query_ru.to_string(),
        });
    }

    let mut stmt = conn.prepare(
        "SELECT c.id, c.display_name, c.card_pan_masked, c.card_token, c.network
         FROM contact_aliases ca
         JOIN contacts c ON c.id = ca.contact_id
         WHERE ca.alias_normalized = ?1
         ORDER BY c.display_name ASC",
    )?;

    let rows = stmt.query_map(params![norm], |row| {
        Ok(ResolvedRecipient {
            contact_id: row.get(0)?,
            display_name: row.get(1)?,
            card_pan_masked: row.get(2)?,
            card_token: row.get(3)?,
            network: CardNetwork::from_db(&row.get::<_, String>(4)?),
        })
    })?;

    let mut matches = Vec::new();
    for r in rows {
        matches.push(r?);
    }

    match matches.len() {
        0 => Err(CoreError::RecipientNotFound {
            query: raw_query_ru.to_string(),
        }),
        1 => Ok(matches.remove(0)),
        _ => {
            let candidates = matches
                .into_iter()
                .map(|m| ContactCandidate {
                    contact_id: m.contact_id,
                    display_name: m.display_name,
                    card_pan_masked: m.card_pan_masked,
                    network: m.network,
                })
                .collect();
            Err(CoreError::DisambiguationRequired {
                alias: norm,
                candidates,
            })
        }
    }
}
