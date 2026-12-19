// Cross-Platform Mobile + PC Real-Time Voice Chat Engine (2–8 Players)
// Uses 16kHz G.711 u-law audio relayed over the room's WSS WebSocket:
// - Works 100% through 4G/5G carrier NATs (CGNAT), Wi-Fi firewalls, Android Chrome, iOS Safari & PC
// - Listeners hear talking friends immediately (even before turning on their own mic)
// - Smart VAD silence suppression sends 0 bytes when nobody is talking

const TARGET_SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 1024; // 64ms per audio packet (~16 KB/s while speaking)

// ---------- Fast ITU-T G.711 u-law Codec ----------
const MULAW_BIAS = 0x84;
const MULAW_CLIP = 32635;

const MULAW_DECODE_TABLE = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  let mu = ~i & 0xff;
  const sign = mu & 0x80;
  const exponent = (mu >> 4) & 0x07;
  const mantissa = mu & 0x0f;
  let sample = ((mantissa << 3) + MULAW_BIAS) << exponent;
  sample -= MULAW_BIAS;
  if (sign) sample = -sample;
  MULAW_DECODE_TABLE[i] = sample / 32768;
}

function linearFloatToMuLaw(f) {
  let s = Math.max(-1, Math.min(1, f)) * 32767;
  let sign = 0;
  if (s < 0) {
    sign = 0x80;
    s = -s;
  }
  if (s > MULAW_CLIP) s = MULAW_CLIP;
  s = Math.floor(s) + MULAW_BIAS;

  let exponent = 7;
  for (let expMask = 0x4000; (s & expMask) === 0 && exponent > 0; exponent--, expMask >>= 1) {}
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

function uint8ToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUint8(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

const WORKLET_CODE = `
class UnoMicCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      // Copy channel 0 buffer cleanly to main thread
      this.port.postMessage(input[0].slice());
    }
    return true;
  }
}
registerProcessor('uno-mic-capture', UnoMicCaptureProcessor);
`;

export class VoiceManager {
  constructor({ sendSignal, getMyPlayerId, onStateChange, onSpeakingChange, onToast }) {
    this.sendSignal = sendSignal;
    this.getMyPlayerId = getMyPlayerId;
    this.onStateChange = onStateChange;
    this.onSpeakingChange = onSpeakingChange;
    this.onToast = onToast;

    this.joined = false;
    this.muted = false;
    this.deafened = false;
    this.pttMode = false;
    this.pttActive = false;

    this.localStream = null;
    this.audioCtx = null;
    this.micSource = null;
    this.captureNode = null;
    this.silentSink = null;
    this.workletLoaded = false;

    // Resampling accumulator for 16kHz frames
    this.resampleCarry = 0;
    this.pcmQueue = new Float32Array(FRAME_SAMPLES);
    this.pcmQueueLen = 0;
    this.vadHangoverUntil = 0;
    this.localSpeaking = false;

    // Per-remote-speaker jitter-buffered playback & speaking indicator timers
    this.remoteSpeakers = new Map(); // fromId -> { nextTime, clearTimer, speaking }

    // Unlock shared Web Audio playback context on the VERY FIRST tap/click (critical for iOS & Android listeners!)
    this.unlockAudio = () => {
      const ctx = this.ensureAudioContext(true);
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', this.unlockAudio, { passive: true });
    window.addEventListener('touchstart', this.unlockAudio, { passive: true });
    window.addEventListener('click', this.unlockAudio, { passive: true });
    window.addEventListener('keydown', this.unlockAudio, { passive: true });
  }

  getStatus() {
    return {
      joined: this.joined,
      muted: this.muted,
      deafened: this.deafened,
      pttMode: this.pttMode,
      pttActive: this.pttActive,
      peerCount: this.remoteSpeakers.size,
    };
  }

  emitStatus() {
    if (this.onStateChange) this.onStateChange(this.getStatus());
  }

  ensureAudioContext(createIfMissing = true) {
    if (!this.audioCtx && createIfMissing) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        try {
          this.audioCtx = new Ctx({ latencyHint: 'interactive' });
        } catch {
          this.audioCtx = new Ctx();
        }
      }
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  async join() {
    if (this.joined) return true;

    // Unlock AudioContext SYNCHRONOUSLY inside user tap BEFORE any await (mandatory for iOS Safari!)
    const ctx = this.ensureAudioContext(true);
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const isHttps = window.location.protocol === 'https:' || window.location.hostname === 'localhost';
      this.onToast?.(
        isHttps
          ? 'Your browser does not support microphone access.'
          : '📱 Mobile mic requires HTTPS! Open https://uno-online-multiplayer.onrender.com on your phone to talk.',
        'error',
        5200
      );
      return false;
    }

    // Request mic with graceful mobile fallback if strict audio constraints are rejected
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
    } catch (firstErr) {
      if (firstErr?.name === 'NotAllowedError' || firstErr?.name === 'SecurityError') {
        this.onToast?.(
          'Microphone permission denied. Tap the lock icon in your browser address bar and allow Microphone!',
          'error',
          4800
        );
        return false;
      }
      try {
        this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch (err) {
        const msg =
          err?.name === 'NotAllowedError'
            ? 'Microphone permission denied. Allow mic access in browser settings to talk!'
            : err?.name === 'NotFoundError'
            ? 'No microphone detected on this device.'
            : 'Could not start microphone. Try Chrome or Safari on HTTPS.';
        this.onToast?.(msg, 'error', 4800);
        return false;
      }
    }

    this.joined = true;
    this.muted = this.pttMode ? true : false;
    this.pttActive = false;
    this.pcmQueueLen = 0;
    this.resampleCarry = 0;
    this.applyLocalTrackMute();

    await this.startMicCapture();

    this.sendSignal({ type: 'voice_join', muted: this.muted });
    this.emitStatus();
    this.onToast?.('🎙️ Mic is LIVE! Everyone in the room can hear you now.', 'success', 2800);
    return true;
  }

  async startMicCapture() {
    const ctx = this.ensureAudioContext(true);
    if (!ctx || !this.localStream) return;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    this.stopMicCapture();

    this.micSource = ctx.createMediaStreamSource(this.localStream);
    // Silent gain sink keeps audio graph running on Chrome/Safari without playing your own mic back!
    this.silentSink = ctx.createGain();
    this.silentSink.gain.value = 0;
    this.silentSink.connect(ctx.destination);

    // Prefer modern AudioWorklet, with universal ScriptProcessorNode fallback for older mobile WebViews
    let usedWorklet = false;
    if (ctx.audioWorklet && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      try {
        if (!this.workletLoaded) {
          const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
          const url = URL.createObjectURL(blob);
          await ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          this.workletLoaded = true;
        }
        const workletNode = new AudioWorkletNode(ctx, 'uno-mic-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        });
        workletNode.port.onmessage = (event) => {
          if (event.data instanceof Float32Array) {
            this.processMicSamples(event.data, ctx.sampleRate);
          }
        };
        this.micSource.connect(workletNode);
        workletNode.connect(this.silentSink);
        this.captureNode = workletNode;
        usedWorklet = true;
      } catch {
        usedWorklet = false;
      }
    }

    if (!usedWorklet && typeof ctx.createScriptProcessor === 'function') {
      const processor = ctx.createScriptProcessor(2048, 1, 1);
      processor.onaudioprocess = (e) => {
        const input = e.inputBuffer.getChannelData(0);
        this.processMicSamples(input, ctx.sampleRate);
      };
      this.micSource.connect(processor);
      processor.connect(this.silentSink);
      this.captureNode = processor;
    }
  }

  stopMicCapture() {
    if (this.captureNode) {
      try {
        this.captureNode.disconnect();
        if (this.captureNode.port) this.captureNode.port.onmessage = null;
        if (this.captureNode.onaudioprocess) this.captureNode.onaudioprocess = null;
      } catch {}
      this.captureNode = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {}
      this.micSource = null;
    }
    if (this.silentSink) {
      try {
        this.silentSink.disconnect();
      } catch {}
      this.silentSink = null;
    }
  }

  processMicSamples(floatSamples, inputSampleRate) {
    if (!this.joined || this.muted) {
      this.setLocalSpeaking(false);
      this.pcmQueueLen = 0;
      return;
    }

    // Downsample from device sample rate (e.g. 48kHz / 44.1kHz) to crisp 16kHz voice
    const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
    let pos = this.resampleCarry;
    const len = floatSamples.length;

    while (pos < len) {
      const idx = Math.floor(pos);
      const nextIdx = Math.min(idx + 1, len - 1);
      const frac = pos - idx;
      const sample = floatSamples[idx] * (1 - frac) + floatSamples[nextIdx] * frac;

      this.pcmQueue[this.pcmQueueLen++] = sample;
      if (this.pcmQueueLen >= FRAME_SAMPLES) {
        this.flushAudioFrame();
        this.pcmQueueLen = 0;
      }
      pos += ratio;
    }
    this.resampleCarry = pos - len;
  }

  flushAudioFrame() {
    // Compute RMS energy for gentle noise-gate / VAD
    let sumSq = 0;
    for (let i = 0; i < FRAME_SAMPLES; i++) {
      const v = this.pcmQueue[i];
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / FRAME_SAMPLES);
    const now = performance.now();

    // Sensitive mobile-friendly voice threshold (works even at arm's length!) + 500ms hangover
    if (rms > 0.0045) {
      this.vadHangoverUntil = now + 500;
    }

    const active = now < this.vadHangoverUntil;
    this.setLocalSpeaking(active);
    if (!active) return;

    const encoded = new Uint8Array(FRAME_SAMPLES);
    for (let i = 0; i < FRAME_SAMPLES; i++) {
      // Warm soft-limited boost for phone mics (clear speech, zero harsh clipping)
      encoded[i] = linearFloatToMuLaw(Math.tanh(this.pcmQueue[i] * 1.45));
    }

    this.sendSignal({
      type: 'voice_audio',
      data: uint8ToBase64(encoded),
      sr: TARGET_SAMPLE_RATE,
    });
  }

  setLocalSpeaking(speaking) {
    if (this.localSpeaking === speaking) return;
    this.localSpeaking = speaking;
    const myId = this.getMyPlayerId?.();
    if (myId) this.onSpeakingChange?.(myId, speaking);
  }

  // ---------- Receive & Play Remote Voice Frames (Works Even Without Local Mic!) ----------
  handleVoiceAudio(fromId, base64Data, sampleRate = TARGET_SAMPLE_RATE) {
    if (!fromId || !base64Data || this.deafened) return;
    const ctx = this.ensureAudioContext(true);
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    let bytes;
    try {
      bytes = base64ToUint8(base64Data);
    } catch {
      return;
    }
    if (bytes.length === 0) return;

    const buffer = ctx.createBuffer(1, bytes.length, sampleRate || TARGET_SAMPLE_RATE);
    const channel = buffer.getChannelData(0);
    const fadeSamples = Math.min(36, Math.floor(bytes.length / 8));
    for (let i = 0; i < bytes.length; i++) {
      let s = MULAW_DECODE_TABLE[bytes[i]];
      // Soft 2ms edge taper prevents audible boundary clicks between packets
      if (i < fadeSamples) s *= i / fadeSamples;
      else if (i >= bytes.length - fadeSamples) s *= (bytes.length - 1 - i) / fadeSamples;
      channel[i] = s;
    }

    let speaker = this.remoteSpeakers.get(fromId);
    if (!speaker) {
      speaker = { nextTime: 0, clearTimer: null, speaking: false };
      this.remoteSpeakers.set(fromId, speaker);
    }

    const now = ctx.currentTime;
    // Smooth 65ms jitter cushion; reset cursor if lagging behind or drifted > 320ms ahead
    if (speaker.nextTime < now + 0.015 || speaker.nextTime > now + 0.34) {
      speaker.nextTime = now + 0.065;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = 1.15;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start(speaker.nextTime);

    speaker.nextTime += buffer.duration;

    // Light up speaking halo on everyone's screen
    if (!speaker.speaking) {
      speaker.speaking = true;
      this.onSpeakingChange?.(fromId, true);
    }
    clearTimeout(speaker.clearTimer);
    speaker.clearTimer = setTimeout(() => {
      speaker.speaking = false;
      this.onSpeakingChange?.(fromId, false);
    }, 340);
  }

  leave(silent = false) {
    if (!this.joined && !this.localStream) return;

    const wasJoined = this.joined;
    this.joined = false;
    this.muted = false;
    this.pttActive = false;
    this.setLocalSpeaking(false);

    this.stopMicCapture();

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
      this.localStream = null;
    }

    if (wasJoined) {
      this.sendSignal({ type: 'voice_leave' });
      if (!silent) {
        this.onToast?.('Microphone disconnected.', 'info', 2000);
      }
    }
    this.emitStatus();
  }

  clearRemoteSpeakers() {
    for (const [pid, sp] of this.remoteSpeakers.entries()) {
      clearTimeout(sp.clearTimer);
      if (sp.speaking) this.onSpeakingChange?.(pid, false);
    }
    this.remoteSpeakers.clear();
  }

  setMuted(muted) {
    if (!this.joined) return;
    this.muted = Boolean(muted);
    this.applyLocalTrackMute();
    this.sendSignal({ type: 'voice_mute', muted: this.muted });
    this.emitStatus();
  }

  toggleMute() {
    if (!this.joined) return;
    if (this.pttMode) {
      this.pttMode = false;
      this.pttActive = false;
      this.setMuted(false);
      return;
    }
    this.setMuted(!this.muted);
  }

  togglePttMode() {
    this.pttMode = !this.pttMode;
    if (this.joined) {
      this.pttActive = false;
      this.setMuted(this.pttMode);
    }
    this.emitStatus();
    this.onToast?.(
      this.pttMode
        ? '📻 Push-To-Talk ON (Hold Spacebar on PC or Hold Talk button on mobile)'
        : '🎙️ Open Mic ON',
      'info',
      2600
    );
  }

  setPttPressed(pressed) {
    if (!this.joined || !this.pttMode) return;
    const next = Boolean(pressed);
    if (this.pttActive === next) return;
    this.pttActive = next;
    this.muted = !next;
    this.applyLocalTrackMute();
    this.sendSignal({ type: 'voice_mute', muted: this.muted });
    this.emitStatus();
  }

  toggleDeafen() {
    this.deafened = !this.deafened;
    if (this.deafened) {
      this.clearRemoteSpeakers();
    }
    this.emitStatus();
    this.onToast?.(
      this.deafened ? '🔕 Incoming voice muted' : '🎧 Incoming voice unmuted',
      'info',
      1800
    );
  }

  applyLocalTrackMute() {
    if (!this.localStream) return;
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = !this.muted;
    }
    if (this.muted) {
      this.setLocalSpeaking(false);
    }
  }

  // Compatibility hooks for room voice presence messages
  handleVoicePeers() {
    this.emitStatus();
  }

  handlePeerJoined() {
    this.emitStatus();
  }

  handlePeerLeft(playerId) {
    const sp = this.remoteSpeakers.get(playerId);
    if (sp) {
      clearTimeout(sp.clearTimer);
      if (sp.speaking) this.onSpeakingChange?.(playerId, false);
      this.remoteSpeakers.delete(playerId);
    }
    this.emitStatus();
  }

  handleSignal() {
    // Audio now streams directly via firewall-proof WSS voice_audio frames
  }
}
