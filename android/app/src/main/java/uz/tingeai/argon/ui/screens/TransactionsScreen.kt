package uz.tingeai.argon.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import uniffi.argon_core.ArgonCore
import uniffi.argon_core.Card
import uniffi.argon_core.CategorySpendSummary
import uniffi.argon_core.TransactionRecord
import uz.tingeai.argon.R
import uz.tingeai.argon.ui.components.FigmaTxHistoryCard
import uz.tingeai.argon.ui.components.formatTashkentDateLabel
import uz.tingeai.argon.ui.components.formatTashkentDateTimeShort
import uz.tingeai.argon.util.Money

@Composable
internal fun TransactionsScreen(
    core: ArgonCore,
    cards: List<Card>,
    activeCardIndex: Int,
    transactions: List<TransactionRecord>,
    monthlySpend: List<CategorySpendSummary>,
    accentColor: Color,
    onBack: () -> Unit
) {
    var filterIdx by remember(cards.size) { mutableIntStateOf(-1) }
    val filterCard = if (filterIdx in cards.indices) cards[filterIdx] else null
    val fallbackCard = cards.getOrNull(activeCardIndex.coerceIn(0, (cards.size - 1).coerceAtLeast(0)))
    val allCardsLabel = stringResource(R.string.transactions_all_cards)
    val allPrefix = stringResource(R.string.wallet_all)
    val pillLabel = when {
        filterCard != null -> "•••• ${filterCard.cardLast4}"
        fallbackCard != null -> "$allPrefix •••• ${fallbackCard.cardLast4}"
        else -> allCardsLabel
    }

    var searchExpanded by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf("") }
    var searchedResults by remember { mutableStateOf<List<TransactionRecord>?>(null) }

    LaunchedEffect(searchExpanded, searchQuery, filterCard?.id, transactions) {
        if (searchExpanded && searchQuery.isNotBlank()) {
            try {
                val results = withContext(Dispatchers.IO) {
                    core.searchTransactions(searchQuery.trim(), filterCard?.id, 100u)
                }
                searchedResults = results
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                searchedResults = null
            }
        } else if (filterCard != null) {
            try {
                val cardTxs = withContext(Dispatchers.IO) {
                    core.listCardTransactions(filterCard.id, 100u)
                }
                searchedResults = cardTxs
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                searchedResults = transactions.filter { it.cardLast4 == filterCard.cardLast4 }
            }
        } else {
            searchedResults = null
        }
    }

    val visibleTransactions = searchedResults ?: if (filterCard != null) {
        transactions.filter { it.cardLast4 == filterCard.cardLast4 }
    } else {
        transactions
    }

    val nowSec = remember(transactions) { System.currentTimeMillis() / 1000L }
    val groupedByDate = remember(visibleTransactions, nowSec) {
        visibleTransactions.groupBy { formatTashkentDateLabel(it.occurredAt, nowSec) }
    }
    val totalSpendTiyin = remember(monthlySpend) { monthlySpend.sumOf { it.totalAmountTiyin } }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                brush = Brush.horizontalGradient(
                    colors = listOf(Color(0xFFF1ECF8), Color(0xFFD9C6ED), Color(0xFFC3A1E5))
                )
            )
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
        ) {
            val backCd = stringResource(R.string.cd_back)
            val searchToggleCd = stringResource(
                if (searchExpanded) R.string.cd_close_search else R.string.cd_toggle_search
            )
            val filterCardCd = stringResource(R.string.cd_filter_card)

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(60.dp)
                    .padding(top = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "‹",
                    fontSize = 28.sp,
                    color = Color(0xFF101010),
                    fontWeight = FontWeight.Light,
                    modifier = Modifier
                        .semantics {
                            contentDescription = backCd
                            role = Role.Button
                        }
                        .clickable { onBack() }
                )
                Text(
                    text = stringResource(R.string.transactions_title),
                    fontSize = 15.sp,
                    color = Color(0xFF101010),
                    fontWeight = FontWeight.Medium
                )
                Text(
                    text = if (searchExpanded) "✕" else "🔍",
                    fontSize = 20.sp,
                    color = Color(0xFF101010),
                    modifier = Modifier
                        .semantics {
                            contentDescription = searchToggleCd
                            role = Role.Button
                        }
                        .clickable {
                            searchExpanded = !searchExpanded
                            if (!searchExpanded) searchQuery = ""
                        }
                )
            }

            if (searchExpanded) {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it },
                    placeholder = { Text(stringResource(R.string.transactions_search_placeholder)) },
                    singleLine = true,
                    trailingIcon = {
                        if (searchQuery.isNotEmpty()) {
                            TextButton(onClick = { searchQuery = "" }) {
                                Text(stringResource(R.string.transactions_search_reset))
                            }
                        }
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(Color.White.copy(alpha = 0.7f), RoundedCornerShape(14.dp))
                )
                Spacer(modifier = Modifier.height(8.dp))
            }

            // Card selector pill
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp),
                contentAlignment = Alignment.Center
            ) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(100.dp))
                        .background(Color(0xFF151515))
                        .semantics {
                            contentDescription = "$filterCardCd: $pillLabel"
                            role = Role.Button
                        }
                        .clickable {
                            if (cards.isNotEmpty()) {
                                filterIdx = if (filterIdx >= cards.lastIndex) -1 else filterIdx + 1
                            }
                        }
                        .padding(horizontal = 15.dp, vertical = 8.dp)
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text("💳", fontSize = 12.sp)
                        Text(
                            text = pillLabel,
                            color = Color.White,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium
                        )
                        Text("⌵", color = Color.White, fontSize = 11.sp)
                    }
                }
            }

            val monthlyHeader = stringResource(R.string.transactions_monthly_header)
            val inflowLabel = stringResource(R.string.transactions_inflow)
            val emptyQueryLabel = stringResource(R.string.transactions_empty_query, searchQuery)
            val emptyFilterLabel = stringResource(R.string.transactions_empty_filter)

            LazyColumn(
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.weight(1f)
            ) {
                if (monthlySpend.isNotEmpty() && searchQuery.isBlank()) {
                    item(key = "monthly_spend_analytics_card") {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(18.dp))
                                .background(Color.White.copy(alpha = 0.92f))
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = monthlyHeader,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = Color(0xFF222A2A)
                                )
                                Text(
                                    text = Money.formatTiyinToUzs(totalSpendTiyin),
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = accentColor
                                )
                            }
                            monthlySpend.take(4).forEach { cat ->
                                val ratio = if (totalSpendTiyin > 0L) {
                                    (cat.totalAmountTiyin.toFloat() / totalSpendTiyin.toFloat()).coerceIn(0f, 1f)
                                } else {
                                    0f
                                }
                                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween
                                    ) {
                                        Text(
                                            text = "${cat.category} (${cat.txCount})",
                                            fontSize = 12.sp,
                                            color = Color(0xFF3F3D45)
                                        )
                                        Text(
                                            text = Money.formatTiyinToUzs(cat.totalAmountTiyin),
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Medium,
                                            color = Color(0xFF222A2A)
                                        )
                                    }
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .height(5.dp)
                                            .clip(RoundedCornerShape(3.dp))
                                            .background(Color(0xFFEDE8F5))
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth(ratio.coerceAtLeast(0.05f))
                                                .height(5.dp)
                                                .clip(RoundedCornerShape(3.dp))
                                                .background(accentColor)
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                if (groupedByDate.isNotEmpty()) {
                    groupedByDate.forEach { (dateLabel, txsForDate) ->
                        item(key = "date_hdr_$dateLabel") {
                            Text(
                                text = dateLabel,
                                color = Color(0xFF5D5964),
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                                textAlign = TextAlign.Center,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(top = 6.dp, bottom = 2.dp)
                            )
                        }
                        items(
                            items = txsForDate,
                            key = { it.id }
                        ) { tx ->
                            val isInflow = tx.direction.equals("INCOMING", ignoreCase = true) ||
                                tx.direction.equals("INFLOW", ignoreCase = true)
                            val amountStr = Money.formatSignedTiyin(tx.amountTiyin, isInflow)
                            val subtitle = "${if (isInflow) inflowLabel else tx.category} • •• ${tx.cardLast4} • ${formatTashkentDateTimeShort(tx.occurredAt)}"
                            FigmaTxHistoryCard(
                                avatarEmoji = if (isInflow) "💳" else "🛍️",
                                title = tx.merchantOrRecipient,
                                status = subtitle,
                                amount = amountStr,
                                isInflow = isInflow,
                                spriteX = if (isInflow) 0.04f else 0.36f,
                                spriteY = 0.04f
                            )
                        }
                    }
                } else {
                    item(key = "transactions_empty") {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 24.dp)
                                .clip(RoundedCornerShape(18.dp))
                                .background(Color.White.copy(alpha = 0.9f))
                                .padding(20.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                text = if (searchQuery.isNotBlank()) emptyQueryLabel else emptyFilterLabel,
                                color = Color(0xFF5D5964),
                                fontSize = 14.sp,
                                textAlign = TextAlign.Center
                            )
                        }
                    }
                }

                item(key = "bottom_spacer") {
                    Spacer(modifier = Modifier.height(16.dp))
                }
            }
        }
    }
}
