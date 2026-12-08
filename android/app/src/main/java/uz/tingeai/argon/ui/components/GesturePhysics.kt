package uz.tingeai.argon.ui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.awaitVerticalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Физика жестов уровня /gestures (aiforui.dev/skills/gestures · emilkowalski/skills):
 * - 1:1 трекинг указателя
 * - резиновое сопротивление (rubberBand) за границами диапазона
 * - учёт скорости свайпа (momentum dismissal) вместо жёсткого порога дистанции
 * - защита от мультитача
 */
object GesturePhysics {
    const val VELOCITY_FLICK_PX_PER_MS: Float = 0.11f
    const val VELOCITY_FLICK_DP_PER_SEC: Float = 280f

    fun rubberBand(distance: Float, dimension: Float, factor: Float = 0.55f): Float {
        if (!distance.isFinite() || !dimension.isFinite() || dimension <= 0f) return 0f
        val f = factor.coerceIn(0.05f, 1.0f)
        val absDist = abs(distance)
        val damped = (absDist * dimension * f) / (dimension + absDist * f)
        return if (distance < 0f) -damped else damped
    }

    fun computeDragProgress(distance: Float, threshold: Float): Float {
        if (!distance.isFinite() || !threshold.isFinite() || threshold <= 0f) return 0f
        return (abs(distance) / threshold).coerceIn(0f, 1f)
    }

    fun shouldCommitSwipe(
        distance: Float,
        distanceThreshold: Float,
        velocityPxPerSec: Float,
        velocityThresholdPxPerSec: Float
    ): Boolean {
        val distCommit = distance.isFinite() && distanceThreshold.isFinite() &&
            distanceThreshold > 0f && abs(distance) >= distanceThreshold
        val velCommit = velocityPxPerSec.isFinite() && velocityThresholdPxPerSec.isFinite() &&
            velocityThresholdPxPerSec >= 0f && abs(velocityPxPerSec) > velocityThresholdPxPerSec
        return distCommit || velCommit
    }

    fun lerpFloat(start: Float, end: Float, fraction: Float): Float {
        val t = if (fraction.isFinite()) fraction.coerceIn(0f, 1f) else 0f
        return start + (end - start) * t
    }
}

enum class SwipeDismissMode {
    HORIZONTAL_BOTH,
    VERTICAL_UP
}

