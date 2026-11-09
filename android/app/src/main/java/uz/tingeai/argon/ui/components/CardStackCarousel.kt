package uz.tingeai.argon.ui.components

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import uniffi.argon_core.Card
import uz.tingeai.argon.ui.theme.CardThemeKind

/**
 * Интерактивная 3D-стопка банковских карт 1:1 по макету Figma
 * (nodes 49:424, 45:3521, 45:3618, 45:3719, 45:3850, 45:3979).
 *
 * Точные размеры слоёв в стопке Figma (высота контейнера 263dp):
 * - depth 0 (передняя): 348×225dp, y = 38dp
 * - depth 1 (средняя):  338×215dp, y = 14dp (с матовой тонировкой)
 * - depth 2 (задняя):   324×212dp, y = 0dp  (с матовой тонировкой)
 */
@Composable
fun CardStackCarousel(
    cards: List<Card>,
    activeIndex: Int,
    onSelectIndex: (Int) -> Unit,
    modifier: Modifier = Modifier
) {
    if (cards.isEmpty()) return

    var dragDeltaX by remember { mutableFloatStateOf(0f) }

    Box(
        modifier = modifier
            .width(348.dp)
            .height(263.dp)
            .pointerInput(cards.size, activeIndex) {
                detectHorizontalDragGestures(
                    onDragEnd = {
                        if (dragDeltaX < -55f) {
                            onSelectIndex((activeIndex + 1) % cards.size)
                        } else if (dragDeltaX > 55f) {
                            onSelectIndex((activeIndex - 1 + cards.size) % cards.size)
                        }
                        dragDeltaX = 0f
                    },
                    onDragCancel = { dragDeltaX = 0f },
                    onHorizontalDrag = { _, dragAmount ->
                        dragDeltaX += dragAmount
                    }
                )
            },
        contentAlignment = Alignment.TopCenter
    ) {
        for (i in cards.indices) {
            val relativeDepth = (i - activeIndex + cards.size) % cards.size
            if (relativeDepth > 2) continue

            val card = cards[i]
            val theme = CardThemeKind.fromIssuerName(card.issuerName)

            val targetWidth by animateDpAsState(
                targetValue = when (relativeDepth) {
                    0 -> 348.dp
                    1 -> 338.dp
                    else -> 324.dp
                },
                animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
                label = "cardWidth"
            )

            val targetHeight by animateDpAsState(
                targetValue = when (relativeDepth) {
                    0 -> 225.dp
                    1 -> 215.dp
                    else -> 212.dp
                },
                animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
                label = "cardHeight"
            )

            val targetOffsetY by animateDpAsState(
                targetValue = when (relativeDepth) {
                    0 -> 38.dp
                    1 -> 14.dp
                    else -> 0.dp
                },
                animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
                label = "cardOffsetY"
            )

            Box(
                modifier = Modifier
                    .zIndex((10 - relativeDepth).toFloat())
                    .offset(
                        x = if (relativeDepth == 0) (dragDeltaX * 0.18f).dp else 0.dp,
                        y = targetOffsetY
                    )
                    .width(targetWidth)
                    .height(targetHeight)
                    .shadow(
                        elevation = if (relativeDepth == 0) 20.dp else 6.dp,
                        shape = RoundedCornerShape(17.dp)
                    )
                    .clip(RoundedCornerShape(17.dp))
                    .clickable { onSelectIndex(i) }
            ) {
                FigmaCardFaceContent(card = card, theme = theme)

                // В макете Figma задние карты (depth 1 и depth 2) выступают как приглушенные слои
                if (relativeDepth == 1) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(Color(0xFF20211F).copy(alpha = 0.86f))
                    )
                } else if (relativeDepth == 2) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(Color(0xFFDDE3DE).copy(alpha = 0.90f))
                    )
                }
            }
        }
    }
}

@Composable
private fun FigmaCardFaceContent(card: Card, theme: CardThemeKind) {
    when (theme) {
        CardThemeKind.UZUM -> UzumCardFace()
        CardThemeKind.KAPITAL -> KapitalCardFace()
        CardThemeKind.MONIX -> MonixCardFace()
        CardThemeKind.TBC -> TbcCardFace()
        CardThemeKind.TEZ -> TezCardFace()
    }
}

