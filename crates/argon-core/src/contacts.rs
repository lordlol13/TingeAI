use crate::card::inspect_card_input;
use crate::config::CardBinsConfig;
use crate::error::CoreError;
use crate::types::{CardNetwork, ContactCandidate, ContactRecord};
use rusqlite::{params, Connection};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Clone)]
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
    let trimmed_name = display_name.trim();
    if trimmed_name.is_empty() {
        return Err(CoreError::ConfigError {
            reason: "Имя контакта не может быть пустым".to_string(),
        });
    }
    let trimmed_token = card_token.trim();
    if trimmed_token.is_empty() {
        return Err(CoreError::ConfigError {
            reason: "Токен карты контакта не может быть пустым".to_string(),
        });
    }

    let inspection = inspect_card_input(raw_card_pan, bins_cfg);
    if !inspection.is_luhn_valid {
        return Err(CoreError::InvalidCardNumber);
    }

    let contact_id = Uuid::new_v4().to_string();
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO contacts (id, display_name, card_pan_masked, card_token, network, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            contact_id,
            trimmed_name,
            inspection.pan_masked_preview,
            trimmed_token,
            inspection.network.as_str(),
            now_ts
        ],
    )?;

    let mut normalized_aliases = Vec::new();
    for alias in aliases_ru {
        let norm = normalize_ru_alias(alias);
        if !norm.is_empty() {
            tx.execute(
                "INSERT OR IGNORE INTO contact_aliases (contact_id, alias_normalized, is_generated)
                 VALUES (?1, ?2, 0)",
                params![contact_id, norm],
            )?;
            if !normalized_aliases.contains(&norm) {
                normalized_aliases.push(norm.clone());
            }
            for gen_form in alias_forms_ru(&norm) {
                if gen_form != norm {
                    tx.execute(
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
    let display_norm = normalize_ru_alias(trimmed_name);
    if !display_norm.is_empty() {
        tx.execute(
            "INSERT OR IGNORE INTO contact_aliases (contact_id, alias_normalized, is_generated)
             VALUES (?1, ?2, 1)",
            params![contact_id, display_norm],
        )?;
    }
    tx.commit()?;

    Ok(ContactRecord {
        id: contact_id,
        display_name: trimmed_name.to_string(),
        card_pan_masked: inspection.pan_masked_preview,
        card_token: trimmed_token.to_string(),
        network: inspection.network,
        aliases_ru: normalized_aliases,
    })
}

/// Удаляет контакт и каскадно удаляет его алиасы (F4.1), предварительно отвязывая
/// ссылки `pending_transactions.recipient_contact_id` для соблюдения `PRAGMA foreign_keys = ON`.
pub fn delete_contact(conn: &Connection, contact_id: &str) -> Result<(), CoreError> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE pending_transactions SET recipient_contact_id = NULL WHERE recipient_contact_id = ?1",
        params![contact_id],
    )?;
    tx.execute(
        "DELETE FROM contact_aliases WHERE contact_id = ?1",
        params![contact_id],
    )?;
    tx.execute("DELETE FROM contacts WHERE id = ?1", params![contact_id])?;
    tx.commit()?;
    Ok(())
}

/// Возвращает список всех сохранённых контактов с их русскими алиасами.
pub fn list_contacts(conn: &Connection) -> Result<Vec<ContactRecord>, CoreError> {
    let mut alias_stmt = conn.prepare(
        "SELECT contact_id, alias_normalized
         FROM contact_aliases
         ORDER BY id ASC",
    )?;
    let mut alias_map: HashMap<String, Vec<String>> = HashMap::new();
    let alias_rows = alias_stmt.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for ar in alias_rows {
        let (cid, alias) = ar?;
        alias_map.entry(cid).or_default().push(alias);
    }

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
        let aliases_ru = alias_map.remove(&id).unwrap_or_default();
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
        let query_tokens = clean_query_tokens(&norm);
        if !query_tokens.is_empty() {
            let contacts_with_aliases = load_contacts_with_aliases(conn)?;
            matches = match_by_token_intersection(&contacts_with_aliases, &query_tokens, false);
            if matches.is_empty() {
                matches = match_by_token_intersection(&contacts_with_aliases, &query_tokens, true);
            }
        }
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

fn bilingual_canonical_tokens(tok: &str) -> Vec<String> {
    let mut out = vec![tok.to_string()];
    // Узбекские дативные/притяжательные окончания в бытовых обращениях («Rustamga» -> «rustam», «otamga» -> «ota»)
    let mut bases = vec![tok.to_string()];
    for suf in ["larga", "lar", "mni", "mga", "ga", "ni", "da", "dan"] {
        if tok.len() > suf.len() + 2 {
            if let Some(stem) = tok.strip_suffix(suf) {
                bases.push(stem.to_string());
            }
        }
    }
    for suf in ["га", "ни", "да", "дан"] {
        if let Some(stem) = tok.strip_suffix(suf) {
            if stem.chars().count() >= 3 {
                bases.push(stem.to_string());
            }
        }
    }

    for b in bases {
        if !out.contains(&b) {
            out.push(b.clone());
        }
        let eq = match b.as_str() {
            "ota" | "otam" | "ота" | "отам" | "dada" | "dadam" => Some("папа"),
            "ona" | "onam" | "она" | "онам" | "oyi" | "oyim" => Some("мама"),
            "aka" | "akam" | "uka" | "ukam" | "ака" | "акам" | "ука" | "укам" => Some("брат"),
            "opa" | "opam" | "singil" | "singlim" | "опа" | "опам" | "сингил" => Some("сестра"),
            "dost" | "dostim" | "do'st" | "дуст" | "дустим" => Some("друг"),
            _ => None,
        };
        if let Some(ru) = eq {
            out.push(ru.to_string());
        }
        // Транслитерация латиницы в кириллицу и обратно
        let mut cyr = String::with_capacity(b.len() * 2);
        let chars: Vec<char> = b.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            if i + 1 < chars.len() {
                match (chars[i], chars[i + 1]) {
                    ('s', 'h') => { cyr.push('ш'); i += 2; continue; }
                    ('c', 'h') => { cyr.push('ч'); i += 2; continue; }
                    ('z', 'h') => { cyr.push('ж'); i += 2; continue; }
                    ('k', 'h') => { cyr.push('х'); i += 2; continue; }
                    ('y', 'a') => { cyr.push('я'); i += 2; continue; }
                    ('y', 'u') => { cyr.push('ю'); i += 2; continue; }
                    ('y', 'o') => { cyr.push('е'); i += 2; continue; }
                    ('t', 's') => { cyr.push('ц'); i += 2; continue; }
                    _ => {}
                }
            }
            match chars[i] {
                'a' => cyr.push('а'), 'b' => cyr.push('б'), 'v' => cyr.push('в'),
                'g' => cyr.push('г'), 'd' => cyr.push('д'), 'e' => cyr.push('е'),
                'j' => cyr.push('ж'), 'z' => cyr.push('з'), 'i' => cyr.push('и'),
                'y' => cyr.push('й'), 'k' => cyr.push('к'), 'l' => cyr.push('л'),
                'm' => cyr.push('м'), 'n' => cyr.push('н'), 'o' => cyr.push('о'),
                'p' => cyr.push('п'), 'r' => cyr.push('р'), 's' => cyr.push('с'),
                't' => cyr.push('т'), 'u' => cyr.push('у'), 'f' => cyr.push('ф'),
                'h' => cyr.push('х'), 'x' => cyr.push('х'), 'q' => cyr.push('к'),
                'w' => cyr.push('в'), 'c' => cyr.push('с'), '\'' | '’' => {}
                other => cyr.push(other),
            }
            i += 1;
        }
        if !cyr.is_empty() && !out.contains(&cyr) {
            for f in alias_forms_ru(&cyr) {
                if !out.contains(&f) {
                    out.push(f);
                }
            }
        }
    }
    out
}

fn load_contacts_with_aliases(
    conn: &Connection,
) -> Result<Vec<(ResolvedRecipient, Vec<String>)>, CoreError> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.display_name, c.card_pan_masked, c.card_token, c.network, ca.alias_normalized
         FROM contacts c
         LEFT JOIN contact_aliases ca ON ca.contact_id = c.id
         ORDER BY c.display_name ASC, c.id ASC, ca.id ASC",
    )?;
    let mut out: Vec<(ResolvedRecipient, Vec<String>)> = Vec::new();
    let mut index_by_id: HashMap<String, usize> = HashMap::new();
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            CardNetwork::from_db(&row.get::<_, String>(4)?),
            row.get::<_, Option<String>>(5)?,
        ))
    })?;
    for row_res in rows {
        let (id, display_name, card_pan_masked, card_token, network, alias_opt) = row_res?;
        if let Some(&idx) = index_by_id.get(&id) {
            if let Some(alias) = alias_opt {
                out[idx].1.push(alias);
            }
        } else {
            let idx = out.len();
            index_by_id.insert(id.clone(), idx);
            let aliases = alias_opt.into_iter().collect();
            out.push((
                ResolvedRecipient {
                    contact_id: id,
                    display_name,
                    card_pan_masked,
                    card_token,
                    network,
                },
                aliases,
            ));
        }
    }
    Ok(out)
}

