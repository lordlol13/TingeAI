package uz.tingeai.argon.util

/**
 * Строгое целочисленное форматирование сумм в тийинах (`Long`) без `Float` / `Double`.
 * 1 сум = 100 тийинов.
 */
object Money {
    fun formatTiyinToUzs(tiyin: Long, includeCurrency: Boolean = true): String {
        val negative = tiyin < 0L
        // Делим до смены знака, чтобы избежать переполнения при Long.MIN_VALUE
        val uzsWhole = if (negative) -(tiyin / 100L) else tiyin / 100L
        val grouped = formatWithSpaces(uzsWhole)
        val prefix = if (negative) "- " else ""
        return if (includeCurrency) "$prefix$grouped сум" else "$prefix$grouped"
    }

    fun formatSignedTiyin(tiyin: Long, isInflow: Boolean): String {
        val uzsWhole = if (tiyin < 0L) -(tiyin / 100L) else tiyin / 100L
        val grouped = formatWithSpaces(uzsWhole)
        val sign = if (isInflow) "+ " else "- "
        return "$sign$grouped сум"
    }

    fun formatWithSpaces(number: Long): String {
        val raw = number.toString()
        val negative = raw.startsWith('-')
        val digits = if (negative) raw.substring(1) else raw
        val sb = StringBuilder(raw.length + digits.length / 3)
        if (negative) {
            sb.append('-')
        }
        for (i in digits.indices) {
            if (i > 0 && (digits.length - i) % 3 == 0) {
                sb.append(' ')
            }
            sb.append(digits[i])
        }
        return sb.toString()
    }
}
