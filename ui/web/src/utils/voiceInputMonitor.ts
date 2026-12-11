/**
 * Real-time Web Audio API RMS + multi-band voice analyzer with dynamic
 * QUIET vs. LOUD reactivity and live desktop test-override support ('auto' | 'quiet' | 'loud').
 * Reuses a single pre-allocated frame buffer so animation runs at locked 60 FPS
 * with ZERO GC allocations and ZERO React re-renders.
 */

export const VOICE_HALO_BIN_COUNT = 48;

export type VoiceTestLevelMode = 'auto' | 'quiet' | 'loud';

export interface VoiceAudioFrame {
  amplitude: number; // 0..1 smoothed vocal volume level (QUIET <0.30, MID 0.30..0.55, LOUD >=0.55)
  low: number; // 0..1 warm fundamental / chest resonance
  mid: number; // 0..1 primary vocal formants
  high: number; // 0..1 air / sibilants
  bins: Float32Array; // 48 normalized 0..1 bins (kept for interface compatibility)
  isPeak: boolean; // true on loud syllable onset peaks (spawns diffused blurred shock-pulse)
}

export interface VoiceMonitorSession {
  mode: 'mic' | 'simulated';
  stop: () => void;
}

function sampleSimulatedSpeechFrame(
  elapsedSec: number,
  levelMode: VoiceTestLevelMode,
  out: VoiceAudioFrame,
): void {
  if (levelMode === 'quiet') {
    // Calm, hushed vocal murmur cleanly inside QUIET band (0.11..0.24)
    const breath = 0.5 + 0.5 * Math.sin(elapsedSec * 3.1 + 0.3);
    const softSyl = Math.pow(Math.max(0, Math.sin(elapsedSec * 6.4 + 0.8)), 1.6);
    const amp = 0.11 + breath * 0.065 + softSyl * 0.065;
    out.amplitude = amp;
    out.low = Math.min(1, amp * 1.05);
    out.mid = Math.min(1, amp * 0.92);
    out.high = Math.min(1, amp * 0.65);
    out.bins.fill(amp);
    return;
  }

  if (levelMode === 'loud') {
    // Energetic loud vocal bursts cleanly inside LOUD band (0.64..0.96)
    const sylA = Math.pow(Math.max(0, Math.sin(elapsedSec * 7.6 + 0.1)), 1.25);
    const sylB = Math.pow(Math.max(0, Math.sin(elapsedSec * 12.2 + 1.5)), 1.5);
    const accent = 0.5 + 0.5 * Math.sin(elapsedSec * 3.8);
    const amp = Math.min(0.98, 0.62 + sylA * 0.24 + sylB * 0.14 + accent * 0.05);
    out.amplitude = amp;
    out.low = Math.min(1, 0.58 + sylA * 0.36);
    out.mid = Math.min(1, 0.56 + sylB * 0.38);
    out.high = Math.min(1, 0.42 + sylA * 0.28 + sylB * 0.22);
    out.bins.fill(amp);
    return;
  }

  // 'auto' simulated dynamic Russian speech cadence: naturally breathes from quiet -> mid -> loud peaks
  const macroWave = 0.5 + 0.5 * Math.sin(elapsedSec * 2.2 - 0.55); // smoothly arcs quiet -> loud -> quiet
  const syl1 = Math.pow(Math.max(0, Math.sin(elapsedSec * 7.4 + 0.2)), 1.35);
  const syl2 = Math.pow(Math.max(0, Math.sin(elapsedSec * 11.8 + 1.6)), 1.65);
  const breathFloor = 0.12 + 0.06 * Math.sin(elapsedSec * 3.9);

  const rawAmp = breathFloor + macroWave * 0.36 + syl1 * (0.22 + macroWave * 0.24) + syl2 * 0.12;
  const amp = Math.min(0.95, Math.max(0.09, rawAmp));
  const low = Math.min(1, Math.max(0.08, amp * 0.96 + syl1 * 0.1));
  const mid = Math.min(1, Math.max(0.07, amp * 0.92 + syl2 * 0.12));
  const high = Math.min(1, Math.max(0.05, amp * 0.72 + syl2 * 0.16));

  out.amplitude = amp;
  out.low = low;
  out.mid = mid;
  out.high = high;
  out.bins.fill(amp);
}

