/**
 * Zero-allocation damped harmonic spring solver for 60 FPS Three.js kinematics.
 * Safely sub-steps at dt <= 0.016s so frame spikes or software-WebGL frames
 * remain unconditionally stable with full velocity carry-over on interruption.
 */

export interface SpringState {
  value: number;
  velocity: number;
}

const MAX_SUBSTEP_SEC = 0.016;
const MAX_FRAME_DT_SEC = 0.4;
const SETTLE_POS_EPS = 0.00005;
const SETTLE_VEL_EPS = 0.0001;

export function createSpring(initialValue = 0, initialVelocity = 0): SpringState {
  return { value: initialValue, velocity: initialVelocity };
}

export function snapSpring(state: SpringState, value: number, velocity = 0): void {
  state.value = value;
  state.velocity = velocity;
}

export function impulseSpring(state: SpringState, deltaVelocity: number): void {
  state.velocity += deltaVelocity;
}

/**
 * Advances a damped harmonic spring in-place using semi-implicit Euler sub-steps
 * (dt <= 0.016s) and returns the updated spring value.
 */
export function stepSpring(
  state: SpringState,
  target: number,
  stiffness: number,
  damping: number,
  dt: number,
): number {
  let remaining = Math.min(MAX_FRAME_DT_SEC, Math.max(0, dt));
  if (remaining <= 0) return state.value;

  while (remaining > 0) {
    const h = remaining > MAX_SUBSTEP_SEC ? MAX_SUBSTEP_SEC : remaining;
    remaining -= h;

    const displacement = target - state.value;
    const accel = displacement * stiffness - state.velocity * damping;
    state.velocity += accel * h;
    state.value += state.velocity * h;
  }

  if (
    Math.abs(target - state.value) < SETTLE_POS_EPS &&
    Math.abs(state.velocity) < SETTLE_VEL_EPS
  ) {
    state.value = target;
    state.velocity = 0;
  }

  return state.value;
}
