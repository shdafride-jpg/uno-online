// Synthesized Web Audio API tabletop & arcade UNO sound effects (zero external assets)

class SoundFX {
  constructor() {
    this.ctx = null;
    this.muted = false;
    try {
      this.muted = localStorage.getItem('uno_muted') === '1';
    } catch {}
  }

  ensureContext() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    try {
      localStorage.setItem('uno_muted', this.muted ? '1' : '0');
    } catch {}
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  // Helper: short filtered noise burst for tactile paper/card snaps
  playCardNoise(duration = 0.045, filterFreq = 1800, gainPeak = 0.16, delay = 0) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      const env = Math.pow(1 - i / bufferSize, 1.8);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(filterFreq, t);
    filter.Q.setValueAtTime(1.1, t);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainPeak, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(t);
  }

  playTone(freqStart, freqEnd, duration, type = 'triangle', gainPeak = 0.14, delay = 0) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, t);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + duration);
    }
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(gainPeak, t + Math.min(0.015, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  // Authentic 4-phase physical casino riffle + waterfall bridge + overhand cut soundscape
  playShuffleRiffle() {
    if (this.muted) return;
    // Phase 1: Deck drop & split slide onto felt (0ms - 320ms)
    this.playTone(135, 70, 0.08, 'sine', 0.16, 0.02);
    this.playCardNoise(0.07, 980, 0.14, 0.02);
    this.playCardNoise(0.08, 1300, 0.11, 0.2);

    // Phase 2: Realistic slightly organic thumb-riffle interleaving (420ms - 980ms)
    let cursor = 0.42;
    for (let i = 0; i < 20; i++) {
      const jitter = (i % 3 === 0 ? 0.018 : 0.027) + (Math.sin(i * 1.9) * 0.005);
      this.playCardNoise(0.026, 1350 + i * 72, 0.12 + (i % 2) * 0.025, cursor);
      cursor += Math.max(0.016, jitter);
    }

    // Phase 3: Crisp Casino Waterfall Bridge cascade (1020ms - 1340ms)
    for (let i = 0; i < 16; i++) {
      this.playCardNoise(0.022, 2300 - i * 48, 0.135, 1.02 + i * 0.019);
    }
    this.playTone(210, 92, 0.09, 'triangle', 0.12, 1.32);

    // Phase 4: Overhand Cut slap + table square-up thud (1450ms - 1680ms)
    this.playCardNoise(0.06, 1250, 0.17, 1.46);
    this.playTone(165, 72, 0.1, 'sine', 0.2, 1.64);
    this.playCardNoise(0.055, 1050, 0.21, 1.64);
  }

  playDealTick(index = 0) {
    this.playCardNoise(0.035, 1900 + (index % 7) * 140, 0.11, 0);
    this.playTone(420 + (index % 5) * 35, 580 + (index % 5) * 35, 0.045, 'sine', 0.04, 0);
  }

  playCardFlip() {
    this.playCardNoise(0.05, 2400, 0.18, 0);
    this.playTone(340, 620, 0.09, 'triangle', 0.1, 0.01);
  }

  playCardPlace() {
    this.playCardNoise(0.055, 1500, 0.22, 0);
    this.playTone(190, 95, 0.085, 'sine', 0.16, 0);
  }

  playDraw() {
    this.playCardNoise(0.045, 2200, 0.14, 0);
    this.playTone(280, 390, 0.07, 'sine', 0.07, 0);
  }

  playSkip() {
    this.playTone(540, 260, 0.14, 'sawtooth', 0.12, 0);
    this.playTone(360, 180, 0.18, 'square', 0.09, 0.1);
  }

  playReverse() {
    this.playTone(280, 680, 0.14, 'triangle', 0.14, 0);
    this.playTone(680, 320, 0.16, 'triangle', 0.13, 0.12);
  }

  playDrawPenalty(amount = 2) {
    const heavy = amount >= 4;
    this.playTone(heavy ? 140 : 190, 58, heavy ? 0.28 : 0.19, 'sawtooth', heavy ? 0.2 : 0.15, 0);
    this.playTone(heavy ? 480 : 400, heavy ? 760 : 580, 0.18, 'square', 0.1, 0.06);
    if (heavy) {
      this.playTone(620, 920, 0.22, 'triangle', 0.12, 0.14);
    }
  }

  playWildSurge() {
    const notes = [392, 493.88, 587.33, 783.99];
    notes.forEach((n, idx) => {
      this.playTone(n, n * 1.02, 0.2, 'triangle', 0.11, idx * 0.055);
    });
  }

  playSwap() {
    this.playTone(320, 820, 0.18, 'sine', 0.13, 0);
    this.playTone(820, 360, 0.2, 'sine', 0.12, 0.14);
  }

  playUnoShout() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      this.playTone(n, n, 0.22, 'triangle', 0.16, idx * 0.065);
    });
  }

  playCaught() {
    this.playTone(220, 150, 0.16, 'sawtooth', 0.16, 0);
    this.playTone(170, 110, 0.25, 'sawtooth', 0.16, 0.16);
  }

  playTurnPing() {
    this.playTone(660, 880, 0.14, 'sine', 0.08, 0);
  }

  playClick() {
    this.playTone(520, 640, 0.04, 'sine', 0.06, 0);
  }

  playVictoryFanfare() {
    // Joyful triumphant arcade fanfare + celebratory sparkle
    const melody = [
      { f: 523.25, d: 0.15, t: 0.0 },
      { f: 659.25, d: 0.15, t: 0.12 },
      { f: 783.99, d: 0.16, t: 0.24 },
      { f: 1046.5, d: 0.35, t: 0.38 },
      { f: 783.99, d: 0.14, t: 0.68 },
      { f: 1046.5, d: 0.55, t: 0.82 },
    ];
    for (const note of melody) {
      this.playTone(note.f, note.f, note.d, 'triangle', 0.16, note.t);
      this.playTone(note.f * 0.5, note.f * 0.5, note.d, 'sine', 0.08, note.t);
    }
    // Firework pops
    this.playCardNoise(0.11, 900, 0.18, 0.45);
    this.playCardNoise(0.12, 1200, 0.16, 0.92);
    this.playCardNoise(0.14, 1500, 0.15, 1.32);
  }
}

export const soundFX = new SoundFX();
