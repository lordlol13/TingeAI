package uz.tingeai.argon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uz.tingeai.argon.ui.components.computeCardRelativeDepth
import uz.tingeai.argon.ui.components.computeSafeActiveIndex
import uz.tingeai.argon.ui.components.formatTashkentDateLabel
import uz.tingeai.argon.ui.components.formatTashkentDateTimeShort
import uz.tingeai.argon.ui.components.parseUzsToTiyinChecked
import uz.tingeai.argon.ui.theme.CardThemeKind
import uz.tingeai.argon.util.Money

/**
 * Production JVM unit tests covering:
 * 1. [computeSafeActiveIndex] and [computeCardRelativeDepth] from CardStackCarousel.kt.
 * 2. [CardThemeKind] issuer mapping and theme integrity from WalletTheme.kt.
 * 3. [Money], [parseUzsToTiyinChecked], [formatTashkentDateLabel], and [formatTashkentDateTimeShort].
 */
class Milestone4PerformanceStressTest {

    // =========================================================================
    // 1. CARD STACK CAROUSEL REAL INDEX & RELATIVE DEPTH MATH
    // =========================================================================

    @Test
    fun computeSafeActiveIndexClampsBoundsAndHandlesEmptyStacks() {
        assertEquals(0, computeSafeActiveIndex(0, 0))
        assertEquals(0, computeSafeActiveIndex(-1, 0))
        assertEquals(0, computeSafeActiveIndex(5, 0))
        assertEquals(0, computeSafeActiveIndex(2, -4))

        assertEquals(0, computeSafeActiveIndex(-100, 5))
        assertEquals(0, computeSafeActiveIndex(0, 5))
        assertEquals(2, computeSafeActiveIndex(2, 5))
        assertEquals(4, computeSafeActiveIndex(4, 5))
        assertEquals(4, computeSafeActiveIndex(5, 5))
        assertEquals(4, computeSafeActiveIndex(999, 5))

        // Single card stack always resolves to 0
        assertEquals(0, computeSafeActiveIndex(-1, 1))
        assertEquals(0, computeSafeActiveIndex(0, 1))
        assertEquals(0, computeSafeActiveIndex(1, 1))
    }

    @Test
    fun computeCardRelativeDepthFormsCompletePermutationAcrossCardCounts() {
        for (cardCount in 1..8) {
            for (activeIdx in 0 until cardCount) {
                val depths = (0 until cardCount).map { i ->
                    computeCardRelativeDepth(i, activeIdx, cardCount)
                }

                // Active card is always on top (depth 0)
                assertEquals(0, depths[activeIdx])

                // Every depth in 0 until cardCount appears exactly once
                assertEquals((0 until cardCount).toSet(), depths.toSet())

                // Next card in stack wraps around to depth 1 when cardCount > 1
                if (cardCount > 1) {
                    val nextIdx = (activeIdx + 1) % cardCount
                    assertEquals(1, computeCardRelativeDepth(nextIdx, activeIdx, cardCount))
                    val prevIdx = (activeIdx - 1 + cardCount) % cardCount
                    assertEquals(cardCount - 1, computeCardRelativeDepth(prevIdx, activeIdx, cardCount))
                }
            }
        }
    }

    @Test
    fun computeCardRelativeDepthNeverProducesNegativeValuesForAnomalousInputs() {
        assertEquals(0, computeCardRelativeDepth(0, 0, 0))
        assertEquals(0, computeCardRelativeDepth(3, 1, -2))

        val cardCount = 5
        val adversarialActives = listOf(-1000, -5, -1, 0, 2, 4, 5, 6, 1000)
        val adversarialIndices = listOf(-50, -6, -1, 0, 1, 4, 5, 17, 100)

        for (active in adversarialActives) {
            for (index in adversarialIndices) {
                val depth = computeCardRelativeDepth(index, active, cardCount)
                assertTrue(
                    "depth=$depth for index=$index active=$active count=$cardCount must be in 0..4",
                    depth in 0 until cardCount
                )
            }
        }

        // Specifically verify the historical negative-remainder failure case (index=0, active=6, size=5):
        // active clamps to 4, so depth = ((0 - 4) % 5 + 5) % 5 = 1 (never -1).
        assertEquals(1, computeCardRelativeDepth(index = 0, activeIndex = 6, cardCount = 5))
    }

    // =========================================================================
    // 2. CARD THEME KIND ISSUER RESOLUTION
    // =========================================================================

