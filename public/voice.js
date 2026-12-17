// Real-time WebRTC Full-Mesh Multiplayer Voice Chat (2–8 Players, PC & Mobile)

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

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
    this.peers = new Map(); // peerId -> { pc, audioEl, pendingIce, analyser, dataArr }
    this.localAnalyser = null;
    this.localDataArr = null;
    this.speakingMap = new Map(); // playerId -> boolean
    this.vadTimer = null;

    // Mobile Safari / Android Chrome audio unlock: ensure remote peer audio resumes on any user tap
    this.resumeAllAudio = () => {
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      for (const peer of this.peers.values()) {
        if (peer.audioEl && peer.audioEl.paused) {
          peer.audioEl.play().catch(() => {});
        }
      }
    };
    window.addEventListener('pointerdown', this.resumeAllAudio, { passive: true });
  }

  getStatus() {
    return {
      joined: this.joined,
      muted: this.muted,
      deafened: this.deafened,
      pttMode: this.pttMode,
      pttActive: this.pttActive,
      peerCount: this.peers.size,
    };
  }

  emitStatus() {
    if (this.onStateChange) this.onStateChange(this.getStatus());
  }

  async join() {
    if (this.joined) return true;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.onToast?.(
        'Voice mic requires HTTPS (your public online link) or localhost.',
        'error',
        4500
      );
      return false;
    }

    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (err) {
      const msg =
        err?.name === 'NotAllowedError'
          ? 'Microphone permission denied. Allow mic access in your browser to talk!'
          : 'Could not access microphone. Check your mic settings.';
      this.onToast?.(msg, 'error', 4200);
      return false;
    }

    this.joined = true;
    this.muted = this.pttMode ? true : false;
    this.pttActive = false;
    this.applyLocalTrackMute();

    this.setupLocalVAD();
    this.startVADLoop();

    this.sendSignal({ type: 'voice_join', muted: this.muted });
    this.emitStatus();
    this.onToast?.('🎙️ Voice chat connected! Friends in voice can hear you.', 'success', 2800);
    return true;
  }

  leave(silent = false) {
    if (!this.joined && !this.localStream && this.peers.size === 0) return;

    const wasJoined = this.joined;
    this.joined = false;
    this.muted = false;
    this.pttActive = false;

    this.stopVADLoop();

    for (const peerId of Array.from(this.peers.keys())) {
      this.closePeer(peerId);
    }

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
      this.localStream = null;
    }

    this.localAnalyser = null;
    this.localDataArr = null;

    // Clear all speaking highlights
    for (const [pid, wasSpeaking] of this.speakingMap.entries()) {
      if (wasSpeaking) this.onSpeakingChange?.(pid, false);
    }
    this.speakingMap.clear();

    if (wasJoined) {
      this.sendSignal({ type: 'voice_leave' });
      if (!silent) {
        this.onToast?.('Left voice chat.', 'info', 2000);
      }
    }
    this.emitStatus();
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
      // Switching out of PTT to open mic if they tap mute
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
    for (const peer of this.peers.values()) {
      if (peer.audioEl) peer.audioEl.muted = this.deafened;
    }
    this.emitStatus();
  }

  applyLocalTrackMute() {
    if (!this.localStream) return;
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = !this.muted;
    }
    if (this.muted) {
      const myId = this.getMyPlayerId?.();
      if (myId && this.speakingMap.get(myId)) {
        this.speakingMap.set(myId, false);
        this.onSpeakingChange?.(myId, false);
      }
    }
  }

  // ---------- Server Signaling Handlers ----------
  async handleVoicePeers(peersList) {
    if (!this.joined) return;
    // As the newly joined peer, initiate offers to all existing voice peers (zero glare!)
    for (const peer of peersList || []) {
      if (!peer?.playerId || peer.playerId === this.getMyPlayerId?.()) continue;
      await this.initiateCall(peer.playerId);
    }
    this.emitStatus();
  }

  handlePeerJoined(playerId) {
    // Wait for the newly joined peer to send us an offer
    if (!this.joined || !playerId) return;
    this.emitStatus();
  }

  handlePeerLeft(playerId) {
    this.closePeer(playerId);
    this.emitStatus();
  }

  async handleSignal(fromId, signal) {
    if (!this.joined || !fromId || !signal) return;

    let entry = this.peers.get(fromId);
    if (!entry) {
      entry = this.createPeerConnection(fromId);
    }
    const { pc } = entry;

    try {
      if (signal.type === 'offer') {
        await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        await this.flushPendingIce(entry);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.sendSignal({
          type: 'voice_signal',
          targetId: fromId,
          signal: { type: 'answer', sdp: pc.localDescription },
        });
      } else if (signal.type === 'answer') {
        await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        await this.flushPendingIce(entry);
      } else if (signal.type === 'ice' && signal.candidate) {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
        } else {
          entry.pendingIce.push(signal.candidate);
        }
      }
    } catch {
      // Ignore transient signaling errors during rapid disconnects
    }
  }

  async flushPendingIce(entry) {
    while (entry.pendingIce.length > 0) {
      const cand = entry.pendingIce.shift();
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {}
    }
  }

  async initiateCall(peerId) {
    const entry = this.createPeerConnection(peerId);
    try {
      const offer = await entry.pc.createOffer({ offerToReceiveAudio: true });
      await entry.pc.setLocalDescription(offer);
      this.sendSignal({
        type: 'voice_signal',
        targetId: peerId,
        signal: { type: 'offer', sdp: entry.pc.localDescription },
      });
    } catch {}
  }

  createPeerConnection(peerId) {
    if (this.peers.has(peerId)) {
      this.closePeer(peerId);
    }

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const entry = {
      pc,
      audioEl: null,
      pendingIce: [],
      analyser: null,
      dataArr: null,
    };
    this.peers.set(peerId, entry);

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    pc.onicecandidate = (e) => {
      if (e.candidate && this.joined) {
        this.sendSignal({
          type: 'voice_signal',
          targetId: peerId,
          signal: { type: 'ice', candidate: e.candidate },
        });
      }
    };

    pc.ontrack = (e) => {
      const stream = e.streams[0] || new MediaStream([e.track]);
      if (!entry.audioEl) {
        const audio = document.createElement('audio');
        audio.autoplay = true;
        audio.playsInline = true;
        audio.muted = this.deafened;
        audio.style.display = 'none';
        document.body.appendChild(audio);
        entry.audioEl = audio;
      }
      entry.audioEl.srcObject = stream;
      entry.audioEl.play().catch(() => {});
      this.setupRemoteVAD(entry, stream);
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.closePeer(peerId);
        this.emitStatus();
      }
    };

    return entry;
  }

  closePeer(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    try {
      entry.pc.close();
    } catch {}
    if (entry.audioEl) {
      entry.audioEl.srcObject = null;
      entry.audioEl.remove();
    }
    this.peers.delete(peerId);
    if (this.speakingMap.get(peerId)) {
      this.speakingMap.set(peerId, false);
      this.onSpeakingChange?.(peerId, false);
    }
  }

  // ---------- Voice Activity Detection (Speaking Glow) ----------
  ensureAudioContext() {
    if (!this.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) this.audioCtx = new Ctx();
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  setupLocalVAD() {
    const ctx = this.ensureAudioContext();
    if (!ctx || !this.localStream) return;
    try {
      const src = ctx.createMediaStreamSource(this.localStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      this.localAnalyser = analyser;
      this.localDataArr = new Uint8Array(analyser.frequencyBinCount);
    } catch {}
  }

  setupRemoteVAD(entry, stream) {
    const ctx = this.ensureAudioContext();
    if (!ctx) return;
    try {
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      entry.analyser = analyser;
      entry.dataArr = new Uint8Array(analyser.frequencyBinCount);
    } catch {}
  }

  computeRms(analyser, buf) {
    if (!analyser || !buf) return 0;
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const norm = (buf[i] - 128) / 128;
      sum += norm * norm;
    }
    return Math.sqrt(sum / buf.length);
  }

  startVADLoop() {
    this.stopVADLoop();
    this.vadTimer = setInterval(() => {
      if (!this.joined) return;
      const myId = this.getMyPlayerId?.();
      if (myId && this.localAnalyser) {
        const speaking = !this.muted && this.computeRms(this.localAnalyser, this.localDataArr) > 0.035;
        if (this.speakingMap.get(myId) !== speaking) {
          this.speakingMap.set(myId, speaking);
          this.onSpeakingChange?.(myId, speaking);
        }
      }
      for (const [peerId, entry] of this.peers.entries()) {
        if (!entry.analyser) continue;
        const speaking = !this.deafened && this.computeRms(entry.analyser, entry.dataArr) > 0.03;
        if (this.speakingMap.get(peerId) !== speaking) {
          this.speakingMap.set(peerId, speaking);
          this.onSpeakingChange?.(peerId, speaking);
        }
      }
    }, 90);
  }

  stopVADLoop() {
    if (this.vadTimer) {
      clearInterval(this.vadTimer);
      this.vadTimer = null;
    }
  }
}