/**
 * 1. UZUM BANK (Figma node 49:424 / Image 1)
 * Глубокий фиолетовый фон #7000FF, крупная лавандовая надпись "uzum" (#BC83F0)
 * и золотой EMV-чип в правом нижнем углу (минималистичный дизайн без лишних надписей).
 */
@Composable
private fun UzumCardFace() {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                brush = Brush.linearGradient(
                    colors = listOf(Color(0xFF7000FF), Color(0xFF5D00D6))
                )
            )
    ) {
        Text(
            text = "uzum",
            color = Color(0xFFBC83F0),
            fontSize = 138.sp,
            fontWeight = FontWeight.ExtraBold,
            letterSpacing = (-6).sp,
            modifier = Modifier.offset(x = 12.dp, y = (-28).dp)
        )

        // Золотой EMV-чип в правом нижнем углу
        EmvGoldChip(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 26.dp, bottom = 22.dp)
                .width(44.dp)
                .height(34.dp)
        )
    }
}

/**
 * 2. KAPITALBANK (Figma node 45:3618)
 * Графитовый фон #20211F, жёлтый шильдик KAPITALBANK (#FFE02B) сверху слева,
 * 7 волнообразных шёлковых линий и логотип VISA Gold.
 */
@Composable
private fun KapitalCardFace() {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF20211F))
    ) {
        // Шёлковые золотисто-зелёные волны
        Canvas(modifier = Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            for (k in 0..6) {
                val offset = k * 14f
                val path = Path().apply {
                    moveTo(w * 0.28f - offset, -20f)
                    cubicTo(
                        w * 0.56f, h * 0.25f + offset,
                        w * 0.35f, h * 0.72f - offset,
                        w * 0.88f + offset * 0.5f, h + 20f
                    )
                }
                drawPath(
                    path = path,
                    color = Color(0xFFD7C878).copy(alpha = 0.22f - k * 0.02f),
                    style = Stroke(width = 3.2f)
                )
            }
        }

        // Жёлтый бейдж KAPITALBANK в левом верхнем углу (120×30dp, roundedBottomEnd = 10dp)
        Box(
            modifier = Modifier
                .width(120.dp)
                .height(30.dp)
                .clip(RoundedCornerShape(bottomEnd = 10.dp))
                .background(Color(0xFFFFE02B)),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = "KAPITALBANK",
                color = Color(0xFF1E1F1D),
                fontSize = 11.sp,
                fontWeight = FontWeight.ExtraBold,
                letterSpacing = 0.4.sp
            )
        }

        // Горизонтальный EMV-чип слева (42×31dp)
        EmvGoldChip(
            modifier = Modifier
                .padding(start = 26.dp, top = 77.dp)
                .width(42.dp)
                .height(31.dp)
        )

        // VISA Gold в правом нижнем углу
        Column(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 22.dp, bottom = 14.dp),
            horizontalAlignment = Alignment.End
        ) {
            Text(
                text = "VISA",
                color = Color.White,
                fontSize = 24.sp,
                fontStyle = FontStyle.Italic,
                fontWeight = FontWeight.Black
            )
            Text(
                text = "Gold",
                color = Color.White.copy(alpha = 0.85f),
                fontSize = 9.sp,
                fontWeight = FontWeight.SemiBold
            )
        }
    }
}

/**
 * 3. MONIX (Figma node 45:3719)
 * Мятно-бирюзовый градиент, крупный тёмный логотип MONIX сверху слева,
 * EMV-чип, номер карты 4400 9980 2841 2872 и подпись CARD HOLDER / MATTEO RICCI.
 */