    @Test
    fun cardThemeKindMapsAllKnownIssuersAndFallsBackToUzum() {
        assertEquals(CardThemeKind.UZUM, CardThemeKind.fromIssuerName("Uzum Bank"))
        assertEquals(CardThemeKind.UZUM, CardThemeKind.fromIssuerName("uzum"))
        assertEquals(CardThemeKind.KAPITAL, CardThemeKind.fromIssuerName("Kapitalbank"))
        assertEquals(CardThemeKind.KAPITAL, CardThemeKind.fromIssuerName("KAPITAL Visa Gold"))
        assertEquals(CardThemeKind.MONIX, CardThemeKind.fromIssuerName("Monix"))
        assertEquals(CardThemeKind.TBC, CardThemeKind.fromIssuerName("TBC Bank"))
        assertEquals(CardThemeKind.TEZ, CardThemeKind.fromIssuerName("Tez Metal"))

        // Unknown, empty, and null issuers default cleanly to UZUM
        assertEquals(CardThemeKind.UZUM, CardThemeKind.fromIssuerName(null))
        assertEquals(CardThemeKind.UZUM, CardThemeKind.fromIssuerName(""))
        assertEquals(CardThemeKind.UZUM, CardThemeKind.fromIssuerName("Humo Unknown"))

        // Every enum entry has a unique non-blank key, title, and subtitle
        val keys = CardThemeKind.entries.map { it.key }
        assertEquals(CardThemeKind.entries.size, keys.toSet().size)
        for (theme in CardThemeKind.entries) {
            assertTrue(theme.key.isNotBlank())
            assertTrue(theme.title.isNotBlank())
            assertTrue(theme.subtitle.isNotBlank())
            assertNotEquals(theme.cardSurfacePrimary, theme.cardTextColor)
        }
    }

    // =========================================================================
    // 3. INTEGER MONEY & TASHKENT DATE/TIME FORMATTING
    // =========================================================================

    @Test
    fun moneyFormatsTiyinExactlyWithoutFloatingPoint() {
        assertEquals("0 сум", Money.formatTiyinToUzs(0L))
        assertEquals("0", Money.formatTiyinToUzs(0L, includeCurrency = false))
        assertEquals("1 сум", Money.formatTiyinToUzs(100L))
        assertEquals("0 сум", Money.formatTiyinToUzs(99L))
        assertEquals("50 000 сум", Money.formatTiyinToUzs(5_000_000L))
        assertEquals("20 350 000 сум", Money.formatTiyinToUzs(2_035_000_000L))
        assertEquals("20 350 000", Money.formatTiyinToUzs(2_035_000_000L, includeCurrency = false))
        assertEquals("- 15 000 сум", Money.formatTiyinToUzs(-1_500_000L))

        assertEquals("+ 50 000 сум", Money.formatSignedTiyin(5_000_000L, isInflow = true))
        assertEquals("- 50 000 сум", Money.formatSignedTiyin(5_000_000L, isInflow = false))
        assertEquals("+ 50 000 сум", Money.formatSignedTiyin(-5_000_000L, isInflow = true))

        assertEquals("0", Money.formatWithSpaces(0L))
        assertEquals("999", Money.formatWithSpaces(999L))
        assertEquals("1 000", Money.formatWithSpaces(1_000L))
        assertEquals("1 234 567", Money.formatWithSpaces(1_234_567L))
    }

    @Test
    fun parseUzsToTiyinCheckedHandlesExactMaxBoundAndRejectsMalformedInputs() {
        val maxUzs = Long.MAX_VALUE / 100L
        assertEquals(maxUzs * 100L, parseUzsToTiyinChecked(maxUzs.toString()))
        assertNull(parseUzsToTiyinChecked((maxUzs + 1L).toString()))
        assertEquals(100L, parseUzsToTiyinChecked("1"))
        assertEquals(20_350_000_00L, parseUzsToTiyinChecked("20 350\u00A0000"))

        for (bad in listOf("", " ", "0", "-1", "+100", "10.00", "10,00", "100 сум", "99999999999999999999")) {
            assertNull("Expected null for invalid input '$bad'", parseUzsToTiyinChecked(bad))
        }
    }

    @Test
    fun tashkentDateTimeFormattersRespectUtcPlusFiveMidnightBoundary() {
        // 2026-10-31T18:59:00Z == 2026-10-31 23:59 Asia/Tashkent
        val oct31LateTashkent = 1793473140L
        // 2026-10-31T19:00:00Z == 2026-11-01 00:00 Asia/Tashkent
        val nov01MidnightTashkent = 1793473200L
        // 2026-11-01T10:05:00Z == 2026-11-01 15:05 Asia/Tashkent
        val nov01AfternoonTashkent = 1793527500L

        assertEquals("31.10 23:59", formatTashkentDateTimeShort(oct31LateTashkent))
        assertEquals("01.11 00:00", formatTashkentDateTimeShort(nov01MidnightTashkent))
        assertEquals("01.11 15:05", formatTashkentDateTimeShort(nov01AfternoonTashkent))

        assertEquals("Сегодня", formatTashkentDateLabel(nov01MidnightTashkent, nov01AfternoonTashkent))
        assertEquals("Вчера", formatTashkentDateLabel(oct31LateTashkent, nov01AfternoonTashkent))
    }
}
