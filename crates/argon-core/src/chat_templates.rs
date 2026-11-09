//! Шаблоны русских карточек чат-ленты и форматирование денежных сумм из тийинов (`i64`) (F5.2).

/// Форматирует сумму в тийинах (`1 сум = 100 тийинов`) в человекочитаемую русскую строку:
/// - `0` -> `"0 сум"`
/// - `1` -> `"0,01 сум"`
/// - `5_000_000` -> `"50 000 сум"`
/// - `150_000_000` -> `"1 500 000 сум"`
pub fn format_tiyin_ru(amount_tiyin: i64) -> String {
    let sign = if amount_tiyin < 0 { "-" } else { "" };
    let abs_tiyin = amount_tiyin.unsigned_abs();
    let uzs = abs_tiyin / 100;
    let tiyin_rem = abs_tiyin % 100;

    let uzs_formatted = format_thousands_sep(uzs);
    if tiyin_rem == 0 {
        format!("{sign}{uzs_formatted} сум")
    } else {
        format!("{sign}{uzs_formatted},{tiyin_rem:02} сум")
    }
}

fn format_thousands_sep(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (idx, ch) in s.chars().enumerate() {
        if idx > 0 && (s.len() - idx).is_multiple_of(3) {
            out.push(' ');
        }
        out.push(ch);
    }
    out
}

pub fn format_new_bill_detected_ru(merchant: &str, amount_tiyin: i64) -> String {
    let formatted = format_tiyin_ru(amount_tiyin);
    format!("Увидел счёт за «{merchant}» на {formatted} — оплатить сейчас?")
}

pub fn format_bill_due_soon_ru(title: &str, days_left: i64, amount_tiyin: i64) -> String {
    let formatted = format_tiyin_ru(amount_tiyin);
    let day_word = match days_left {
        0 => "сегодня".to_string(),
        1 => "через 1 день".to_string(),
        2..=4 => format!("через {days_left} дня"),
        _ => format!("через {days_left} дней"),
    };
    format!("Напоминание: регулярный платёж «{title}» ({day_word}) на сумму {formatted}. Оплатить?")
}

pub fn format_spend_anomaly_ru(category_ru: &str, current_tiyin: i64, growth_pct: i64) -> String {
    let formatted = format_tiyin_ru(current_tiyin);
    format!(
        "Заметил рост расходов в категории «{category_ru}»: {formatted} в этом месяце (+{growth_pct}% к вашему среднему уровню)."
    )
}
