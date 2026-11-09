package uz.tingeai.argon.ui.theme

import androidx.compose.ui.graphics.Color

enum class CardThemeKind(
    val key: String,
    val title: String,
    val subtitle: String,
    val balanceGradientStart: Color,
    val balanceGradientEnd: Color,
    val radialGlowColor: Color,
    val accentLabelColor: Color,
    val screenBackdropTop: Color,
    val screenBackdropBottom: Color,
    val cardSurfacePrimary: Color,
    val cardSurfaceSecondary: Color,
    val cardTextColor: Color
) {
    UZUM(
        key = "uzum",
        title = "Uzum Bank",
        subtitle = "Visa Virtual",
        balanceGradientStart = Color(0xFFAA89DE),
        balanceGradientEnd = Color(0xFF6536A5),
        radialGlowColor = Color(0xFF914CE7),
        accentLabelColor = Color(0xFFC3A1E5),
        screenBackdropTop = Color(0xFFF3EFFA),
        screenBackdropBottom = Color(0xFFE3D4F4),
        cardSurfacePrimary = Color(0xFF4D00BC),
        cardSurfaceSecondary = Color(0xFF984EF7),
        cardTextColor = Color(0xFFFFFFFF)
    ),
    KAPITAL(
        key = "kapital",
        title = "Kapitalbank",
        subtitle = "Visa Gold",
        balanceGradientStart = Color(0xFF76500D),
        balanceGradientEnd = Color(0xFFD18C26),
        radialGlowColor = Color(0xFFFFE875),
        accentLabelColor = Color(0xFFFFCF61),
        screenBackdropTop = Color(0xFFFBF6EC),
        screenBackdropBottom = Color(0xFFF2E2C4),
        cardSurfacePrimary = Color(0xFF20211F),
        cardSurfaceSecondary = Color(0xFF3A2C16),
        cardTextColor = Color(0xFFFFFFFF)
    ),
    MONIX(
        key = "monix",
        title = "Monix",
        subtitle = "Visa Debit",
        balanceGradientStart = Color(0xFF205F50),
        balanceGradientEnd = Color(0xFF75C8A8),
        radialGlowColor = Color(0xFFA4F1DF),
        accentLabelColor = Color(0xFFA0E4CC),
        screenBackdropTop = Color(0xFFEEF9F5),
        screenBackdropBottom = Color(0xFFD2EFE4),
        cardSurfacePrimary = Color(0xFF8BD4B1),
        cardSurfaceSecondary = Color(0xFFB5EDCE),
        cardTextColor = Color(0xFF1F2421)
    ),
    TBC(
        key = "tbc",
        title = "TBC Bank",
        subtitle = "Visa Classic",
        balanceGradientStart = Color(0xFF07535C),
        balanceGradientEnd = Color(0xFF379AA0),
        radialGlowColor = Color(0xFF31CDD7),
        accentLabelColor = Color(0xFF83D8DE),
        screenBackdropTop = Color(0xFFEEF8F9),
        screenBackdropBottom = Color(0xFFCFEBEF),
        cardSurfacePrimary = Color(0xFFE8EAE3),
        cardSurfaceSecondary = Color(0xFF08ADBB),
        cardTextColor = Color(0xFF151515)
    ),
    TEZ(
        key = "tez",
        title = "Tez",
        subtitle = "Visa Infinite",
        balanceGradientStart = Color(0xFF191B1A),
        balanceGradientEnd = Color(0xFF252727),
        radialGlowColor = Color(0xFF6B6C6B),
        accentLabelColor = Color(0xFFD5D6D3),
        screenBackdropTop = Color(0xFFF2F3F2),
        screenBackdropBottom = Color(0xFFDCDEDD),
        cardSurfacePrimary = Color(0xFF070808),
        cardSurfaceSecondary = Color(0xFF1E2020),
        cardTextColor = Color(0xFFFFFFFF)
    );

    companion object {
        fun fromIssuerName(issuerName: String?): CardThemeKind {
            val lower = issuerName.orEmpty().lowercase()
            return when {
                lower.contains("kapital") -> KAPITAL
                lower.contains("monix") -> MONIX
                lower.contains("tbc") -> TBC
                lower.contains("tez") -> TEZ
                else -> UZUM
            }
        }
    }
}