@Composable
private fun MonixCardFace() {
    val darkTeal = Color(0xFF0A2E2C)
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                brush = Brush.linearGradient(
                    colors = listOf(Color(0xFF8CE2DC), Color(0xFF56C5BC), Color(0xFF7AD9D1))
                )
            )
            .padding(horizontal = 24.dp, vertical = 20.dp)
    ) {
        Text(
            text = "MONIX",
            color = darkTeal,
            fontSize = 30.sp,
            fontWeight = FontWeight.Black,
            letterSpacing = (-0.8).sp,
            modifier = Modifier.align(Alignment.TopStart)
        )

        EmvGoldChip(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(bottom = 6.dp)
                .width(42.dp)
                .height(31.dp)
        )

        Text(
            text = "VISA",
            color = darkTeal,
            fontSize = 24.sp,
            fontStyle = FontStyle.Italic,
            fontWeight = FontWeight.Black,
            modifier = Modifier.align(Alignment.BottomEnd)
        )
    }
}

/**
 * 4. TBC BANK (Figma node 45:3850)
 * Светло-оливковый корпус #E8EAE3 с 12 вертикальными цветными полосами по центру,
 * золотым EMV-чипом слева и логотипом TBC справа сверху.
 */
@Composable
private fun TbcCardFace() {
    val stripeColors = listOf(
        Color(0xFF64C7A8),
        Color(0xFF3CA378),
        Color(0xFF08616B),
        Color(0xFF4886BF),
        Color(0xFF092F65),
        Color(0xFF76C67E),
        Color(0xFF128B99),
        Color(0xFF7A6B4D),
        Color(0xFFB24C97),
        Color(0xFF08ADBB),
        Color(0xFF767A3C),
        Color(0xFF93B840)
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFFE8EAE3))
    ) {
        // 12 вертикальных цветных полос (x = 92dp, ширина каждой 13dp)
        Row(
            modifier = Modifier
                .padding(start = 92.dp)
                .fillMaxHeight()
        ) {
            stripeColors.forEach { stripeColor ->
                Box(
                    modifier = Modifier
                        .width(13.dp)
                        .fillMaxHeight()
                        .background(stripeColor)
                )
            }
        }

        // EMV-чип слева
        EmvGoldChip(
            modifier = Modifier
                .padding(start = 26.dp, top = 77.dp)
                .width(42.dp)
                .height(31.dp)
        )

        // Бренд TBC в правом верхнем углу
        Text(
            text = "TBC",
            color = Color(0xFF128B99),
            fontSize = 20.sp,
            fontWeight = FontWeight.Black,
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(top = 20.dp, end = 22.dp)
        )
    }
}

/**
 * 5. TEZ (Figma node 45:3979)
 * Чёрный шлифованный металл (#141515 -> #242625) с диагональным стальным отблеском,
 * логотипом "Tez" сверху слева, EMV-чипом и белым логотипом VISA.
 */
@Composable
private fun TezCardFace() {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                brush = Brush.linearGradient(
                    colors = listOf(Color(0xFF181919), Color(0xFF282A2A), Color(0xFF111212)),
                    start = Offset(0f, 0f),
                    end = Offset(900f, 600f)
                )
            )
            .padding(horizontal = 24.dp, vertical = 20.dp)
    ) {
        Text(
            text = "Tez",
            color = Color.White,
            fontSize = 28.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = (-0.8).sp,
            modifier = Modifier.align(Alignment.TopStart)
        )

        EmvGoldChip(
            modifier = Modifier
                .padding(top = 60.dp)
                .width(42.dp)
                .height(31.dp)
        )

        Text(
            text = "VISA",
            color = Color.White,
            fontSize = 24.sp,
            fontStyle = FontStyle.Italic,
            fontWeight = FontWeight.Black,
            modifier = Modifier.align(Alignment.BottomEnd)
        )
    }
}

@Composable
private fun EmvGoldChip(modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(6.dp))
            .background(
                brush = Brush.linearGradient(
                    colors = listOf(Color(0xFFF3DE9A), Color(0xFFD1B160), Color(0xFFE9CF82))
                )
            )
            .border(
                width = 0.8.dp,
                color = Color(0xFF9C7E34).copy(alpha = 0.55f),
                shape = RoundedCornerShape(6.dp)
            )
    )
}
