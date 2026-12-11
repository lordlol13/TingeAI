/**
 * Zero-dependency Web Audio API procedural leather & card foley synthesizer.
 * Generates subtle tactile leather pocket glide friction, soft muffled pocket-seat
 * thumps, and gentle card-slide accents without any external audio files.
 */

export type FoleyEventKind =
  | 'card-launch'
  | 'pocket-glide'
  | 'leather-seat'
  | 'card-slide-up'
  | 'card-slide-down'
  | 'foil-scratch'
  | 'brass-chime'
  | 'iris-open'
  | 'vault-drop-echo'
  | 'iris-snap-shut';

export interface PocketGlideEnvelope {
  durationSec: number;
  attackSec: number;
  sustainSec: number;
  stopSec: number;
  bodyStartHz: number;
  bodyMidHz: number;
  bodyEndHz: number;
  bodyPeakGain: number;
  bodySustainGain: number;
  sheenStartHz: number;
  sheenEndHz: number;
  sheenPeakGain: number;
}

export interface LeatherSeatEnvelope {
  swishDurationSec: number;
  swishStartHz: number;
  swishEndHz: number;
  swishPeakGain: number;
  thumpDelaySec: number;
  thumpPeakSec: number;
  thumpEndSec: number;
  thumpStartHz: number;
  thumpEndHz: number;
  thumpPeakGain: number;
  tapDelaySec: number;
  tapEndSec: number;
  tapStartHz: number;
  tapEndHz: number;
  tapPeakGain: number;
}

const MIN_EXP_GAIN = 0.0001;

/**
 * Computes safe, strictly-positive, monotonic Web Audio parameters for the
 * leather-on-PVC friction glide as a card slides snugly into a wallet pocket.
 */
export function computePocketGlideEnvelope(
  durationSec = 0.26,
  intensity = 1.0,
): PocketGlideEnvelope {
  const dur = Math.min(0.65, Math.max(0.14, Number.isFinite(durationSec) ? durationSec : 0.26));
  const scale = Math.min(1.35, Math.max(0.25, Number.isFinite(intensity) ? intensity : 1.0));
  const attackSec = Math.max(0.022, dur * 0.16);
  const sustainSec = Math.max(attackSec + 0.03, dur * 0.72);

  return {
    durationSec: dur,
    attackSec,
    sustainSec,
    stopSec: dur + 0.04,
    bodyStartHz: 1120,
    bodyMidHz: 640,
    bodyEndHz: 320,
    bodyPeakGain: Math.max(MIN_EXP_GAIN * 10, 0.058 * scale),
    bodySustainGain: Math.max(MIN_EXP_GAIN * 10, 0.032 * scale),
    sheenStartHz: 1720,
    sheenEndHz: 720,
    sheenPeakGain: Math.max(MIN_EXP_GAIN * 10, 0.018 * scale),
  };
}

/**
 * Computes safe, strictly-positive, monotonic Web Audio parameters for the
 * tactile muffled leather pocket-bottom seat impact + subtle PVC settle tap.
 * Supports subtle pitchMultiplier (+4% per added card) for progressive tactile feedback.
 */
export function computeLeatherSeatEnvelope(
  intensity = 1.0,
  pitchMultiplier = 1.0,
): LeatherSeatEnvelope {
  const scale = Math.min(1.35, Math.max(0.25, Number.isFinite(intensity) ? intensity : 1.0));
  const pitch = Math.min(
    1.55,
    Math.max(0.75, Number.isFinite(pitchMultiplier) ? pitchMultiplier : 1.0),
  );

  return {
    swishDurationSec: 0.125,
    swishStartHz: 680 * Math.sqrt(pitch),
    swishEndHz: 280 * Math.sqrt(pitch),
    swishPeakGain: Math.max(MIN_EXP_GAIN * 10, 0.046 * scale),
    thumpDelaySec: 0.012,
    thumpPeakSec: 0.028,
    thumpEndSec: 0.165,
    thumpStartHz: 118 * pitch,
    thumpEndHz: 44 * pitch,
    thumpPeakGain: Math.max(MIN_EXP_GAIN * 10, 0.14 * scale),
    tapDelaySec: 0.016,
    tapEndSec: 0.048,
    tapStartHz: 680 * pitch,
    tapEndHz: 295 * pitch,
    tapPeakGain: Math.max(MIN_EXP_GAIN * 10, 0.02 * scale),
  };
}

class LeatherFoleyEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private whiteNoiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private unlocked = false;
  private lastEvent: FoleyEventKind | null = null;
  private eventCount = 0;

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(next: boolean): void {
    this.muted = next;
  }

  public isUnlocked(): boolean {
    return this.unlocked && this.ctx !== null && this.ctx.state === 'running';
  }

  public getLastEvent(): FoleyEventKind | null {
    return this.lastEvent;
  }

  public getEventCount(): number {
    return this.eventCount;
  }

  /**
   * Synchronously initializes and resumes AudioContext inside a user-gesture call stack
   * so delayed animation-frame foley cues (e.g. wallet pocket glide & seat) play reliably.
   */
  public unlock(): boolean {
    if (typeof window === 'undefined') return false;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return false;

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
      } catch {
        return false;
      }
    }

    this.ensureNoiseBuffer(this.ctx);
    this.ensureWhiteNoiseBuffer(this.ctx);

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    this.unlocked = true;
    return true;
  }

  /**
   * Attaches lightweight passive first-gesture listeners to unlock Web Audio cleanly.
   * Returns a cleanup function suitable for React useEffect teardown.
   */
  public bindAutoUnlock(): () => void {
    if (typeof window === 'undefined') return () => {};
    const handleGesture = () => {
      this.unlock();
      if (this.ctx && this.ctx.state === 'running') {
        cleanup();
      }
    };
    const cleanup = () => {
      window.removeEventListener('pointerdown', handleGesture);
      window.removeEventListener('keydown', handleGesture);
    };
    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture, { passive: true });
    return cleanup;
  }

  private ensureNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
    if (this.noiseBuffer) return this.noiseBuffer;
    try {
      const len = Math.floor(ctx.sampleRate * 0.75);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      // Warm pink-tinted noise for authentic matte calfskin leather friction
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.075) * 1.38));
      }
      this.noiseBuffer = buf;
      return buf;
    } catch {
      return null;
    }
  }

  private ensureWhiteNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
    if (this.whiteNoiseBuffer) return this.whiteNoiseBuffer;
    try {
      const len = Math.floor(ctx.sampleRate * 0.4);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      // Crisp bright white-noise grain with micro-grit modulation for brushed silver scratch-off foil
      for (let i = 0; i < len; i++) {
        const raw = Math.random() * 2 - 1;
        const grit = 0.72 + 0.28 * Math.sin(i * 0.14);
        data[i] = raw * grit;
      }
      this.whiteNoiseBuffer = buf;
      return buf;
    } catch {
      return null;
    }
  }

  private ensureContext(requirePriorUnlock = false): AudioContext | null {
    if (this.muted) return null;
    if (typeof window === 'undefined') return null;
    if (requirePriorUnlock && !this.unlocked) return null;

    if (!this.ctx) {
      if (!this.unlock()) return null;
    }
    if (!this.ctx) return null;

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    if (!this.ensureNoiseBuffer(this.ctx)) return null;
    return this.ctx;
  }

  private recordEvent(kind: FoleyEventKind): void {
    this.lastEvent = kind;
    this.eventCount += 1;
  }

  /**
   * Subtle airy card launch whoosh as the card lifts off toward the wallet.
   */
  public playCardLaunch(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;

    try {
      const now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(520, now);
      filter.frequency.exponentialRampToValueAtTime(1450, now + 0.14);
      filter.frequency.exponentialRampToValueAtTime(760, now + 0.28);
      filter.Q.value = 1.6;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      gain.gain.linearRampToValueAtTime(0.06, now + 0.06);
      gain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.28);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      src.start(now);
      src.stop(now + 0.3);
      this.recordEvent('card-launch');
    } catch {
      // Ignore audio scheduling errors in restricted browser environments
    }
  }

  /**
   * Continuous tactile leather-on-PVC glide friction triggered the instant
   * a card enters the wallet pocket lip and slides snugly downward.
   */
  public playPocketGlide(durationSec = 0.26, intensity = 1.0): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;

    try {
      const env = computePocketGlideEnvelope(durationSec, intensity);
      const now = ctx.currentTime;

      // 1. Soft low-pass filtered pink-noise leather slide swish
      const bodySrc = ctx.createBufferSource();
      bodySrc.buffer = this.noiseBuffer;

      const bodyFilter = ctx.createBiquadFilter();
      bodyFilter.type = 'lowpass';
      bodyFilter.frequency.setValueAtTime(env.bodyStartHz, now);
      bodyFilter.frequency.exponentialRampToValueAtTime(env.bodyMidHz, now + env.sustainSec);
      bodyFilter.frequency.exponentialRampToValueAtTime(env.bodyEndHz, now + env.durationSec);
      bodyFilter.Q.value = 0.9;

      const bodyGain = ctx.createGain();
      bodyGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      bodyGain.gain.linearRampToValueAtTime(env.bodyPeakGain, now + env.attackSec);
      bodyGain.gain.linearRampToValueAtTime(env.bodySustainGain, now + env.sustainSec);
      bodyGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + env.durationSec);

      bodySrc.connect(bodyFilter);
      bodyFilter.connect(bodyGain);
      bodyGain.connect(ctx.destination);

      bodySrc.start(now);
      bodySrc.stop(now + env.stopSec);

      // 2. Subtle high-damped satin card edge brush against leather lip
      const sheenSrc = ctx.createBufferSource();
      sheenSrc.buffer = this.noiseBuffer;

      const sheenFilter = ctx.createBiquadFilter();
      sheenFilter.type = 'bandpass';
      sheenFilter.frequency.setValueAtTime(env.sheenStartHz, now);
      sheenFilter.frequency.exponentialRampToValueAtTime(env.sheenEndHz, now + env.sustainSec);
      sheenFilter.Q.value = 2.0;

      const sheenGain = ctx.createGain();
      sheenGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      sheenGain.gain.linearRampToValueAtTime(env.sheenPeakGain, now + env.attackSec * 0.85);
      sheenGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + env.sustainSec);

      sheenSrc.connect(sheenFilter);
      sheenFilter.connect(sheenGain);
      sheenGain.connect(ctx.destination);

      sheenSrc.start(now);
      sheenSrc.stop(now + env.sustainSec + 0.03);

      this.recordEvent('pocket-glide');
    } catch {
      // Ignore audio scheduling errors in restricted browser environments
    }
  }

  /**
   * Tactile leather pocket seat impact: compressed friction tail + warm muffled
   * low-end pocket-bottom thump + ultra-subtle muted PVC settle tap.
   * pitchMultiplier subtly raises pitch (+4% per added card) for progressive feel.
   */
  public playLeatherSeat(
    intensity = 1.0,
    requirePriorUnlock = false,
    pitchMultiplier = 1.0,
  ): void {
    const ctx = this.ensureContext(requirePriorUnlock);
    if (!ctx || !this.noiseBuffer) return;

    try {
      const pitch = Math.min(
        1.55,
        Math.max(0.75, Number.isFinite(pitchMultiplier) ? pitchMultiplier : 1.0),
      );
      const env = computeLeatherSeatEnvelope(intensity, pitch);
      const now = ctx.currentTime;

      // 1. Short low-pass leather pocket compression swish tail
      const swish = ctx.createBufferSource();
      swish.buffer = this.noiseBuffer;

      const swishFilter = ctx.createBiquadFilter();
      swishFilter.type = 'lowpass';
      swishFilter.frequency.setValueAtTime(env.swishStartHz, now);
      swishFilter.frequency.exponentialRampToValueAtTime(env.swishEndHz, now + env.swishDurationSec);
      swishFilter.Q.value = 0.85;

      const swishGain = ctx.createGain();
      swishGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      swishGain.gain.linearRampToValueAtTime(env.swishPeakGain, now + 0.02);
      swishGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + env.swishDurationSec);

      swish.connect(swishFilter);
      swishFilter.connect(swishGain);
      swishGain.connect(ctx.destination);

      swish.start(now);
      swish.stop(now + env.swishDurationSec + 0.03);

      // 2. Warm muffled low-end leather pocket-bottom thump
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(env.thumpStartHz, now + env.thumpDelaySec);
      osc.frequency.exponentialRampToValueAtTime(env.thumpEndHz, now + env.thumpEndSec - 0.02);

      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.setValueAtTime(215 * pitch, now + env.thumpDelaySec);

      const thumpGain = ctx.createGain();
      thumpGain.gain.setValueAtTime(MIN_EXP_GAIN, now + env.thumpDelaySec);
      thumpGain.gain.linearRampToValueAtTime(env.thumpPeakGain, now + env.thumpPeakSec);
      thumpGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + env.thumpEndSec);

      osc.connect(lowpass);
      lowpass.connect(thumpGain);
      thumpGain.connect(ctx.destination);

      osc.start(now + env.thumpDelaySec);
      osc.stop(now + env.thumpEndSec + 0.02);

      // 3. Ultra-subtle muted PVC-card settle click inside the padded leather pocket
      const tapOsc = ctx.createOscillator();
      tapOsc.type = 'sine';
      tapOsc.frequency.setValueAtTime(env.tapStartHz, now + env.tapDelaySec);
      tapOsc.frequency.exponentialRampToValueAtTime(env.tapEndHz, now + env.tapEndSec);

      const tapGain = ctx.createGain();
      tapGain.gain.setValueAtTime(MIN_EXP_GAIN, now + env.tapDelaySec);
      tapGain.gain.linearRampToValueAtTime(env.tapPeakGain, now + env.tapDelaySec + 0.005);
      tapGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + env.tapEndSec);

      tapOsc.connect(tapGain);
      tapGain.connect(ctx.destination);

      tapOsc.start(now + env.tapDelaySec);
      tapOsc.stop(now + env.tapEndSec + 0.015);

      this.recordEvent('leather-seat');
    } catch {
      // Ignore audio scheduling errors in restricted browser environments
    }
  }

  /**
   * Subtle crisp leather-slide accent when pulling a card up or pushing it back.
   */
  public playCardSlide(pullUp: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;

    try {
      const now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(pullUp ? 640 : 1180, now);
      filter.frequency.exponentialRampToValueAtTime(pullUp ? 1280 : 520, now + 0.15);
      filter.Q.value = 1.5;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      gain.gain.linearRampToValueAtTime(0.048, now + 0.026);
      gain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.17);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      src.start(now);
      src.stop(now + 0.19);
      this.recordEvent(pullUp ? 'card-slide-up' : 'card-slide-down');
    } catch {
      // Ignore audio scheduling errors in restricted browser environments
    }
  }

  /**
   * Crisp 130ms band-pass filtered white-noise metallic foil scrape for the
   * Beat 4A scratch-off bingo coin interaction. Pitch lifts subtly across strokes 0..3.
   */
  public playFoilScratch(strokeIndex = 0, fast = false): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const whiteBuf = this.ensureWhiteNoiseBuffer(ctx);
    if (!whiteBuf) return;

    try {
      const now = ctx.currentTime;
      const dur = fast ? 0.095 : 0.13;
      const pitchBoost = 1 + Math.min(3, Math.max(0, strokeIndex)) * 0.085;

      // 1. Primary metallic foil scrape body (bandpass white noise sweeping 2.8kHz -> 4.6kHz -> 2.1kHz)
      const scrapeSrc = ctx.createBufferSource();
      scrapeSrc.buffer = whiteBuf;

      const bandpass = ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.setValueAtTime(2450 * pitchBoost, now);
      bandpass.frequency.exponentialRampToValueAtTime(4400 * pitchBoost, now + dur * 0.42);
      bandpass.frequency.exponentialRampToValueAtTime(1950 * pitchBoost, now + dur);
      bandpass.Q.value = 2.6;

      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.setValueAtTime(1150, now);

      const scrapeGain = ctx.createGain();
      scrapeGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      scrapeGain.gain.linearRampToValueAtTime(fast ? 0.065 : 0.082, now + 0.016);
      scrapeGain.gain.linearRampToValueAtTime(fast ? 0.048 : 0.062, now + dur * 0.68);
      scrapeGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + dur);

      scrapeSrc.connect(bandpass);
      bandpass.connect(highpass);
      highpass.connect(scrapeGain);
      scrapeGain.connect(ctx.destination);

      scrapeSrc.start(now, Math.random() * 0.08);
      scrapeSrc.stop(now + dur + 0.02);

      // 2. Subtle high-frequency metallic bristle shimmer (5.8kHz glint)
      const gritSrc = ctx.createBufferSource();
      gritSrc.buffer = whiteBuf;

      const gritFilter = ctx.createBiquadFilter();
      gritFilter.type = 'bandpass';
      gritFilter.frequency.setValueAtTime(5600 * pitchBoost, now);
      gritFilter.frequency.exponentialRampToValueAtTime(3400 * pitchBoost, now + dur);
      gritFilter.Q.value = 3.8;

      const gritGain = ctx.createGain();
      gritGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      gritGain.gain.linearRampToValueAtTime(0.026, now + 0.012);
      gritGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + dur * 0.88);

      gritSrc.connect(gritFilter);
      gritFilter.connect(gritGain);
      gritGain.connect(ctx.destination);

      gritSrc.start(now, Math.random() * 0.12);
      gritSrc.stop(now + dur + 0.015);

      this.recordEvent('foil-scratch');
    } catch {
      // Ignore audio scheduling errors in restricted browser environments
    }
  }

  /**
   * Soft, warm resonant brass coin chime when the 4th digit (or Biometric Mega-Scratch)
   * clears 100% of the silver foil and unveils the gleaming 1 Tiyin coin.
   */
  public playBrassChime(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;
      // Warm major-fifth + golden overtone triad inspired by real solid brass coin ring
      const partials: Array<{ freq: number; peak: number; decay: number; delay: number }> = [
        { freq: 1174.66, peak: 0.044, decay: 0.44, delay: 0.0 }, // D6 fundamental warmth
        { freq: 1760.0, peak: 0.032, decay: 0.36, delay: 0.024 }, // A6 bright fifth shimmer
        { freq: 2349.32, peak: 0.018, decay: 0.28, delay: 0.042 }, // D7 subtle metallic bell tail
      ];

      partials.forEach(({ freq, peak, decay, delay }) => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq * 0.996, now + delay);
        osc.frequency.exponentialRampToValueAtTime(freq, now + delay + 0.035);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(MIN_EXP_GAIN, now + delay);
        gain.gain.linearRampToValueAtTime(peak, now + delay + 0.014);
        gain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + delay + decay);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now + delay);
        osc.stop(now + delay + decay + 0.03);
      });

      this.recordEvent('brass-chime');
    } catch {
      // Ignore audio scheduling errors in restricted browser environments
    }
  }

  /**
   * Crisp, short mechanical camera-shutter "snick-whir" as the 8 titanium iris blades
   * twist open behind the 1 Tiyin coin (~165ms, respects mute toggle).
   */
  public playIrisOpen(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const whiteBuf = this.ensureWhiteNoiseBuffer(ctx);
    if (!whiteBuf) return;

    try {
      const now = ctx.currentTime;

      // 1. Initial metallic latch "snick" transient (18ms sharp titanium click)
      const snickOsc = ctx.createOscillator();
      snickOsc.type = 'triangle';
      snickOsc.frequency.setValueAtTime(3400, now);
      snickOsc.frequency.exponentialRampToValueAtTime(1450, now + 0.022);

      const snickGain = ctx.createGain();
      snickGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      snickGain.gain.linearRampToValueAtTime(0.044, now + 0.0025);
      snickGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.026);

      snickOsc.connect(snickGain);
      snickGain.connect(ctx.destination);
      snickOsc.start(now);
      snickOsc.stop(now + 0.032);

      // 2. Smooth precision mechanical shutter blade-slide "whir" (165ms bandpass sweep)
      const whirSrc = ctx.createBufferSource();
      whirSrc.buffer = whiteBuf;

      const whirFilter = ctx.createBiquadFilter();
      whirFilter.type = 'bandpass';
      whirFilter.frequency.setValueAtTime(1650, now + 0.008);
      whirFilter.frequency.exponentialRampToValueAtTime(3250, now + 0.095);
      whirFilter.frequency.exponentialRampToValueAtTime(1900, now + 0.175);
      whirFilter.Q.value = 4.2;

      const whirGain = ctx.createGain();
      whirGain.gain.setValueAtTime(MIN_EXP_GAIN, now + 0.006);
      whirGain.gain.linearRampToValueAtTime(0.042, now + 0.026);
      whirGain.gain.linearRampToValueAtTime(0.028, now + 0.115);
      whirGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.178);

      whirSrc.connect(whirFilter);
      whirFilter.connect(whirGain);
      whirGain.connect(ctx.destination);

      whirSrc.start(now + 0.006, 0.02);
      whirSrc.stop(now + 0.195);

      this.recordEvent('iris-open');
    } catch {
      // Ignore audio scheduling errors in restricted browser environments
    }
  }

  /**
   * Low, hollow metallic "drop-echo" fading into the dark obsidian vault pit as the
   * mismatched coin tumbles downward out of sight (~360ms, respects mute toggle).
   */
  public playVaultDropEcho(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;

      // 1. Hollow obsidian shaft downward pitch descent (subtle resonant air-cavity drop)
      const shaftOsc = ctx.createOscillator();
      shaftOsc.type = 'sine';
      shaftOsc.frequency.setValueAtTime(290, now);
      shaftOsc.frequency.exponentialRampToValueAtTime(92, now + 0.32);

      const shaftFilter = ctx.createBiquadFilter();
      shaftFilter.type = 'lowpass';
      shaftFilter.frequency.setValueAtTime(420, now);
      shaftFilter.frequency.exponentialRampToValueAtTime(160, now + 0.32);

      const shaftGain = ctx.createGain();
      shaftGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      shaftGain.gain.linearRampToValueAtTime(0.055, now + 0.028);
      shaftGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.34);

      shaftOsc.connect(shaftFilter);
      shaftFilter.connect(shaftGain);
      shaftGain.connect(ctx.destination);
      shaftOsc.start(now);
      shaftOsc.stop(now + 0.36);

      // 2. Two muffled distant metallic vault-floor echo pings fading deep into the pit
      const scheduleEchoPing = (delaySec: number, hz: number, peak: number, decay: number) => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(hz, now + delaySec);
        osc.frequency.exponentialRampToValueAtTime(hz * 0.94, now + delaySec + decay);

        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(1350, now + delaySec);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(MIN_EXP_GAIN, now + delaySec);
        gain.gain.linearRampToValueAtTime(peak, now + delaySec + 0.008);
        gain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + delaySec + decay);

        osc.connect(lp);
        lp.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now + delaySec);
        osc.stop(now + delaySec + decay + 0.02);
      };

      scheduleEchoPing(0.11, 760, 0.028, 0.21);
      scheduleEchoPing(0.205, 620, 0.014, 0.19);

      this.recordEvent('vault-drop-echo');
    } catch {
      // Ignore audio scheduling errors in restricted browser environments
    }
  }

  /**
   * Razor-crisp metallic shutter "click" as the 8 mechanical iris blades snap tightly shut,
   * sealing the obsidian vault back into pure #FAFAFC white (~70ms, respects mute toggle).
   */
  public playIrisSnapShut(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const whiteBuf = this.ensureWhiteNoiseBuffer(ctx);
    if (!whiteBuf) return;

    try {
      const now = ctx.currentTime;

      // 1. Short inward blade zip (38ms) leading directly into the metallic latch click
      const zipSrc = ctx.createBufferSource();
      zipSrc.buffer = whiteBuf;

      const zipFilter = ctx.createBiquadFilter();
      zipFilter.type = 'bandpass';
      zipFilter.frequency.setValueAtTime(2800, now);
      zipFilter.frequency.exponentialRampToValueAtTime(1600, now + 0.042);
      zipFilter.Q.value = 3.5;

      const zipGain = ctx.createGain();
      zipGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      zipGain.gain.linearRampToValueAtTime(0.03, now + 0.012);
      zipGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, now + 0.045);

      zipSrc.connect(zipFilter);
      zipFilter.connect(zipGain);
      zipGain.connect(ctx.destination);
      zipSrc.start(now, 0.05);
      zipSrc.stop(now + 0.052);

      // 2. Crisp precision metallic titanium shutter-lock click at +24ms
      const clickAt = now + 0.024;
      const clickOsc = ctx.createOscillator();
      clickOsc.type = 'triangle';
      clickOsc.frequency.setValueAtTime(2450, clickAt);
      clickOsc.frequency.exponentialRampToValueAtTime(880, clickAt + 0.024);

      const clickGain = ctx.createGain();
      clickGain.gain.setValueAtTime(MIN_EXP_GAIN, clickAt);
      clickGain.gain.linearRampToValueAtTime(0.062, clickAt + 0.002);
      clickGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, clickAt + 0.036);

      clickOsc.connect(clickGain);
      clickGain.connect(ctx.destination);
      clickOsc.start(clickAt);
      clickOsc.stop(clickAt + 0.042);

      // 3. Subtle low damped mechanical seat thock
      const seatOsc = ctx.createOscillator();
      seatOsc.type = 'sine';
      seatOsc.frequency.setValueAtTime(240, clickAt);
      seatOsc.frequency.exponentialRampToValueAtTime(115, clickAt + 0.032);

      const seatGain = ctx.createGain();
      seatGain.gain.setValueAtTime(MIN_EXP_GAIN, clickAt);
      seatGain.gain.linearRampToValueAtTime(0.04, clickAt + 0.003);
      seatGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, clickAt + 0.038);

      seatOsc.connect(seatGain);
      seatGain.connect(ctx.destination);
      seatOsc.start(clickAt);
      seatOsc.stop(clickAt + 0.044);

      this.recordEvent('iris-snap-shut');
    } catch {
      // Ignore audio scheduling errors in restricted browser environments
    }
  }
}

export const leatherFoley = new LeatherFoleyEngine();