export async function startVoiceMonitor(
  onFrame: (frame: VoiceAudioFrame) => void,
  getLevelMode?: () => VoiceTestLevelMode,
): Promise<VoiceMonitorSession> {
  let stopped = false;
  let rafId = 0;
  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let freqData: Uint8Array<ArrayBuffer> | null = null;
  let timeDomainData: Uint8Array<ArrayBuffer> | null = null;
  let mode: 'mic' | 'simulated' = 'simulated';

  const frame: VoiceAudioFrame = {
    amplitude: 0,
    low: 0,
    mid: 0,
    high: 0,
    bins: new Float32Array(VOICE_HALO_BIN_COUNT),
    isPeak: false,
  };

  const startMs = performance.now();
  let lastRealSpeechMs = startMs;
  let hasDetectedRealMicEnergy = false;
  let smoothedLevel = 0;
  let prevAmplitude = 0;
  let lastPeakMs = startMs - 500;

  if (
    typeof navigator !== 'undefined' &&
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === 'function'
  ) {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false, // preserve genuine QUIET vs LOUD vocal dynamics!
        },
      });
      if (stopped) {
        stream.getTracks().forEach((t) => t.stop());
        return { mode: 'simulated', stop: () => {} };
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        audioCtx = new AudioCtx();
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume().catch(() => {});
        }
        const source = audioCtx.createMediaStreamSource(stream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);
        freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        timeDomainData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
        mode = 'mic';
      }
    } catch {
      mode = 'simulated';
    }
  }

  const tick = () => {
    if (stopped) return;
    const now = performance.now();
    const elapsedSec = (now - startMs) / 1000;
    const levelMode: VoiceTestLevelMode = getLevelMode ? getLevelMode() : 'auto';

    let useRealMic = false;
    if (levelMode === 'auto' && mode === 'mic' && analyser && freqData && timeDomainData) {
      analyser.getByteTimeDomainData(timeDomainData);
      let sumSq = 0;
      for (let i = 0; i < timeDomainData.length; i++) {
        const centered = (timeDomainData[i] - 128) / 128;
        sumSq += centered * centered;
      }
      const rms = Math.sqrt(sumSq / timeDomainData.length);
      if (rms >= 0.012) {
        hasDetectedRealMicEnergy = true;
        lastRealSpeechMs = now;
      }

      if (hasDetectedRealMicEnergy && now - lastRealSpeechMs < 900) {
        useRealMic = true;
        analyser.getByteFrequencyData(freqData);

        let lowSum = 0;
        for (let i = 1; i <= 8; i++) lowSum += freqData[i];
        let midSum = 0;
        for (let i = 9; i <= 28; i++) midSum += freqData[i];
        let highSum = 0;
        for (let i = 29; i <= 64; i++) highSum += freqData[i];

        const low = Math.min(1, (lowSum / (8 * 255)) * 1.45);
        const mid = Math.min(1, (midSum / (20 * 255)) * 1.65);
        const high = Math.min(1, (highSum / (36 * 255)) * 2.0);
        // Calibrated RMS mapping: whisper/quiet -> 0.10..0.28, normal -> 0.30..0.54, loud -> 0.56..1.0
        const rmsLevel = Math.min(1, Math.max(0.06, (rms - 0.008) * 5.6));
        const rawAmp = Math.min(1, Math.max(rmsLevel, low * 0.46 + mid * 0.38 + high * 0.16));

        const alpha = rawAmp > smoothedLevel ? 0.34 : 0.18;
        smoothedLevel += (rawAmp - smoothedLevel) * alpha;

        frame.amplitude = smoothedLevel;
        frame.low = low;
        frame.mid = mid;
        frame.high = high;
        frame.bins.fill(smoothedLevel);
      } else if (!hasDetectedRealMicEnergy && elapsedSec <= 0.28) {
        sampleSimulatedSpeechFrame(elapsedSec, 'quiet', frame);
      } else {
        sampleSimulatedSpeechFrame(elapsedSec, 'auto', frame);
      }
    } else {
      sampleSimulatedSpeechFrame(elapsedSec, levelMode, frame);
      const alpha = frame.amplitude > smoothedLevel ? 0.32 : 0.2;
      smoothedLevel += (frame.amplitude - smoothedLevel) * alpha;
      frame.amplitude = smoothedLevel;
    }

    // Spawn soft blurred shock-pulses specifically on LOUD syllable peaks (>= 0.55)
    const delta = frame.amplitude - prevAmplitude;
    const minCooldown = useRealMic ? 240 : 280;
    const isPeak =
      levelMode !== 'quiet' &&
      frame.amplitude >= 0.55 &&
      delta > 0.014 &&
      now - lastPeakMs >= minCooldown;
    if (isPeak) {
      lastPeakMs = now;
    }
    prevAmplitude = frame.amplitude;
    frame.isPeak = isPeak;

    onFrame(frame);
    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(rafId);
    frame.amplitude = 0;
    frame.low = 0;
    frame.mid = 0;
    frame.high = 0;
    frame.isPeak = false;
    frame.bins.fill(0);
    onFrame(frame);
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    if (audioCtx) {
      void audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    analyser = null;
    freqData = null;
    timeDomainData = null;
  };

  return { mode, stop };
}