fn match_by_token_intersection(
    contacts: &[(ResolvedRecipient, Vec<String>)],
    query_tokens: &[String],
    allow_bilingual_fallback: bool,
) -> Vec<ResolvedRecipient> {
    if query_tokens.is_empty() || contacts.is_empty() {
        return Vec::new();
    }

    let query_forms: Vec<HashSet<String>> = query_tokens
        .iter()
        .map(|qt| {
            let mut set: HashSet<String> = alias_forms_ru(qt).into_iter().collect();
            if allow_bilingual_fallback {
                set.extend(bilingual_canonical_tokens(qt));
            }
            set
        })
        .collect();

    let mut matched = Vec::new();
    for (contact, aliases) in contacts {
        let mut vocab: HashSet<String> = HashSet::new();
        let mut add_phrase_forms = |phrase: &str| {
            for tok in clean_query_tokens(&normalize_ru_alias(phrase)) {
                vocab.extend(alias_forms_ru(&tok));
                if allow_bilingual_fallback {
                    vocab.extend(bilingual_canonical_tokens(&tok));
                }
            }
        };

        add_phrase_forms(&contact.display_name);
        for alias in aliases {
            add_phrase_forms(alias);
        }

        // Все значимые токены запроса (или одна из их падежных форм) должны
        // присутствовать в словаре контакта.
        if query_forms
            .iter()
            .all(|q_set| q_set.iter().any(|qf| vocab.contains(qf)))
        {
            matched.push(contact.clone());
        }
    }

    matched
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

    #[test]
    fn delete_contact_detaches_pending_tx_fk_and_validates_non_empty_fields() {
        let db =
            EncryptedStorage::open(":memory:", b"0123456789abcdef0123456789abcdef").unwrap();
        let bins = test_bins();
        let limits: crate::config::EngineLimitsConfig =
            serde_json::from_str(include_str!("../../../config/test_engine_limits.json")).unwrap();

        // Reject empty display name or empty token
        assert!(matches!(
            add_contact_with_aliases(db.conn(), &bins, "   ", "8600 4900 0000 0000", "tok_1", &[], 1_700_000_000),
            Err(CoreError::ConfigError { .. })
        ));
        assert!(matches!(
            add_contact_with_aliases(db.conn(), &bins, "Мама", "8600 4900 0000 0000", "  ", &[], 1_700_000_000),
            Err(CoreError::ConfigError { .. })
        ));

        let card = crate::card::add_user_card(
            db.conn(),
            &bins,
            "8600 4900 0000 0000",
            100_000_000,
            true,
            1_700_000_000,
        )
        .unwrap();
        let contact = add_contact_with_aliases(
            db.conn(),
            &bins,
            "Папа",
            "9860 3500 0000 0009",
            "tok_dad_fk",
            &["папа".to_string()],
            1_700_000_000,
        )
        .unwrap();
        let ptx = crate::tx_pipeline::create_pending_tx_direct(
            db.conn(),
            &limits,
            &card.id,
            Some(&contact.id),
            &contact.display_name,
            &contact.card_token,
            5_000_000,
            crate::types::TxOrigin::Text,
            1_700_000_010,
        )
        .unwrap();

        // Deleting contact under PRAGMA foreign_keys = ON must succeed and detach pending_tx FK
        delete_contact(db.conn(), &contact.id).unwrap();
        assert!(list_contacts(db.conn()).unwrap().is_empty());
        let detached = crate::tx_pipeline::get_pending_tx(db.conn(), &ptx.id).unwrap();
        assert!(detached.recipient_contact_id.is_none());
    }
}
