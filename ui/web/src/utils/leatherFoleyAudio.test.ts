import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLeatherSeatEnvelope,
  computePocketGlideEnvelope,
  leatherFoley,
} from './leatherFoleyAudio.ts';

test('computePocketGlideEnvelope produces strictly positive gains and monotonic timing', () => {
  const env = computePocketGlideEnvelope(0.36, 1.0);
  assert.ok(env.durationSec >= 0.14 && env.durationSec <= 0.65);
  assert.ok(env.attackSec > 0 && env.attackSec < env.sustainSec);
  assert.ok(env.sustainSec < env.durationSec);
  assert.ok(env.durationSec < env.stopSec);
  assert.ok(env.bodyStartHz > env.bodyMidHz && env.bodyMidHz > env.bodyEndHz);
  assert.ok(env.bodyPeakGain > env.bodySustainGain && env.bodySustainGain > 0.0001);
  assert.ok(env.sheenStartHz > env.sheenEndHz && env.sheenPeakGain > 0.0001);
});

test('computePocketGlideEnvelope clamps extreme durations and intensities safely', () => {
  const tiny = computePocketGlideEnvelope(0.01, 0);
  assert.equal(tiny.durationSec, 0.14);
  assert.ok(tiny.attackSec < tiny.sustainSec && tiny.sustainSec < tiny.durationSec);
  assert.ok(tiny.bodyPeakGain >= 0.001);

  const huge = computePocketGlideEnvelope(5, 10);
  assert.equal(huge.durationSec, 0.65);
  assert.ok(huge.bodyPeakGain <= 0.1);
});

test('computeLeatherSeatEnvelope scales gains cleanly with strictly monotonic thump & tap times', () => {
  const soft = computeLeatherSeatEnvelope(0.5);
  const full = computeLeatherSeatEnvelope(1.0);

  assert.ok(full.thumpPeakGain > soft.thumpPeakGain);
  assert.ok(full.swishPeakGain > soft.swishPeakGain);
  assert.ok(full.tapPeakGain > soft.tapPeakGain);

  assert.ok(full.thumpDelaySec < full.thumpPeakSec && full.thumpPeakSec < full.thumpEndSec);
  assert.ok(full.tapDelaySec < full.tapEndSec);
  assert.ok(full.thumpStartHz > full.thumpEndHz && full.thumpEndHz > 20);
  assert.ok(full.tapStartHz > full.tapEndHz && full.tapEndHz > 100);
});

test('leatherFoley handles mute toggle and headless Node environment safely without throwing', () => {
  const initialMuted = leatherFoley.isMuted();
  leatherFoley.setMuted(true);
  assert.equal(leatherFoley.isMuted(), true);
  assert.equal(leatherFoley.unlock(), false);

  assert.doesNotThrow(() => {
    leatherFoley.playCardLaunch();
    leatherFoley.playPocketGlide(0.36);
    leatherFoley.playLeatherSeat(1.0);
    leatherFoley.playCardSlide(true);
  });

  leatherFoley.setMuted(initialMuted);
  assert.equal(leatherFoley.isMuted(), initialMuted);
});
