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

    // 1. Словарь частых родственных и неформальных обращений
    let kinship_groups: &[&[&str]] = &[
        &[
            "папа", "папы", "папе", "папу", "папой", "папуля", "папули", "папуле", "папулю",
            "папулей", "папочка", "папочки", "папочке", "папочку", "папка", "папке", "папку",
            "отец", "отца", "отцу", "отцом", "батя", "бате", "батю",
        ],
        &[
            "мама", "мамы", "маме", "маму", "мамой", "мамуля", "мамули", "мамуле", "мамулю",
            "мамулей", "мамочка", "мамочки", "мамочке", "мамочку", "мамка", "мамке", "мамку",
            "мать", "матери",
        ],
        &[
            "брат", "брата", "брату", "братом", "братишка", "братишке", "братишку",
            "братан", "братана", "братану", "братаном", "братик", "братика", "братику",
        ],
        &[
            "сестра", "сестры", "сестре", "сестру", "сестрой", "сестренка", "сестренке",
            "сестренку", "сестричка", "сестрички", "сестричке", "сестричку",
        ],
        &[
            "жена", "жены", "жене", "жену", "женой", "супруга", "супруге", "супругу",
            "женушка", "женушке", "женушку",
        ],
        &["муж", "мужа", "мужу", "мужем", "супруг", "супруга", "супругу"],
        &["сын", "сына", "сыну", "сыном", "сынок", "сынка", "сынку", "сыночку", "сыночка"],
        &[
            "дочь", "дочери", "дочка", "дочки", "дочке", "дочку", "дочкой", "доченька",
            "доченьке", "доченьку",
        ],
        &[
            "дедушка", "дедушки", "дедушке", "дедушку", "дедушкой", "дед", "деда", "деду",
            "дедом", "дедуля", "дедуле", "дедулю",
        ],
        &[
            "бабушка", "бабушки", "бабушке", "бабушку", "бабушкой", "бабуля", "бабуле", "бабулю",
        ],
        &["дядя", "дяди", "дяде", "дядю", "дядей", "дядька", "дядьке"],
        &["тетя", "тети", "тете", "тетю", "тетей", "тетушка", "тетушке"],
        &["друг", "друга", "другу", "другом", "дружище", "кент", "кенту"],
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

    // Индексируем нормализованное отображаемое имя как сгенерированный алиас,
    // чтобы поиск по полному имени («Брат Рустам») работал даже без отдельного алиаса.
    let display_norm = normalize_ru_alias(display_name);
    if !display_norm.is_empty() {
        conn.execute(
            "INSERT OR IGNORE INTO contact_aliases (contact_id, alias_normalized, is_generated)
             VALUES (?1, ?2, 1)",
            params![contact_id, display_norm],
        )?;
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

    // Если точный индексный поиск не дал совпадений, применяем безопасное
    // токен-пересечение по display_name + всем алиасам (с падежными формами).
    // Например: «брату Рустаму» -> ["брату", "рустаму"] однозначно найдёт «Брат Рустам»,
    // но «брату Васе» вернёт RecipientNotFound (токен «васе» отсутствует).
    if matches.is_empty() {
        matches = resolve_by_token_intersection(conn, &norm)?;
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

fn clean_query_tokens(norm: &str) -> Vec<String> {
    const IGNORED_WORDS: &[&str] = &["к", "ко", "для", "на", "от", "sms", "telegram", "whatsapp", "tg", "wa"];
    norm.split_whitespace()
        .map(|t| {
            t.trim_matches(|c: char| !c.is_alphanumeric())
                .to_string()
        })
        .filter(|t| !t.is_empty() && !IGNORED_WORDS.contains(&t.as_str()))
        .collect()
}

fn resolve_by_token_intersection(
    conn: &Connection,
    norm_query: &str,
) -> Result<Vec<ResolvedRecipient>, CoreError> {
    let query_tokens = clean_query_tokens(norm_query);
    if query_tokens.is_empty() {
        return Ok(Vec::new());
    }

    // Загружаем контакты и их алиасы
    let mut c_stmt = conn.prepare(
        "SELECT id, display_name, card_pan_masked, card_token, network
         FROM contacts
         ORDER BY display_name ASC",
    )?;
    let contacts_iter = c_stmt.query_map([], |row| {
        Ok(ResolvedRecipient {
            contact_id: row.get(0)?,
            display_name: row.get(1)?,
            card_pan_masked: row.get(2)?,
            card_token: row.get(3)?,
            network: CardNetwork::from_db(&row.get::<_, String>(4)?),
        })
    })?;

    let mut a_stmt = conn.prepare(
        "SELECT alias_normalized FROM contact_aliases WHERE contact_id = ?1",
    )?;

    let mut matched = Vec::new();
    for contact_res in contacts_iter {
        let contact = contact_res?;
        let mut vocab: Vec<String> = Vec::new();

        let mut add_phrase_forms = |phrase: &str| {
            for tok in clean_query_tokens(&normalize_ru_alias(phrase)) {
                for form in alias_forms_ru(&tok) {
                    if !vocab.contains(&form) {
                        vocab.push(form);
                    }
                }
            }
        };

        add_phrase_forms(&contact.display_name);
        let aliases = a_stmt.query_map(params![&contact.contact_id], |row| row.get::<_, String>(0))?;
        for alias_res in aliases {
            add_phrase_forms(&alias_res?);
        }

        // Все значимые токены запроса (или одна из их падежных форм) должны
        // присутствовать в словаре контакта.
        let all_tokens_match = query_tokens.iter().all(|qt| {
            let q_forms = alias_forms_ru(qt);
            q_forms.iter().any(|qf| vocab.contains(qf))
        });

        if all_tokens_match {
            matched.push(contact);
        }
    }

    Ok(matched)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::CardBinsConfig;
    use crate::storage::EncryptedStorage;

    fn test_bins() -> CardBinsConfig {
        serde_json::from_str(include_str!("../../../config/test_card_bins.json")).unwrap()
    }

    #[test]
    fn resolves_multiword_kinship_and_informal_forms() {
        let db =
            EncryptedStorage::open(":memory:", b"0123456789abcdef0123456789abcdef").unwrap();
        let bins = test_bins();

        add_contact_with_aliases(
            db.conn(),
            &bins,
            "Папа",
            "8600 4900 0000 0000",
            "tok_dad",
            &["папа".to_string()],
            1_700_000_000,
        )
        .unwrap();
        add_contact_with_aliases(
            db.conn(),
            &bins,
            "Брат Рустам",
            "9860 3500 0000 0009",
            "tok_rustam",
            &["брат".to_string()],
            1_700_000_000,
        )
        .unwrap();
        add_contact_with_aliases(
            db.conn(),
            &bins,
            "Брат Тимур",
            "8600 1200 0000 0003",
            "tok_timur",
            &["брат".to_string()],
            1_700_000_000,
        )
        .unwrap();
        add_contact_with_aliases(
            db.conn(),
            &bins,
            "Алиса Смирнова",
            "4242 4242 4242 4242",
            "tok_alisa",
            &[],
            1_700_000_000,
        )
        .unwrap();

        // Неформальное обращение
        let dad = resolve_recipient_by_alias(db.conn(), "папуле").unwrap();
        assert_eq!(dad.display_name, "Папа");

        // Одно слово «брату» по-прежнему даёт DisambiguationRequired
        let ambig = resolve_recipient_by_alias(db.conn(), "брату");
        assert!(matches!(
            ambig,
            Err(CoreError::DisambiguationRequired { candidates, .. }) if candidates.len() == 2
        ));

        // Уточнённое «брату Рустаму» однозначно находит «Брат Рустам»
        let rustam = resolve_recipient_by_alias(db.conn(), "брату Рустаму").unwrap();
        assert_eq!(rustam.display_name, "Брат Рустам");

        // Несуществующий «брату Васе» НЕ попадает в Рустама/Тимура
        let unknown = resolve_recipient_by_alias(db.conn(), "брату Васе");
        assert!(matches!(unknown, Err(CoreError::RecipientNotFound { .. })));

        // Поиск по падежной форме полного имени без явных алиасов
        let alisa = resolve_recipient_by_alias(db.conn(), "Алисе Смирновой").unwrap();
        assert_eq!(alisa.display_name, "Алиса Смирнова");
    }
}
