// Light, soft, warm tabletop UNO sound effects (Web Audio API)
// Zero harsh square/sawtooth waves — gentle felt-paper brushes & warm sine chimes.

class SoundFX {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.muted = false;
    try {
      this.muted = localStorage.getItem('uno_sfx_muted') === '1';
    } catch {}
  }

  ensureContext() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      // Gentle master volume + soft high-cut filter so mobile speakers stay silky smooth
      const lowpass = this.ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 3400;
      lowpass.Q.value = 0.5;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.42;

      this.masterGain.connect(lowpass);
      lowpass.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    try {
      localStorage.setItem('uno_sfx_muted', this.muted ? '1' : '0');
    } catch {}
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  // Feather-light warm felt/cardstock brush (no harsh white-noise hiss)
  playSoftBrush(duration = 0.032, centerFreq = 1100, peak = 0.055, delay = 0) {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const t = ctx.currentTime + delay;
    const size = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, size, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    // Smooth bell-shaped envelope (soft attack + soft decay)
    for (let i = 0; i < size; i++) {
      const phase = i / size;
      const env = Math.sin(phase * Math.PI) * Math.pow(1 - phase, 1.4);
      data[i] = (Math.random() * 2 - 1) * env;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(centerFreq, t);
    filter.Q.setValueAtTime(1.6, t);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(peak, t);
    gain.gain.exponentialRampToValueAtTime(0.0005, t + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(t);
  }

  // Warm pure sine / soft kalimba chime
  playSoftNote(freqStart, freqEnd, duration, peak = 0.07, delay = 0, wave = 'sine') {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = wave;
    osc.frequency.setValueAtTime(freqStart, t);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t + duration);
    }

    const attack = Math.min(0.018, duration * 0.25);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(peak, t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  // Gentle, realistic soft cardstock riffle + bridge + felt tap
  playShuffleRiffle() {
    if (this.muted) return;
    // Soft split slide
    this.playSoftBrush(0.055, 820, 0.05, 0.04);
    this.playSoftNote(130, 88, 0.06, 0.045, 0.04);

    // Delicate organic riffle flutter (quiet & silky)
    let cursor = 0.42;
    for (let i = 0; i < 16; i++) {
      const step = 0.028 + (i % 3 === 0 ? 0.008 : 0);
      this.playSoftBrush(0.024, 980 + i * 38, 0.042, cursor);
      cursor += step;
    }

    // Soft waterfall bridge cascade
    for (let i = 0; i < 11; i++) {
      this.playSoftBrush(0.02, 1420 - i * 36, 0.038, 1.04 + i * 0.025);
    }

    // Gentle felt cut & settle tap
    this.playSoftBrush(0.045, 900, 0.055, 1.48);
    this.playSoftNote(145, 92, 0.07, 0.06, 1.64);
  }

  playDealTick(index = 0) {
    const pentatonic = [523.25, 587.33, 659.25, 783.99, 880];
    const f = pentatonic[index % pentatonic.length];
    this.playSoftBrush(0.025, 1200 + (index % 5) * 80, 0.038, 0);
    this.playSoftNote(f, f * 1.01, 0.055, 0.022, 0);
  }

  playCardFlip() {
    this.playSoftBrush(0.042, 1350, 0.06, 0);
    this.playSoftNote(392, 523.25, 0.09, 0.045, 0.01);
  }

  playCardPlace() {
    this.playSoftBrush(0.038, 950, 0.065, 0);
    this.playSoftNote(185, 110, 0.075, 0.06, 0);
  }

  playDraw() {
    this.playSoftBrush(0.036, 1300, 0.048, 0);
    this.playSoftNote(330, 392, 0.065, 0.03, 0);
  }

  playSkip() {
    // Soft muted wooden-marimba descending double tap
    this.playSoftNote(523.25, 493.88, 0.09, 0.065, 0);
    this.playSoftNote(392, 349.23, 0.13, 0.06, 0.085);
  }

  playReverse() {
    // Airy silky swirl chime
    this.playSoftNote(392, 587.33, 0.13, 0.055, 0);
    this.playSoftNote(587.33, 440, 0.14, 0.05, 0.1);
  }

  playDrawPenalty(amount = 2) {
    const heavy = amount >= 4;
    this.playSoftNote(heavy ? 180 : 220, heavy ? 115 : 145, 0.16, 0.075, 0);
    this.playSoftNote(heavy ? 523.25 : 440, heavy ? 659.25 : 523.25, 0.14, 0.055, 0.06);
    if (heavy) {
      this.playSoftNote(783.99, 880, 0.16, 0.05, 0.13);
    }
  }

  playWildSurge() {
    const notes = [523.25, 659.25, 783.99, 987.77];
    notes.forEach((n, idx) => {
      this.playSoftNote(n, n, 0.19, 0.048, idx * 0.055);
    });
  }

  playSwap() {
    this.playSoftNote(440, 659.25, 0.14, 0.05, 0);
    this.playSoftNote(659.25, 493.88, 0.14, 0.048, 0.1);
  }

  playUnoShout() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      this.playSoftNote(n, n, 0.22, 0.068, idx * 0.06);
    });
  }

  playCaught() {
    this.playSoftNote(392, 329.63, 0.13, 0.068, 0);
    this.playSoftNote(311.13, 246.94, 0.2, 0.068, 0.12);
  }

  playTurnPing() {
    // Feather-light gentle chime when your turn begins
    this.playSoftNote(659.25, 783.99, 0.12, 0.038, 0);
  }

  playClick() {
    this.playSoftNote(587.33, 659.25, 0.04, 0.03, 0);
  }

  // Gentle soft wooden-chime warning tick for 5-4-3-2-1 countdown
  playCountdownTick(sec = 3) {
    const pitchMap = { 5: 440, 4: 493.88, 3: 523.25, 2: 659.25, 1: 783.99 };
    const freq = pitchMap[sec] || 587.33;
    this.playSoftNote(freq, freq * 0.99, 0.11, 0.052, 0, 'sine');
  }

  playAutoPlayStart() {
    this.playSoftNote(523.25, 392, 0.14, 0.05, 0, 'sine');
    this.playSoftNote(392, 329.63, 0.18, 0.045, 0.1, 'sine');
  }

  playVictoryFanfare() {
    // Soft, joyful harp/kalimba major-9 celebration (pleasant & non-noisy)
    const melody = [
      { f: 523.25, d: 0.22, t: 0.0 },
      { f: 659.25, d: 0.22, t: 0.1 },
      { f: 783.99, d: 0.24, t: 0.2 },
      { f: 987.77, d: 0.26, t: 0.3 },
      { f: 1046.5, d: 0.45, t: 0.42 },
      { f: 783.99, d: 0.2, t: 0.72 },
      { f: 1046.5, d: 0.65, t: 0.86 },
    ];
    for (const note of melody) {
      this.playSoftNote(note.f, note.f, note.d, 0.068, note.t, 'sine');
      this.playSoftNote(note.f * 0.5, note.f * 0.5, note.d, 0.032, note.t, 'triangle');
    }
  }
}

export const soundFX = new SoundFX();