@Composable
fun SwipeToDismissContainer(
    dismissKey: Any,
    mode: SwipeDismissMode,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit
) {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val currentOnDismiss by rememberUpdatedState(onDismiss)
    val velocityThresholdPxPerSec = remember(density) {
        with(density) { GesturePhysics.VELOCITY_FLICK_DP_PER_SEC.dp.toPx() }
    }

    val offset = remember(dismissKey) { Animatable(0f) }
    var animJob by remember(dismissKey) { mutableStateOf<Job?>(null) }
    var dismissed by remember(dismissKey) { mutableStateOf(false) }
    var widthPx by remember { mutableIntStateOf(600) }
    var heightPx by remember { mutableIntStateOf(160) }

    if (dismissed) return

    val dimensionPx = when (mode) {
        SwipeDismissMode.HORIZONTAL_BOTH -> max(widthPx, 200).toFloat()
        SwipeDismissMode.VERTICAL_UP -> max(heightPx, 80).toFloat()
    }
    val distanceThreshold = when (mode) {
        SwipeDismissMode.HORIZONTAL_BOTH -> dimensionPx * 0.34f
        SwipeDismissMode.VERTICAL_UP -> dimensionPx * 0.38f
    }
    val effectiveForProgress = when (mode) {
        SwipeDismissMode.HORIZONTAL_BOTH -> offset.value
        SwipeDismissMode.VERTICAL_UP -> min(0f, offset.value)
    }
    val progress = GesturePhysics.computeDragProgress(effectiveForProgress, dimensionPx * 0.85f)

    Box(
        modifier = modifier
            .fillMaxWidth()
            .onSizeChanged { size ->
                if (size.width > 0) widthPx = size.width
                if (size.height > 0) heightPx = size.height
            }
            .pointerInput(dismissKey, mode, dimensionPx) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    val tracker = VelocityTracker()
                    tracker.addPosition(down.uptimeMillis, down.position)
                    var totalDelta = 0f

                    val pastSlop = when (mode) {
                        SwipeDismissMode.HORIZONTAL_BOTH ->
                            awaitHorizontalTouchSlopOrCancellation(down.id) { change, over ->
                                change.consume()
                                totalDelta += over
                                tracker.addPosition(change.uptimeMillis, change.position)
                            }
                        SwipeDismissMode.VERTICAL_UP ->
                            awaitVerticalTouchSlopOrCancellation(down.id) { change, over ->
                                change.consume()
                                totalDelta += over
                                tracker.addPosition(change.uptimeMillis, change.position)
                            }
                    }

                    if (pastSlop != null) {
                        animJob?.cancel()
                        val completed = drag(pastSlop.id) { change ->
                            val delta = when (mode) {
                                SwipeDismissMode.HORIZONTAL_BOTH -> change.positionChange().x
                                SwipeDismissMode.VERTICAL_UP -> change.positionChange().y
                            }
                            if (delta != 0f) {
                                change.consume()
                                totalDelta += delta
                                tracker.addPosition(change.uptimeMillis, change.position)
                                val rendered = when (mode) {
                                    SwipeDismissMode.HORIZONTAL_BOTH -> totalDelta
                                    SwipeDismissMode.VERTICAL_UP ->
                                        if (totalDelta <= 0f) totalDelta
                                        else GesturePhysics.rubberBand(totalDelta, dimensionPx, 0.28f)
                                }
                                animJob?.cancel()
                                animJob = scope.launch { offset.snapTo(rendered) }
                            }
                        }

                        val vel = tracker.calculateVelocity()
                        val axisVel = when (mode) {
                            SwipeDismissMode.HORIZONTAL_BOTH -> vel.x
                            SwipeDismissMode.VERTICAL_UP -> vel.y
                        }
                        val shouldCommit = completed && when (mode) {
                            SwipeDismissMode.HORIZONTAL_BOTH ->
                                GesturePhysics.shouldCommitSwipe(
                                    totalDelta,
                                    distanceThreshold,
                                    axisVel,
                                    velocityThresholdPxPerSec
                                )
                            SwipeDismissMode.VERTICAL_UP ->
                                totalDelta < -8f && GesturePhysics.shouldCommitSwipe(
                                    totalDelta,
                                    distanceThreshold,
                                    min(0f, axisVel),
                                    velocityThresholdPxPerSec
                                )
                        }

                        animJob?.cancel()
                        animJob = scope.launch {
                            if (shouldCommit) {
                                val exitTarget = when (mode) {
                                    SwipeDismissMode.HORIZONTAL_BOTH -> {
                                        val dir = if (abs(axisVel) > velocityThresholdPxPerSec) {
                                            if (axisVel >= 0f) 1f else -1f
                                        } else {
                                            if (totalDelta >= 0f) 1f else -1f
                                        }
                                        dir * dimensionPx * 1.15f
                                    }
                                    SwipeDismissMode.VERTICAL_UP -> -dimensionPx * 1.25f
                                }
                                offset.animateTo(
                                    targetValue = exitTarget,
                                    initialVelocity = axisVel,
                                    animationSpec = spring(stiffness = Spring.StiffnessMedium)
                                )
                                dismissed = true
                                currentOnDismiss()
                            } else {
                                offset.animateTo(
                                    targetValue = 0f,
                                    initialVelocity = axisVel,
                                    animationSpec = spring(
                                        dampingRatio = Spring.DampingRatioMediumBouncy,
                                        stiffness = Spring.StiffnessMedium
                                    )
                                )
                            }
                        }
                    }
                }
            }
            .graphicsLayer {
                when (mode) {
                    SwipeDismissMode.HORIZONTAL_BOTH -> translationX = offset.value
                    SwipeDismissMode.VERTICAL_UP -> translationY = offset.value
                }
                alpha = GesturePhysics.lerpFloat(1f, 0.15f, progress)
                val s = GesturePhysics.lerpFloat(1f, 0.96f, progress)
                scaleX = s
                scaleY = s
            }
    ) {
        content()
    }
}
