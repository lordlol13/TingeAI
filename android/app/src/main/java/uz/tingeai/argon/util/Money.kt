package uz.tingeai.argon.util

/**
 * Строгое целочисленное форматирование сумм в тийинах (`Long`) без `Float` / `Double`.
 * 1 сум = 100 тийинов.
 */
object Money {
    fun formatTiyinToUzs(tiyin: Long, includeCurrency: Boolean = true): String {
        val negative = tiyin < 0L
        val absTiyin = if (negative) -tiyin else tiyin
        val uzsWhole = absTiyin / 100L
        val grouped = formatWithSpaces(uzsWhole)
        val prefix = if (negative) "- " else ""
        return if (includeCurrency) "$prefix$grouped сум" else "$prefix$grouped"
    }

    fun formatSignedTiyin(tiyin: Long, isInflow: Boolean): String {
        val absTiyin = if (tiyin < 0L) -tiyin else tiyin
        val uzsWhole = absTiyin / 100L
        val grouped = formatWithSpaces(uzsWhole)
        val sign = if (isInflow) "+ " else "- "
        return "$sign$grouped сум"
    }

    fun formatWithSpaces(number: Long): String {
        val raw = number.toString()
        val sb = StringBuilder()
        for (i in raw.indices) {
            if (i > 0 && (raw.length - i) % 3 == 0) {
                sb.append(' ')
            }
            sb.append(raw[i])
        }
        return sb.toString()
    }
}
