package uz.tingeai.argon.ui.a2ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Нативный Jetpack Compose рендерер поверхностей A2UI v0.8 (`A2UiSurfaceStore`).
 * Рендерит плоскую карту компонентов (`surfaceUpdate`) с реактивным разрешением путей `dataModelUpdate`.
 */
@Composable
fun A2UiSurfaceView(
    store: A2UiSurfaceStore,
    surfaceId: String,
    onUserAction: (A2UiUserAction) -> Unit,
    modifier: Modifier = Modifier,
    revisionTrigger: Long = store.revision
) {
    var localMutationTick by remember(surfaceId) { mutableLongStateOf(0L) }
    @Suppress("UNUSED_VARIABLE")
    val syncKey = revisionTrigger + localMutationTick
    val surface = store.getSurface(surfaceId) ?: return
    val rootId = surface.root
    if (!surface.ready || rootId.isNullOrEmpty()) return

    Box(modifier = modifier.fillMaxWidth()) {
        A2UiNode(
            store = store,
            surface = surface,
            nodeId = rootId,
            ancestors = emptySet(),
            onMutated = { localMutationTick += 1L },
            onUserAction = onUserAction
        )
    }
}

@Composable
private fun A2UiNode(
    store: A2UiSurfaceStore,
    surface: A2UiSurfaceState,
    nodeId: String,
    ancestors: Set<String>,
    onMutated: () -> Unit,
    onUserAction: (A2UiUserAction) -> Unit,
    textColorOverride: Color? = null,
    headingColor: Color = Color(0xFF1E293B)
) {
    if (nodeId in ancestors) return
    val node = surface.components[nodeId] ?: return
    val nextAncestors = ancestors + nodeId

    when (val kind = node.kind) {
        is A2UiComponentKind.Card -> {
            val (bg, borderColor, cardHeadingColor) = when (kind.tone) {
                "success" -> Triple(Color(0xFFEBFBEE), Color(0xFFA7F3D0), Color(0xFF1B5E20))
                "info" -> Triple(Color(0xFFEEF2FF), Color(0xFFBFDBFE), Color(0xFF1E3A8A))
                "accent" -> Triple(Color(0xFFF3E8FF), Color(0xFFDDD6FE), Color(0xFF581C87))
                "warning" -> Triple(Color(0xFFFEF3C7), Color(0xFFFDE68A), Color(0xFF92400E))
                else -> Triple(Color.White, Color(0xFFE7E3EE), Color(0xFF1E293B))
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(bg)
                    .border(1.dp, borderColor, RoundedCornerShape(16.dp))
                    .padding(14.dp)
            ) {
                A2UiNode(
                    store = store,
                    surface = surface,
                    nodeId = kind.child,
                    ancestors = nextAncestors,
                    onMutated = onMutated,
                    onUserAction = onUserAction,
                    textColorOverride = textColorOverride,
                    headingColor = cardHeadingColor
                )
            }
        }

        is A2UiComponentKind.Column -> {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                kind.childrenExplicitList.forEach { childId ->
                    A2UiNode(
                        store = store,
                        surface = surface,
                        nodeId = childId,
                        ancestors = nextAncestors,
                        onMutated = onMutated,
                        onUserAction = onUserAction,
                        textColorOverride = textColorOverride,
                        headingColor = headingColor
                    )
                }
            }
        }

        is A2UiComponentKind.Row -> {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                kind.childrenExplicitList.forEach { childId ->
                    A2UiNode(
                        store = store,
                        surface = surface,
                        nodeId = childId,
                        ancestors = nextAncestors,
                        onMutated = onMutated,
                        onUserAction = onUserAction,
                        textColorOverride = textColorOverride,
                        headingColor = headingColor
                    )
                }
            }
        }

        is A2UiComponentKind.Text -> {
            val value = store.resolveBoundString(surface.surfaceId, kind.text)
            val (fontSize, fontWeight, defaultColor) = when (kind.usageHint) {
                "h1" -> Triple(22.sp, FontWeight.ExtraBold, Color(0xFF101010))
                "h2" -> Triple(18.sp, FontWeight.Bold, Color(0xFF101010))
                "h3" -> Triple(14.sp, FontWeight.Bold, headingColor)
                "caption" -> Triple(11.sp, FontWeight.Medium, Color(0xFF5B5566))
                else -> Triple(13.sp, FontWeight.Normal, Color(0xFF1E293B))
            }
            Text(
                text = value,
                fontSize = fontSize,
                fontWeight = fontWeight,
                color = textColorOverride ?: defaultColor
            )
        }

        is A2UiComponentKind.Divider -> {
            HorizontalDivider(color = Color(0xFF94A3B8).copy(alpha = 0.28f))
        }

        is A2UiComponentKind.Button -> {
            val triggerAction = {
                onUserAction(
                    store.buildUserAction(
                        surfaceId = surface.surfaceId,
                        componentId = node.id,
                        action = kind.action
                    )
                )
            }
            if (kind.primary) {
                Button(
                    onClick = triggerAction,
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF6536A5)),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                    modifier = Modifier.semantics { role = Role.Button }
                ) {
                    A2UiNode(
                        store = store,
                        surface = surface,
                        nodeId = kind.child,
                        ancestors = nextAncestors,
                        onMutated = onMutated,
                        onUserAction = onUserAction,
                        textColorOverride = Color.White,
                        headingColor = headingColor
                    )
                }
            } else {
                OutlinedButton(
                    onClick = triggerAction,
                    border = BorderStroke(1.dp, Color(0xFFD0C9DC)),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                    modifier = Modifier.semantics { role = Role.Button }
                ) {
                    A2UiNode(
                        store = store,
                        surface = surface,
                        nodeId = kind.child,
                        ancestors = nextAncestors,
                        onMutated = onMutated,
                        onUserAction = onUserAction,
                        textColorOverride = Color(0xFF222A2A),
                        headingColor = headingColor
                    )
                }
            }
        }

        is A2UiComponentKind.TextField -> {
            val labelStr = store.resolveBoundString(surface.surfaceId, kind.label)
            val currentVal = store.resolveBoundString(surface.surfaceId, kind.text)
            OutlinedTextField(
                value = currentVal,
                onValueChange = { updated ->
                    if (kind.text is A2UiBoundValue.Path) {
                        store.setPath(surface.surfaceId, kind.text.path, updated)
                        onMutated()
                    }
                },
                label = if (labelStr.isNotEmpty()) {
                    { Text(labelStr) }
                } else {
                    null
                },
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}
