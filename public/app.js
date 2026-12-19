import {
  createCardBackElement,
  createCardElement,
  createFlipCardElement,
  formatCardName,
} from './cards.js';
import { soundFX } from './sound.js';
import { VoiceManager } from './voice.js';
import { adManager } from './ads.js';

// =========================================================================
// CONSTANTS & PROFILE / PER-DEVICE UNIQUE SESSION IDENTITY
// =========================================================================
const AVATARS = ['😎', '🦊', '🐼', '🔥', '👑', '🦄', '🐱', '🚀', '🌟', '🎮', '🦁', '🐸'];
const COLOR_HEX = {
  red: '#ff4038',
  blue: '#2c88ff',
  green: '#3ed44b',
  yellow: '#ffd426',
};
const COLOR_SORT_ORDER = { red: 0, yellow: 1, green: 2, blue: 3, wild: 4 };
const VALUE_SORT_ORDER = {
  '0': 0, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
  skip: 10, reverse: 11, draw2: 12, wild: 13, wild4: 14,
};

function randomShortTag() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

// Each new device / browser tab gets its own unique sessionId (stored in sessionStorage so
// page refresh keeps your seat, while opening the invite link on a new device or new tab
// ALWAYS creates a brand-new unique player ID!)
function getOrCreateDeviceSession() {
  let sessionId = sessionStorage.getItem('uno_tab_session_id');
  let previewTag = sessionStorage.getItem('uno_tab_preview_tag');
  if (!sessionId) {
    const rand =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
        : Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionId = 'dev_' + rand;
    previewTag = randomShortTag();
    sessionStorage.setItem('uno_tab_session_id', sessionId);
    sessionStorage.setItem('uno_tab_preview_tag', previewTag);
  }
  return { sessionId, previewTag: previewTag || randomShortTag() };
}

const deviceSession = getOrCreateDeviceSession();

// =========================================================================
// CLIENT STATE
// =========================================================================
const appState = {
  ws: null,
  wsConnected: false,
  reconnectAttempts: 0,
  reconnectTimer: null,

  sessionId: deviceSession.sessionId,
  playerTag: deviceSession.previewTag,
  playerId: null,
  roomCode: null,
  inviteRoomCode: null,

  preferredName: '',
  avatar: AVATARS[Math.floor(Math.random() * AVATARS.length)],

  game: null,
  lastProcessedSeq: 0,
  wasMyTurn: false,
  isAnimatingDeal: false,
  dealRevealCount: 999,
  handSorted: false,

  pendingWildCardId: null,
  pendingWildRect: null,
  lastClickedCardRect: null,
  unreadChat: 0,
  chatOpen: false,

  turnDurationMs: 10000,
  turnGraceUntilPerf: 0,
  turnDeadlinePerf: 0,
  turnActorId: null,
  lastWarnSecond: null,
  wasMyAutoPlay: false,

  autoStartDeadlinePerf: 0,
  autoStartReason: null,
  lastAutoStartWarnSec: null,
  browseOpen: false,
};

try {
  const savedName = localStorage.getItem('uno_preferred_name');
  const savedAvatar = localStorage.getItem('uno_preferred_avatar');
  if (savedName) appState.preferredName = savedName;
  if (savedAvatar && AVATARS.includes(savedAvatar)) appState.avatar = savedAvatar;
} catch {}

// =========================================================================
// DOM REFERENCES
// =========================================================================
const $ = (id) => document.getElementById(id);

const screens = {
  home: $('screen-home'),
  lobby: $('screen-lobby'),
  game: $('screen-game'),
};

const fxLayer = $('fx-layer');
const toastContainer = $('toast-container');

// =========================================================================
// MOBILE DEFAULT HORIZONTAL AUTO-LANDSCAPE ENGINE
// =========================================================================
function isAutoLandscapeActive() {
  return document.body.classList.contains('mobile-auto-landscape');
}

function getStageSize() {
  const stage = $('app-stage');
  return {
    w: stage ? stage.clientWidth || window.innerWidth : window.innerWidth,
    h: stage ? stage.clientHeight || window.innerHeight : window.innerHeight,
  };
}

function viewportToStage(clientX, clientY) {
  if (!isAutoLandscapeActive()) {
    return { x: clientX, y: clientY };
  }
  // Exact inverse of #app-stage { left: 100vw; top: 0; transform-origin: top left; transform: rotate(90deg); }
  return {
    x: clientY,
    y: window.innerWidth - clientX,
  };
}

let userChoseCssLandscapeFallback = false;

function syncMobileLandscapeMode(force = false) {
  const activeTag = document.activeElement?.tagName;
  if (!force && (activeTag === 'INPUT' || activeTag === 'TEXTAREA')) {
    // Prevent mobile on-screen keyboard resize from flipping horizontal mode while typing
    return;
  }

  const isTouchDevice =
    window.matchMedia('(pointer: coarse)').matches ||
    ('ontouchstart' in window && navigator.maxTouchPoints > 0);
  const isPortrait = window.innerHeight > window.innerWidth;
  const isPhoneWidth = window.innerWidth <= 520;
  const isMobileOrTablet = Math.min(window.innerWidth, window.innerHeight) <= 900;
  const isPortraitMobile = isPortrait && (isPhoneWidth || (isTouchDevice && isMobileOrTablet));

  const gate = $('mobile-landscape-gate');

  if (!isPortraitMobile) {
    // Phone is natively horizontal (or PC widescreen) -> true OS landscape with horizontal keyboard!
    userChoseCssLandscapeFallback = false;
    gate?.classList.add('hidden');
    document.body.classList.remove('mobile-auto-landscape');
  } else if (userChoseCssLandscapeFallback) {
    // User explicitly chose fallback without physically rotating
    gate?.classList.add('hidden');
    document.body.classList.add('mobile-auto-landscape');
  } else if (isTouchDevice) {
    // Portrait touch phone: show 1-tap True OS Horizontal Lock gate (so OS + keyboard BOTH become horizontal!)
    gate?.classList.remove('hidden');
    document.body.classList.add('mobile-auto-landscape');
  } else {
    // Narrow non-touch preview (e.g. mobile width test) -> direct auto-landscape
    gate?.classList.add('hidden');
    document.body.classList.add('mobile-auto-landscape');
  }

  if (typeof celebration !== 'undefined') {
    celebration.resize();
  }
}

function syncMobileKeyboardState() {
  if (!window.visualViewport) return;
  const vv = window.visualViewport;
  const activeTag = document.activeElement?.tagName;
  const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA';
  const heightShrunk = vv.height < window.innerHeight * 0.75 || vv.height < 280;
  document.body.classList.toggle('kb-open', isTyping && heightShrunk);
}

// =========================================================================
// CONFETTI & FIREWORKS ENGINE (FULL VICTORY CELEBRATION)
// =========================================================================
class CelebrationCanvas {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.particles = [];
    this.running = false;
    this.rafId = null;
    this.burstTimers = [];
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const { w, h } = getStageSize();
    this.canvas.width = w;
    this.canvas.height = h;
  }

  stop() {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    for (const t of this.burstTimers) clearTimeout(t);
    this.burstTimers = [];
    this.particles = [];
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  startVictoryShow() {
    this.stop();
    this.running = true;
    const w = this.canvas.width;
    const h = this.canvas.height;

    // Immediate confetti cannons from left & right + center firework
    this.spawnConfettiCannon(0, h * 0.72, 1, 70);
    this.spawnConfettiCannon(w, h * 0.72, -1, 70);
    this.spawnFirework(w * 0.5, h * 0.28, 65);

    const schedule = [
      { ms: 380, fn: () => this.spawnFirework(w * 0.26, h * 0.26, 55) },
      { ms: 720, fn: () => this.spawnFirework(w * 0.74, h * 0.25, 55) },
      { ms: 1150, fn: () => this.spawnConfettiRain(85) },
      { ms: 1450, fn: () => this.spawnFirework(w * 0.5, h * 0.22, 70) },
      { ms: 2100, fn: () => this.spawnFirework(w * 0.32, h * 0.34, 48) },
      { ms: 2500, fn: () => this.spawnFirework(w * 0.68, h * 0.32, 48) },
    ];
    for (const item of schedule) {
      this.burstTimers.push(setTimeout(item.fn, item.ms));
    }

    this.loop();
  }

  spawnConfettiCannon(originX, originY, dirX, count) {
    const colors = ['#ff3b30', '#ffd426', '#2ea42f', '#1b85ff', '#ffffff', '#ff7b00'];
    for (let i = 0; i < count; i++) {
      const angle = (dirX > 0 ? -0.35 : Math.PI + 0.35) + (Math.random() - 0.5) * 0.9;
      const speed = 9 + Math.random() * 14;
      this.particles.push({
        kind: 'confetti',
        x: originX,
        y: originY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 6,
        size: 6 + Math.random() * 7,
        color: colors[Math.floor(Math.random() * colors.length)],
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.26,
        alpha: 1,
        gravity: 0.24,
        drag: 0.985,
        life: 160 + Math.random() * 90,
      });
    }
  }

  spawnConfettiRain(count) {
    const colors = ['#ff3b30', '#ffd426', '#2ea42f', '#1b85ff', '#ff9900', '#ffffff'];
    for (let i = 0; i < count; i++) {
      this.particles.push({
        kind: 'confetti',
        x: Math.random() * this.canvas.width,
        y: -20 - Math.random() * 160,
        vx: (Math.random() - 0.5) * 3,
        vy: 2 + Math.random() * 4.5,
        size: 6 + Math.random() * 7,
        color: colors[Math.floor(Math.random() * colors.length)],
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.22,
        alpha: 1,
        gravity: 0.05,
        drag: 0.992,
        life: 210 + Math.random() * 90,
      });
    }
  }

  spawnFirework(cx, cy, count) {
    const palettes = [
      ['#ffd426', '#ff9500', '#ffffff'],
      ['#ff3b30', '#ff8078', '#ffd426'],
      ['#1b85ff', '#7ac2ff', '#ffffff'],
      ['#34d058', '#9effa9', '#ffd426'],
    ];
    const pal = palettes[Math.floor(Math.random() * palettes.length)];
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.14;
      const speed = 2.5 + Math.random() * 7.8;
      this.particles.push({
        kind: 'spark',
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 2.5 + Math.random() * 2.8,
        color: pal[Math.floor(Math.random() * pal.length)],
        alpha: 1,
        gravity: 0.08,
        drag: 0.96,
        life: 55 + Math.random() * 35,
      });
    }
  }

  loop() {
    if (!this.running) return;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.vx *= p.drag;
      p.vy = p.vy * p.drag + p.gravity;
      p.x += p.vx;
      p.y += p.vy;
      p.life -= 1;

      if (p.life < 28) {
        p.alpha = Math.max(0, p.life / 28);
      }
      if (p.life <= 0 || p.y > this.canvas.height + 60) {
        this.particles.splice(i, 1);
        continue;
      }

      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color;
      if (p.kind === 'confetti') {
        p.rot += p.vrot;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillRect(-p.size * 0.5, -p.size * 0.3, p.size, p.size * 0.6);
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    if (this.particles.length > 0 || this.burstTimers.length > 0) {
      this.rafId = requestAnimationFrame(() => this.loop());
    } else {
      this.running = false;
    }
  }
}

const celebration = new CelebrationCanvas($('confetti-canvas'));

// =========================================================================
// UTILITIES & TOASTS
// =========================================================================
function showToast(message, variant = 'info', duration = 3000) {
  const el = document.createElement('div');
  el.className = `toast toast-${variant}`;
  el.textContent = message;
  toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-10px)';
    el.style.transition = 'opacity 0.25s, transform 0.25s';
    setTimeout(() => el.remove(), 260);
  }, duration);
}

function switchScreen(name) {
  Object.entries(screens).forEach(([key, el]) => {
    el.classList.toggle('active', key === name);
  });
}

function getShareableUrl(roomCode) {
  const url = new URL(window.location.href);
  url.pathname = '/';
  url.search = roomCode ? `?room=${encodeURIComponent(roomCode)}` : '';
  url.hash = '';
  return url.toString();
}

function syncUrlWithRoom(roomCode) {
  try {
    const nextUrl = roomCode ? `/?room=${encodeURIComponent(roomCode)}` : '/';
    window.history.replaceState({}, '', nextUrl);
  } catch {}
}

async function copyInviteLink(roomCode) {
  const url = getShareableUrl(roomCode);
  try {
    await navigator.clipboard.writeText(url);
    soundFX.playClick();
    showToast('Invite link copied! Send it to friends to join.', 'success');
  } catch {
    // Fallback copy
    const input = $('lobby-share-url');
    if (input) {
      input.value = url;
      input.select();
      document.execCommand('copy');
      showToast('Invite link copied!', 'success');
    } else {
      showToast(`Share link: ${url}`, 'info', 5000);
    }
  }
}

function updateSoundIcons() {
  const muted = soundFX.muted;

  const homeBtn = $('btn-home-sfx');
  if (homeBtn) {
    homeBtn.textContent = muted ? '🔇 SFX: OFF' : '🔊 SFX: ON';
    homeBtn.classList.toggle('is-muted', muted);
  }

  const lobbyBtn = $('btn-lobby-sound');
  if (lobbyBtn) {
    lobbyBtn.textContent = muted ? '🔇 SFX: OFF' : '🔊 SFX: ON';
    lobbyBtn.classList.toggle('is-muted', muted);
  }

  const hudBtn = $('btn-hud-sound');
  if (hudBtn) {
    hudBtn.innerHTML = muted
      ? '🔇 <span class="hud-btn-label" id="hud-sfx-label">SFX Off</span>'
      : '🔊 <span class="hud-btn-label" id="hud-sfx-label">SFX</span>';
    hudBtn.classList.toggle('is-muted', muted);
  }
}

// =========================================================================
// AVATAR PICKERS & PROFILE MODAL
// =========================================================================
function buildAvatarGrid(containerEl, selectedAvatar, onSelect) {
  containerEl.innerHTML = '';
  for (const emoji of AVATARS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `avatar-option ${emoji === selectedAvatar ? 'selected' : ''}`;
    btn.textContent = emoji;
    btn.setAttribute('aria-label', `Avatar ${emoji}`);
    btn.addEventListener('click', () => {
      soundFX.playClick();
      containerEl.querySelectorAll('.avatar-option').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
      onSelect(emoji);
    });
    containerEl.appendChild(btn);
  }
}

let modalTempAvatar = appState.avatar;

function openProfileModal() {
  const me = appState.game?.players?.find((p) => p.id === appState.playerId);
  const currentName = me?.name || appState.preferredName || '';
  modalTempAvatar = me?.avatar || appState.avatar;

  $('modal-device-id').textContent = `#${me?.tag || appState.playerTag}`;
  $('input-edit-name').value = currentName;
  buildAvatarGrid($('modal-avatar-picker'), modalTempAvatar, (emoji) => {
    modalTempAvatar = emoji;
  });

  $('modal-profile').classList.remove('hidden');
  setTimeout(() => $('input-edit-name').focus(), 40);
}

function closeProfileModal() {
  $('modal-profile').classList.add('hidden');
}

function saveProfileChanges() {
  const newName = $('input-edit-name').value.trim();
  if (!newName) {
    showToast('Please enter a preferred name.', 'error');
    return;
  }
  appState.preferredName = newName;
  appState.avatar = modalTempAvatar;
  try {
    localStorage.setItem('uno_preferred_name', appState.preferredName);
    localStorage.setItem('uno_preferred_avatar', appState.avatar);
  } catch {}

  $('input-player-name').value = appState.preferredName;
  $('selected-avatar-preview').textContent = appState.avatar;

  if (appState.roomCode) {
    sendWS({ type: 'update_profile', name: appState.preferredName, avatar: appState.avatar });
  }
  soundFX.playClick();
  showToast(`Profile updated to ${appState.avatar} ${appState.preferredName}`, 'success');
  closeProfileModal();
}

// =========================================================================
// WEBSOCKET CONNECTION & AUTO-RECONNECT
// =========================================================================
function getWsUrl() {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}`;
}

function connectWS(onOpenCallback = null) {
  if (appState.ws && (appState.ws.readyState === WebSocket.OPEN || appState.ws.readyState === WebSocket.CONNECTING)) {
    if (appState.ws.readyState === WebSocket.OPEN && onOpenCallback) {
      onOpenCallback();
    } else if (onOpenCallback) {
      appState.ws.addEventListener('open', onOpenCallback, { once: true });
    }
    return;
  }

  const ws = new WebSocket(getWsUrl());
  appState.ws = ws;

  ws.addEventListener('open', () => {
    appState.wsConnected = true;
    appState.reconnectAttempts = 0;

    // Auto-rejoin room if reconnecting after a dropped mobile connection
    if (appState.roomCode && !onOpenCallback) {
      sendWS({
        type: 'join_room',
        roomCode: appState.roomCode,
        name: appState.preferredName,
        avatar: appState.avatar,
        sessionId: appState.sessionId,
      });
    }
    if (onOpenCallback) onOpenCallback();
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    handleServerMessage(msg);
  });

  ws.addEventListener('close', () => {
    appState.wsConnected = false;
    if (appState.roomCode) {
      const backoff = Math.min(4000, 700 * Math.pow(1.4, appState.reconnectAttempts));
      appState.reconnectAttempts += 1;
      clearTimeout(appState.reconnectTimer);
      appState.reconnectTimer = setTimeout(() => {
        if (appState.roomCode) connectWS();
      }, backoff);
    }
  });
}

function sendWS(payload) {
  if (appState.ws && appState.ws.readyState === WebSocket.OPEN) {
    appState.ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

// =========================================================================
// LIVE VOICE CHAT CONTROLLER (PC & MOBILE, OPEN MIC + PUSH-TO-TALK)
// =========================================================================
const activeSpeakers = new Set();

function applySpeakingDomState(playerId, isSpeaking) {
  if (isSpeaking) activeSpeakers.add(playerId);
  else activeSpeakers.delete(playerId);

  if (playerId === appState.playerId) {
    $('my-seat-anchor')?.classList.toggle('is-speaking', isSpeaking);
    $('btn-hud-voice')?.classList.toggle('voice-transmitting', isSpeaking);
    $('btn-lobby-voice')?.classList.toggle('voice-transmitting', isSpeaking);
  }
  document
    .querySelectorAll(`[data-player-id="${CSS.escape(playerId)}"]`)
    .forEach((el) => el.classList.toggle('is-speaking', isSpeaking));
}

function updateVoiceUI(status) {
  const { joined, muted, deafened, pttMode, pttActive } = status;

  // Lobby voice controls
  const lobbyVoiceBtn = $('btn-lobby-voice');
  const lobbyMicBtn = $('btn-lobby-mic');
  if (lobbyVoiceBtn) {
    lobbyVoiceBtn.classList.toggle('voice-live', joined);
    $('lobby-voice-label').textContent = joined ? 'Leave Voice' : 'Join Voice';
  }
  if (lobbyMicBtn) {
    lobbyMicBtn.classList.toggle('hidden', !joined);
    lobbyMicBtn.textContent = muted ? '🔇' : '🎤';
    lobbyMicBtn.classList.toggle('is-muted', muted);
  }

  // Game HUD voice controls
  const hudVoiceBtn = $('btn-hud-voice');
  const hudMicBtn = $('btn-hud-mic');
  const hudPttBtn = $('btn-hud-ptt-mode');
  const hudDeafenBtn = $('btn-hud-deafen');
  const holdTalkBtn = $('btn-hold-talk');

  if (hudVoiceBtn) {
    hudVoiceBtn.classList.toggle('voice-live', joined);
    $('hud-voice-label').textContent = joined ? 'Live' : 'Voice';
  }
  if (hudMicBtn) {
    hudMicBtn.classList.toggle('hidden', !joined);
    hudMicBtn.textContent = muted ? '🔇' : '🎤';
    hudMicBtn.classList.toggle('is-muted', muted);
  }
  if (hudPttBtn) {
    hudPttBtn.classList.toggle('hidden', !joined);
    hudPttBtn.classList.toggle('ptt-on', pttMode);
  }
  if (hudDeafenBtn) {
    hudDeafenBtn.classList.remove('hidden');
    hudDeafenBtn.textContent = deafened ? '🔕' : '🎧';
    hudDeafenBtn.classList.toggle('is-muted', deafened);
  }
  if (holdTalkBtn) {
    holdTalkBtn.classList.toggle('hidden', !(joined && pttMode));
    holdTalkBtn.classList.toggle('talking', pttActive);
    holdTalkBtn.textContent = pttActive ? '🟢 TALKING...' : '🎙️ Hold to Talk';
  }
}

const voice = new VoiceManager({
  sendSignal: (payload) => sendWS(payload),
  getMyPlayerId: () => appState.playerId,
  onStateChange: (status) => updateVoiceUI(status),
  onSpeakingChange: (pid, speaking) => applySpeakingDomState(pid, speaking),
  onToast: (msg, variant, dur) => showToast(msg, variant, dur),
});

// =========================================================================
// HANDLE SERVER MESSAGES
// =========================================================================
function handleServerMessage(msg) {
  switch (msg.type) {
    case 'error':
      showToast(msg.message || 'Action failed.', 'error');
      break;

    case 'kicked':
      showToast(msg.message || 'Removed from room.', 'error', 4200);
      resetToHome();
      break;

    case 'joined':
      appState.roomCode = msg.roomCode;
      appState.playerId = msg.playerId;
      appState.playerTag = msg.playerTag || appState.playerTag;
      appState.sessionId = msg.sessionId || appState.sessionId;
      sessionStorage.setItem('uno_tab_session_id', appState.sessionId);
      sessionStorage.setItem('uno_tab_preview_tag', appState.playerTag);
      syncUrlWithRoom(msg.roomCode);
      renderChatHistory(msg.chat || []);
      if (msg.reconnected) {
        showToast('Reconnected to your seat!', 'success');
      }
      break;

    case 'state':
      onGameStateReceived(msg.state);
      break;

    case 'reaction':
      showPlayerReaction(msg.playerId, msg.emoji);
      break;

    case 'chat':
      appendChatEntry(msg.entry);
      break;

    case 'voice_peers':
      voice.handleVoicePeers(msg.peers);
      break;

    case 'voice_peer_joined':
      voice.handlePeerJoined(msg.playerId);
      if (msg.name && msg.playerId !== appState.playerId) {
        showToast(`🎙️ ${msg.name} joined voice chat`, 'info', 2200);
      }
      break;

    case 'voice_peer_left':
      voice.handlePeerLeft(msg.playerId);
      break;

    case 'voice_signal':
      voice.handleSignal(msg.fromId, msg.signal);
      break;

    case 'voice_audio':
      voice.handleVoiceAudio(msg.fromId, msg.data, msg.sr);
      break;
  }
}

function resetToHome() {
  voice.leave(true);
  voice.clearRemoteSpeakers();
  celebration.stop();
  clearFxLayer();
  appState.roomCode = null;
  appState.playerId = null;
  appState.game = null;
  appState.lastProcessedSeq = 0;
  appState.isAnimatingDeal = false;
  appState.turnDeadlinePerf = 0;
  appState.turnGraceUntilPerf = 0;
  appState.turnActorId = null;
  appState.lastWarnSecond = null;
  appState.wasMyAutoPlay = false;
  $('turn-countdown-overlay')?.classList.add('hidden');
  $('autoplay-banner')?.classList.add('hidden');
  $('pause-overlay')?.classList.add('hidden');
  $('turn-timer-wrap')?.classList.add('hidden');
  $('modal-victory').classList.add('hidden');
  $('modal-wild').classList.add('hidden');
  $('modal-swap').classList.add('hidden');
  $('modal-exit')?.classList.add('hidden');
  $('modal-browse')?.classList.add('hidden');
  $('lobby-automatch-banner')?.classList.add('hidden');
  appState.browseOpen = false;
  appState.autoStartDeadlinePerf = 0;
  appState.autoStartReason = null;
  $('chat-drawer').classList.add('hidden');
  appState.chatOpen = false;
  syncUrlWithRoom(null);
  switchScreen('home');
}

// =========================================================================
// MAIN STATE RENDERING & CHOREOGRAPHY DISPATCH
// =========================================================================
function onGameStateReceived(nextState) {
  const prevState = appState.game;
  appState.game = nextState;

  if (nextState.status === 'lobby') {
    adManager.notifyGameplayStop();
    celebration.stop();
    $('modal-victory').classList.add('hidden');
    $('modal-wild').classList.add('hidden');
    $('modal-swap').classList.add('hidden');
    switchScreen('lobby');
    renderLobby(nextState);
    return;
  }

  // Active game or finished round
  switchScreen('game');

  const action = nextState.lastAction;
  const isNewAction = action && action.seq !== appState.lastProcessedSeq;

  if (isNewAction && action.type === 'round_start') {
    appState.lastProcessedSeq = action.seq;
    adManager.notifyGameplayStart();
    celebration.stop();
    $('modal-victory').classList.add('hidden');
    runFullShuffleAndDealChoreography(nextState);
    return;
  }

  renderGameTable(nextState);

  if (isNewAction) {
    appState.lastProcessedSeq = action.seq;
    triggerActionAnimations(action, prevState, nextState);
  }

  // Turn chime when it becomes your turn
  const isNowMyTurn =
    nextState.status === 'playing' &&
    nextState.currentTurnPlayerId === appState.playerId &&
    !appState.isAnimatingDeal;
  if (isNowMyTurn && !appState.wasMyTurn) {
    soundFX.playTurnPing();
  }
  appState.wasMyTurn = isNowMyTurn;

  // Handle pending 7-swap chooser modal
  if (nextState.status === 'playing' && nextState.pendingSwapPlayerId === appState.playerId) {
    openSwapModal(nextState);
  } else {
    $('modal-swap').classList.add('hidden');
  }
}

// =========================================================================
// RENDER LOBBY (2 TO 8 SEATS + SHARE LINK + RULES)
// =========================================================================
function renderLobby(state) {
  $('modal-browse')?.classList.add('hidden');
  appState.browseOpen = false;
  const isHost = state.hostId === appState.playerId;
  const shareUrl = getShareableUrl(state.roomCode);
  const maxSeats = state.maxPlayers || 8;

  $('lobby-share-url').value = shareUrl;
  $('lobby-room-code').textContent = state.roomCode;
  $('lobby-player-count').textContent = `${state.players.length} / ${maxSeats}`;

  // Sync Auto-Matchmaking Search & Auto-Start Countdown Banner
  if (state.autoMatch && state.autoStartRemainingMs !== null && state.autoStartRemainingMs !== undefined) {
    appState.autoStartDeadlinePerf = performance.now() + state.autoStartRemainingMs;
    appState.autoStartReason = state.autoStartReason;
    appState.lastAutoStartWarnSec = null;
  } else {
    appState.autoStartDeadlinePerf = 0;
    appState.autoStartReason = null;
  }
  updateAutoMatchBanner();

  if (navigator.share) {
    $('btn-native-share').classList.remove('hidden');
  }

  // Seats Grid (always renders 8 slots so players see 2–8 capacity!)
  const grid = $('lobby-seats-grid');
  grid.innerHTML = '';

  state.players.forEach((p) => {
    const isMe = p.id === appState.playerId;
    const card = document.createElement('div');
    card.className = `seat-card ${isMe ? 'seat-me' : ''} ${activeSpeakers.has(p.id) ? 'is-speaking' : ''}`;
    card.dataset.playerId = p.id;

    const roleBadge = p.isHost
      ? `<span class="badge-host">👑 HOST</span>`
      : p.isBot
      ? `<span class="badge-bot">🤖 AI BOT</span>`
      : `<span>Player</span>`;

    const voiceBadge = p.inVoice
      ? `<span class="voice-status-tag ${p.voiceMuted ? 'muted' : ''}">${p.voiceMuted ? '🔇 Muted' : '🎙️ Voice'}</span>`
      : '';

    const actionHtml = isMe
      ? `<button type="button" class="seat-action-btn" data-edit-self title="Change Preferred Name">✏️</button>`
      : isHost
      ? `<button type="button" class="seat-action-btn seat-remove-btn" data-remove-id="${p.id}" title="Remove from room">✕</button>`
      : '';

    card.innerHTML = `
      <div class="seat-avatar">
        ${p.avatar}
        <span class="seat-online-dot ${p.connected ? '' : 'offline'}"></span>
      </div>
      <div class="seat-info">
        <div class="seat-name-row">
          <span class="seat-name-text">${escapeHtml(p.name)}${isMe ? ' (You)' : ''}</span>
          <span class="speaking-bars" aria-hidden="true"><i></i><i></i><i></i></span>
        </div>
        <div class="seat-sub-row">
          <span class="tag-mini">#${escapeHtml(p.tag || '----')}</span>
          ${roleBadge}
          ${voiceBadge}
          ${p.totalScore > 0 ? `<span>• ${p.totalScore} pts</span>` : ''}
        </div>
      </div>
      ${actionHtml}
    `;

    const editBtn = card.querySelector('[data-edit-self]');
    if (editBtn) editBtn.addEventListener('click', openProfileModal);

    const remBtn = card.querySelector('[data-remove-id]');
    if (remBtn) {
      remBtn.addEventListener('click', () => {
        soundFX.playClick();
        sendWS({ type: 'remove_player', targetId: p.id });
      });
    }

    grid.appendChild(card);
  });

  // Render remaining open seats up to maxSeats
  for (let i = state.players.length; i < maxSeats; i++) {
    const empty = document.createElement('div');
    empty.className = 'seat-card seat-empty';
    empty.textContent = state.isPublic
      ? `Seat ${i + 1} • Open for Online Players`
      : `Seat ${i + 1} • Open via Invite Link`;
    grid.appendChild(empty);
  }

  // Bot button & Rules controls
  const addBotBtn = $('btn-add-bot');
  addBotBtn.classList.toggle('hidden', !isHost);
  addBotBtn.disabled = state.players.length >= maxSeats;

  $('rules-host-note').textContent = isHost ? 'You Control Rules' : 'Host Controls';

  const rulePublic = $('rule-public');
  const ruleAutoMatch = $('rule-automatch');
  if (rulePublic) {
    rulePublic.checked = Boolean(state.isPublic);
    rulePublic.disabled = !isHost;
  }
  if (ruleAutoMatch) {
    ruleAutoMatch.checked = Boolean(state.autoMatch);
    ruleAutoMatch.disabled = !isHost;
  }

  const ruleStacking = $('rule-stacking');
  const ruleDrawUntil = $('rule-draw-until');
  const ruleSevenZero = $('rule-seven-zero');
  ruleStacking.checked = Boolean(state.settings.stacking);
  ruleDrawUntil.checked = Boolean(state.settings.drawUntilPlayable);
  ruleSevenZero.checked = Boolean(state.settings.sevenZero);
  ruleStacking.disabled = !isHost;
  ruleDrawUntil.disabled = !isHost;
  ruleSevenZero.disabled = !isHost;

  $('rule-cards-group')
    .querySelectorAll('.seg-btn')
    .forEach((btn) => {
      const val = Number(btn.dataset.cards);
      btn.classList.toggle('active', val === state.settings.startingCards);
      btn.disabled = !isHost;
    });

  // Start button vs guest waiting banner
  const startBtn = $('btn-start-game');
  const guestWait = $('guest-waiting-banner');
  const hintText = $('start-hint-text');

  if (isHost) {
    startBtn.classList.remove('hidden');
    guestWait.classList.add('hidden');
    startBtn.disabled = state.players.length < 2;
    hintText.textContent =
      state.players.length < 2
        ? 'Invite at least 1 friend via the link above — or add a Smart Bot!'
        : `${state.players.length} players ready! Click to shuffle deck & deal cards.`;
  } else {
    startBtn.classList.add('hidden');
    guestWait.classList.remove('hidden');
    hintText.textContent = 'You can change your preferred name & avatar anytime before or during play!';
  }
}

// =========================================================================
// RENDER GAME TABLE (OPPONENTS RING, PILES, ACTIVE COLOR, HAND, HUD)
// =========================================================================
function getOpponentArcCoords(count) {
  // Wide horizontal stadium oval perimeter coordinates (left%, top%) for 1 to 7 opponents (2–8 players!)
  const layouts = {
    1: [{ x: 50, y: 14 }],
    2: [
      { x: 18, y: 24 },
      { x: 82, y: 24 },
    ],
    3: [
      { x: 11, y: 50 },
      { x: 50, y: 13 },
      { x: 89, y: 50 },
    ],
    4: [
      { x: 11, y: 55 },
      { x: 28, y: 14 },
      { x: 72, y: 14 },
      { x: 89, y: 55 },
    ],
    5: [
      { x: 10, y: 58 },
      { x: 19, y: 18 },
      { x: 50, y: 12 },
      { x: 81, y: 18 },
      { x: 90, y: 58 },
    ],
    6: [
      { x: 10, y: 62 },
      { x: 13, y: 23 },
      { x: 37, y: 12 },
      { x: 63, y: 12 },
      { x: 87, y: 23 },
      { x: 90, y: 62 },
    ],
    7: [
      { x: 10, y: 66 },
      { x: 12, y: 26 },
      { x: 30, y: 12 },
      { x: 50, y: 11 },
      { x: 70, y: 12 },
      { x: 88, y: 26 },
      { x: 90, y: 66 },
    ],
  };
  return layouts[count] || layouts[7];
}

function renderGameTable(state) {
  const meIndex = state.players.findIndex((p) => p.id === appState.playerId);
  const me = meIndex >= 0 ? state.players[meIndex] : null;
  const isMyTurn = state.status === 'playing' && state.currentTurnPlayerId === appState.playerId;

  // HUD
  $('hud-room-code').textContent = state.roomCode;
  $('hud-round-badge').textContent = `Round ${state.roundNumber || 1}`;
  const proofEl = $('hud-shuffle-proof');
  if (proofEl) {
    if (state.shuffleProof) {
      proofEl.textContent = `🔒 Fair #${state.shuffleProof}`;
      proofEl.classList.remove('hidden');
    } else {
      proofEl.classList.add('hidden');
    }
  }
  if (me) {
    $('hud-my-name').textContent = me.name;
    $('my-avatar-badge').textContent = me.avatar;
    $('my-name-badge').textContent = me.name;
    $('my-tag-badge').textContent = `#${me.tag || appState.playerTag}`;
    $('my-cards-score').textContent = `${me.cardCount} card${me.cardCount === 1 ? '' : 's'} • ${me.totalScore} pts`;
    $('my-seat-anchor').classList.toggle('my-turn-glow', isMyTurn);
    $('my-seat-anchor').classList.toggle('is-speaking', activeSpeakers.has(me.id));
    $('my-uno-status-pill').classList.toggle('hidden', !(me.cardCount === 1 && me.calledUno));
  }

  // Active color ambient felt & HUD pill
  const activeColor = state.activeColor || 'red';
  const arena = $('table-arena');
  arena.classList.remove('active-color-red', 'active-color-blue', 'active-color-green', 'active-color-yellow');
  arena.classList.add(`active-color-${activeColor}`);

  const colorPill = $('hud-active-color-pill');
  colorPill.className = `active-color-pill color-${activeColor}`;
  $('hud-active-color-text').textContent = activeColor.toUpperCase();

  // Orbital Direction Ring & Center Direction Emblem
  const dirRing = $('direction-ring');
  dirRing.classList.toggle('dir-cw', state.direction === 1);
  dirRing.classList.toggle('dir-ccw', state.direction === -1);
  const centerDir = $('center-dir-chip');
  if (centerDir) {
    centerDir.classList.toggle('dir-ccw', state.direction === -1);
  }

  // Stack Warning Badge
  const stackBadge = $('stack-badge');
  if (state.pendingDrawCount > 0) {
    stackBadge.classList.remove('hidden');
    $('stack-badge-count').textContent = `+${state.pendingDrawCount}`;
  } else {
    stackBadge.classList.add('hidden');
  }

  // Sync 15-second turn timer (5..1 display), Pause overlay & AFK Auto-Play banner
  const isPaused = Boolean(state.status === 'playing' && state.paused);
  $('pause-overlay')?.classList.toggle('hidden', !isPaused);
  const pauseBtn = $('btn-hud-pause');
  if (pauseBtn) {
    pauseBtn.classList.toggle('is-paused', isPaused);
    pauseBtn.disabled = state.status !== 'playing';
    pauseBtn.innerHTML = isPaused
      ? '▶ <span class="hud-btn-label" id="hud-pause-label">Resume</span>'
      : '⏸ <span class="hud-btn-label" id="hud-pause-label">Pause</span>';
  }
  if (isPaused && $('pause-by-text')) {
    $('pause-by-text').textContent = state.pausedByName
      ? `Paused by ${state.pausedByName} — timers frozen (Voice & Chat stay live!)`
      : 'Match paused — timers frozen (Voice & Chat stay live!)';
  }

  syncTurnTimerFromState(state);

  // Opponents Ring (ordered clockwise starting immediately after viewer!)
  renderOpponentsRing(state, meIndex);

  // Draw Pile
  renderDrawPile(state, isMyTurn);

  // Discard Pile
  if (!appState.isAnimatingDeal) {
    renderDiscardPile(state);
  }

  // Turn Status Banner & Controls
  renderDockControls(state, isMyTurn);

  // Your Interactive Fanned Hand
  renderMyHand(state, isMyTurn);
}

function renderOpponentsRing(state, meIndex) {
  const ring = $('opponents-ring');
  const orderedOpponents = [];
  const total = state.players.length;
  const startIdx = meIndex >= 0 ? meIndex : 0;

  for (let offset = 1; offset < total; offset++) {
    orderedOpponents.push(state.players[(startIdx + offset) % total]);
  }

  ring.dataset.opponents = String(orderedOpponents.length);
  const coords = getOpponentArcCoords(orderedOpponents.length);

  ring.innerHTML = '';
  orderedOpponents.forEach((opp, idx) => {
    const pos = coords[idx] || { x: 50, y: 12 };
    const seat = document.createElement('div');
    seat.className = `opponent-seat ${opp.isCurrentTurn ? 'active-turn' : ''} ${activeSpeakers.has(opp.id) ? 'is-speaking' : ''}`;
    seat.dataset.playerId = opp.id;
    seat.style.left = `${pos.x}%`;
    seat.style.top = `${pos.y}%`;

    const fanCount = Math.min(opp.cardCount, 9);
    let miniCardsHtml = '';
    for (let c = 0; c < fanCount; c++) {
      miniCardsHtml += '<span class="opp-mini-back"></span>';
    }

    const showUnoSafe = opp.cardCount === 1 && opp.calledUno && !opp.isUnoVulnerable;
    const showCatchBtn =
      state.status === 'playing' && opp.isUnoVulnerable && opp.id !== appState.playerId;
    const voiceTag = opp.inVoice
      ? `<span class="voice-status-tag ${opp.voiceMuted ? 'muted' : ''}" title="${opp.voiceMuted ? 'Mic Muted' : 'In Voice Chat'}">${opp.voiceMuted ? '🔇' : '🎙️'}</span>`
      : '';
    const autoTag = opp.autoPlay
      ? `<span class="opp-auto-tag" title="AFK Auto-Play active">🤖 AUTO</span>`
      : '';

    seat.innerHTML = `
      <div class="opp-avatar-wrap">
        ${opp.avatar}
        <span class="seat-online-dot ${opp.connected ? '' : 'offline'}"></span>
      </div>
      <div class="opp-info">
        <div class="opp-name">
          ${escapeHtml(opp.name)}
          ${autoTag}
          ${voiceTag}
          <span class="speaking-bars" aria-hidden="true"><i></i><i></i><i></i></span>
        </div>
        <div class="opp-meta-row">
          <div class="opp-card-fan">${miniCardsHtml}</div>
          <span class="opp-card-count">${opp.cardCount}</span>
        </div>
      </div>
      <span class="opp-timer-chip hidden" data-timer-for="${opp.id}">10s</span>
      ${showUnoSafe ? '<span class="opp-uno-badge">LAST!</span>' : ''}
      ${showCatchBtn ? `<button type="button" class="btn-catch-uno" data-catch-id="${opp.id}">🚨 CATCH! +2</button>` : ''}
    `;

    const catchBtn = seat.querySelector('[data-catch-id]');
    if (catchBtn) {
      catchBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        sendWS({ type: 'catch_uno', targetId: opp.id });
      });
    }

    ring.appendChild(seat);
  });
}

function renderDrawPile(state, isMyTurn) {
  const drawTop = $('draw-pile-top');
  if (!drawTop.hasChildNodes()) {
    drawTop.appendChild(createCardBackElement());
  }

  $('draw-pile-count').textContent = String(state.drawPileCount);

  const btn = $('draw-pile-btn');
  const callout = $('draw-action-callout');
  const canDraw =
    isMyTurn && !state.paused && !state.drawnCardId && !state.pendingSwapPlayerId && !appState.isAnimatingDeal;

  btn.disabled = !canDraw;
  btn.classList.toggle('can-draw', canDraw && state.pendingDrawCount === 0);
  btn.classList.toggle('must-take-penalty', canDraw && state.pendingDrawCount > 0);

  if (canDraw && state.pendingDrawCount > 0) {
    callout.textContent = `TAKE +${state.pendingDrawCount}`;
    callout.classList.remove('hidden');
  } else if (canDraw && state.playableCardIds.length === 0) {
    callout.textContent = 'DRAW CARD';
    callout.classList.remove('hidden');
  } else {
    callout.classList.add('hidden');
  }
}

function renderDiscardPile(state) {
  const pile = $('discard-pile');
  pile.innerHTML = '';

  const cards = state.discardTopCards || [];
  cards.forEach((card, idx) => {
    const cardEl = createCardElement(card);
    // Deterministic slight messy tabletop rotation per card ID
    const hash = card.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
    const angle = idx === cards.length - 1 ? ((hash % 9) - 4) : ((hash % 23) - 11);
    const offsetX = idx === cards.length - 1 ? 0 : ((hash % 7) - 3);
    const offsetY = idx === cards.length - 1 ? 0 : (((hash * 3) % 7) - 3);
    cardEl.style.transform = `translate(${offsetX}px, ${offsetY}px) rotate(${angle}deg)`;
    cardEl.style.zIndex = String(idx + 1);
    pile.appendChild(cardEl);
  });

  const top = cards[cards.length - 1];
  $('discard-caption').textContent = top ? formatCardName(top) : 'Discard';
}

function renderDockControls(state, isMyTurn) {
  const banner = $('turn-banner');
  banner.classList.remove('my-turn', 'penalty-alert');

  if (appState.isAnimatingDeal) {
    banner.textContent = '🎴 Shuffling & Dealing Cards...';
  } else if (state.status === 'finished') {
    const winner = state.players.find((p) => p.id === state.winnerId);
    banner.textContent = `🏆 ${winner ? winner.name : 'Winner'} won the round!`;
    banner.classList.add('my-turn');
  } else if (state.pendingSwapPlayerId) {
    const swapper = state.players.find((p) => p.id === state.pendingSwapPlayerId);
    banner.textContent =
      state.pendingSwapPlayerId === appState.playerId
        ? '🔄 Choose a player to swap hands with!'
        : `🔄 ${swapper?.name || 'Player'} is choosing who to swap hands with...`;
    if (state.pendingSwapPlayerId === appState.playerId) banner.classList.add('my-turn');
  } else if (isMyTurn) {
    if (state.pendingDrawCount > 0) {
      banner.textContent =
        state.playableCardIds.length > 0
          ? `⚡ Stack a +2/+4 card or click Deck to take +${state.pendingDrawCount}!`
          : `💥 No stack card — click Deck to take +${state.pendingDrawCount} cards!`;
      banner.classList.add('penalty-alert');
    } else if (state.drawnCardId) {
      banner.textContent = '✨ Play the highlighted drawn card — or click Pass Turn!';
      banner.classList.add('my-turn');
    } else if (state.playableCardIds.length === 0) {
      banner.textContent = '🃏 No matching card — click the Deck to draw!';
      banner.classList.add('my-turn');
    } else {
      banner.textContent = '🌟 YOUR TURN — Play a glowing card or draw!';
      banner.classList.add('my-turn');
    }
  } else {
    const cur = state.players.find((p) => p.id === state.currentTurnPlayerId);
    banner.textContent = `⏳ ${cur ? `${cur.avatar} ${cur.name}'s turn` : 'Waiting...'}`;
  }

  // UNO Shout button
  const unoBtn = $('btn-uno-shout');
  unoBtn.disabled = !state.canCallUno || appState.isAnimatingDeal;

  // Pass Turn button
  const passBtn = $('btn-pass-turn');
  passBtn.classList.toggle('hidden', !state.canPass || appState.isAnimatingDeal);
}

function renderMyHand(state, isMyTurn) {
  const handEl = $('my-hand');
  handEl.innerHTML = '';

  let cards = [...(state.hand || [])];
  if (appState.handSorted) {
    cards.sort((a, b) => {
      const ca = COLOR_SORT_ORDER[a.color] ?? 9;
      const cb = COLOR_SORT_ORDER[b.color] ?? 9;
      if (ca !== cb) return ca - cb;
      return (VALUE_SORT_ORDER[a.value] ?? 99) - (VALUE_SORT_ORDER[b.value] ?? 99);
    });
  }

  // During dealing animation, reveal cards one-by-one as they land!
  if (appState.isAnimatingDeal) {
    cards = cards.slice(0, appState.dealRevealCount);
  }

  const playableSet = new Set(state.playableCardIds || []);
  const count = cards.length;
  const isCompactMobile =
    isAutoLandscapeActive() || window.innerHeight <= 560 || window.innerWidth <= 920;

  // Generous card spacing on mobile so every card's color & number stays 100% readable & tappable!
  let overlapPx = -14;
  if (isCompactMobile) {
    if (count <= 7) overlapPx = 6;
    else if (count <= 10) overlapPx = 2;
    else overlapPx = -8;
  } else {
    if (count > 16) overlapPx = -42;
    else if (count > 12) overlapPx = -34;
    else if (count > 8) overlapPx = -24;
    else if (count > 5) overlapPx = -14;
    else overlapPx = 4;
  }

  handEl.style.setProperty('--hand-overlap', `${overlapPx}px`);

  const mid = (count - 1) / 2;
  cards.forEach((card, idx) => {
    const isPlayable = isMyTurn && !state.paused && !appState.isAnimatingDeal && playableSet.has(card.id);
    const cardEl = createCardElement(card, { asButton: true });

    // Flat upright cards on mobile for maximum readability; gentle tabletop arc on desktop
    const norm = count > 1 ? (idx - mid) / Math.max(mid, 1) : 0;
    const rot = !isCompactMobile && count <= 14 ? norm * Math.min(9, count * 1.0) : 0;
    const arcY = !isCompactMobile && count <= 14 ? Math.abs(norm) * Math.min(9, count * 1.0) : 0;

    cardEl.style.setProperty('--arc-rot', `${rot.toFixed(2)}deg`);
    cardEl.style.setProperty('--arc-y', `${arcY.toFixed(1)}px`);
    cardEl.style.zIndex = String(idx + 1);

    if (isPlayable) {
      cardEl.classList.add('playable');
      if (state.drawnCardId && state.drawnCardId === card.id) {
        cardEl.classList.add('drawn-highlight');
      }
      cardEl.addEventListener('click', () => onHandCardClicked(card, cardEl));
    } else if (isMyTurn && !appState.isAnimatingDeal) {
      cardEl.classList.add('dimmed');
      cardEl.disabled = true;
    } else {
      cardEl.disabled = true;
    }

    if (appState.isAnimatingDeal && idx === cards.length - 1) {
      cardEl.classList.add('just-dealt');
    }

    handEl.appendChild(cardEl);
  });
}

function onHandCardClicked(card, cardEl) {
  if (!appState.game || appState.isAnimatingDeal) return;
  const rect = cardEl.getBoundingClientRect();

  if (card.color === 'wild') {
    appState.pendingWildCardId = card.id;
    appState.pendingWildRect = rect;
    soundFX.playClick();
    $('modal-wild').classList.remove('hidden');
    return;
  }

  appState.lastClickedCardRect = rect;
  sendWS({ type: 'play_card', cardId: card.id });
}

function confirmWildColor(color) {
  if (!appState.pendingWildCardId) return;
  const cardId = appState.pendingWildCardId;
  appState.lastClickedCardRect = appState.pendingWildRect;
  appState.pendingWildCardId = null;
  appState.pendingWildRect = null;
  $('modal-wild').classList.add('hidden');
  sendWS({ type: 'play_card', cardId, chosenColor: color });
}

// =========================================================================
// FULL ANIMATION CHOREOGRAPHY ENGINE
// =========================================================================
function clearFxLayer() {
  fxLayer.innerHTML = '';
}

function getElementCenter(el) {
  const { w, h } = getStageSize();
  if (!el) return { x: w / 2, y: h / 2 };
  const r = el.getBoundingClientRect();
  const pt = viewportToStage(r.left + r.width / 2, r.top + r.height / 2);
  return { x: pt.x, y: pt.y, rect: r };
}

function getSeatCenter(playerId) {
  const { w, h } = getStageSize();
  if (playerId === appState.playerId) {
    const hand = $('my-hand');
    const r = hand.getBoundingClientRect();
    return viewportToStage(r.left + r.width / 2, r.top + r.height * 0.45);
  }
  const opp = document.querySelector(`.opponent-seat[data-player-id="${CSS.escape(playerId)}"]`);
  if (opp) return getElementCenter(opp);
  return { x: w / 2, y: Math.min(110, h * 0.2) };
}

function spawnBanner(text, variant = '', duration = 1750) {
  // Replace any active banner so rapid announcements never overlap visually
  fxLayer.querySelectorAll('.fx-banner').forEach((existing) => existing.remove());
  const b = document.createElement('div');
  b.className = `fx-banner ${variant ? 'banner-' + variant : ''}`;
  b.textContent = text;
  fxLayer.appendChild(b);
  setTimeout(() => b.remove(), duration);
}

function spawnShockwave(x, y, colorHex, size = 110) {
  const w = document.createElement('div');
  w.className = 'fx-shockwave';
  w.style.left = `${x}px`;
  w.style.top = `${y}px`;
  w.style.width = `${size}px`;
  w.style.height = `${size}px`;
  w.style.setProperty('--wave-color', colorHex);
  fxLayer.appendChild(w);
  setTimeout(() => w.remove(), 700);
}

function spawnColorSurge(x, y, colorName) {
  const surge = document.createElement('div');
  surge.className = 'fx-color-surge';
  surge.style.left = `${x}px`;
  surge.style.top = `${y}px`;
  surge.style.setProperty('--surge-color', COLOR_HEX[colorName] || '#ffd426');
  fxLayer.appendChild(surge);
  setTimeout(() => surge.remove(), 900);
}

function triggerTableShake() {
  const arena = $('table-arena');
  arena.classList.remove('screen-shake');
  void arena.offsetWidth;
  arena.classList.add('screen-shake');
  setTimeout(() => arena.classList.remove('screen-shake'), 460);
}

// Flies a real DOM UNO card (face-up, card-back, or 3D flip) from (fromX,fromY) to (toX,toY)
function animateCardFlight({
  card = null,
  flip = false,
  size = '',
  fromX,
  fromY,
  toX,
  toY,
  duration = 420,
  startScale = 0.72,
  endScale = 1,
  startRot = -14,
  endRot = 0,
  arcLift = 48,
  onDone = null,
}) {
  const el = flip && card
    ? createFlipCardElement(card, { size })
    : card
    ? createCardElement(card, { size })
    : createCardBackElement({ size });

  el.classList.add('fx-card');
  fxLayer.appendChild(el);

  const w = el.offsetWidth || 88;
  const h = el.offsetHeight || 132;

  const startX = fromX - w / 2;
  const startY = fromY - h / 2;
  const endX = toX - w / 2;
  const endY = toY - h / 2;
  const midX = (startX + endX) / 2;
  const midY = Math.min(startY, endY) - arcLift;

  const anim = el.animate(
    [
      {
        transform: `translate3d(${startX}px, ${startY}px, 0) scale(${startScale}) rotate(${startRot}deg)`,
        opacity: 0.95,
      },
      {
        transform: `translate3d(${midX}px, ${midY}px, 0) scale(${(startScale + endScale) / 2 + 0.08}) rotate(${(startRot + endRot) / 2}deg)`,
        opacity: 1,
        offset: 0.52,
      },
      {
        transform: `translate3d(${endX}px, ${endY}px, 0) scale(${endScale}) rotate(${endRot}deg)`,
        opacity: 1,
      },
    ],
    {
      duration,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'forwards',
    }
  );

  if (flip && card) {
    setTimeout(() => el.classList.add('flipped'), Math.floor(duration * 0.28));
  }

  anim.onfinish = () => {
    el.remove();
    if (onDone) onDone();
  };
}

// =========================================================================
// STAGE 1: REALISTIC 4-PHASE CASINO SHUFFLE (CUT -> RIFFLE -> 3D BRIDGE -> OVERHAND CUT -> DEAL -> FLIP)
// =========================================================================
function runFullShuffleAndDealChoreography(state) {
  appState.isAnimatingDeal = true;
  appState.dealRevealCount = 0;

  // Render table shell first with empty discard & hidden hand so exact seat coordinates exist
  renderGameTable(state);
  $('discard-pile').innerHTML = '';

  const stage = document.createElement('div');
  stage.className = 'fx-shuffle-stage';
  const deckBox = document.createElement('div');
  deckBox.className = 'fx-shuffle-deck-box';
  const title = document.createElement('div');
  title.className = 'fx-shuffle-title';
  title.textContent = '🎴 CASINO RIFFLE SHUFFLE...';

  const proofBadge = document.createElement('div');
  proofBadge.className = 'fx-shuffle-proof';
  proofBadge.textContent = state.shuffleProof
    ? `🔒 Fair CSPRNG 7-Pass Shuffle • Seed #${state.shuffleProof}`
    : '🔒 Cryptographically Fair Server Shuffle';

  // 24 cards with organic slight human imperfection offsets
  const riffleCards = [];
  const totalVisual = 24;
  const half = totalVisual / 2;
  const jitters = Array.from({ length: totalVisual }, () => ({
    dx: (Math.random() - 0.5) * 4.5,
    dy: (Math.random() - 0.5) * 2.5,
    rot: (Math.random() - 0.5) * 3.6,
  }));

  for (let i = 0; i < totalVisual; i++) {
    const c = createCardBackElement({ extraClass: 'fx-riffle-card' });
    c.style.transform = `translate3d(${jitters[i].dx * 0.4}px, ${-i * 0.7 - 30}px, 0) scale(1.06)`;
    c.style.opacity = '0';
    c.style.zIndex = String(i + 1);
    deckBox.appendChild(c);
    riffleCards.push(c);
  }
  stage.appendChild(deckBox);
  stage.appendChild(title);
  stage.appendChild(proofBadge);
  fxLayer.appendChild(stage);

  soundFX.playShuffleRiffle();

  // Phase 1A (20ms): Crisp deck drop onto the felt table
  setTimeout(() => {
    riffleCards.forEach((c, idx) => {
      c.style.opacity = '1';
      c.style.transform = `translate3d(${jitters[idx].dx * 0.5}px, ${-idx * 0.65}px, 0) rotate(${jitters[idx].rot * 0.4}deg)`;
    });
  }, 20);

  // Phase 1B (190ms): Natural dealer split into Left & Right packets with 3D thumb-tilt
  setTimeout(() => {
    riffleCards.forEach((c, idx) => {
      const isLeft = idx < half;
      const stackIdx = isLeft ? idx : idx - half;
      const offsetX = isLeft ? -104 + jitters[idx].dx : 104 + jitters[idx].dx;
      const tilt = isLeft ? -13 + jitters[idx].rot * 0.5 : 13 + jitters[idx].rot * 0.5;
      c.style.transform = `translate3d(${offsetX}px, ${-stackIdx * 1.15}px, ${stackIdx * 1.4}px) rotateX(18deg) rotate(${tilt}deg)`;
    });
  }, 190);

  // Phase 2 (420ms - 980ms): Organic thumb-riffle interleaving card-by-card (realistic irregular cadence!)
  setTimeout(() => {
    // Build realistic organic interleave sequence (occasionally 2 cards drop from one side like real hands)
    const order = [];
    let l = 0;
    let r = half;
    while (l < half || r < totalVisual) {
      if (l >= half) order.push(r++);
      else if (r >= totalVisual) order.push(l++);
      else if (Math.random() < 0.52) order.push(l++);
      else order.push(r++);
    }

    let elapsed = 0;
    order.forEach((cardIdx, rank) => {
      const c = riffleCards[cardIdx];
      const isLeft = cardIdx < half;
      elapsed += 17 + Math.floor(Math.random() * 14);
      setTimeout(() => {
        c.style.zIndex = String(30 + rank);
        const overlapX = (isLeft ? -18 : 18) + jitters[cardIdx].dx;
        const rotZ = (isLeft ? -5.5 : 5.5) + jitters[cardIdx].rot * 0.4;
        c.style.transform = `translate3d(${overlapX}px, ${-rank * 0.85}px, ${rank}px) rotateX(12deg) rotate(${rotZ}deg)`;
      }, elapsed);
    });
  }, 420);

  // Phase 3A (1020ms): 3D Casino Waterfall Bridge! Cards arch up in 3D then cascade flat together!
  setTimeout(() => {
    title.textContent = '✨ WATERFALL BRIDGE & CUT...';
    riffleCards.forEach((c, idx) => {
      const isLeft = idx < half;
      const archX = isLeft ? -14 : 14;
      const archRotY = isLeft ? 24 : -24;
      c.style.transition = 'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)';
      c.style.transform = `translate3d(${archX}px, ${-26 - idx * 0.6}px, 34px) rotateX(26deg) rotateY(${archRotY}deg) rotate(${isLeft ? -3 : 3}deg)`;
    });

    // Cascade snap down flat card-by-card (1160ms - 1380ms)
    riffleCards.forEach((c, idx) => {
      setTimeout(() => {
        c.style.transform = `translate3d(${jitters[idx].dx * 0.25}px, ${-idx * 0.55}px, 0px) rotateX(0deg) rotateY(0deg) rotate(${jitters[idx].rot * 0.2}deg)`;
      }, 150 + idx * 10);
    });
  }, 1020);

  // Phase 3B (1460ms): Authentic Casino Overhand Cut + Square-Up Slap
  setTimeout(() => {
    const cutStart = Math.floor(totalVisual * 0.55);
    riffleCards.forEach((c, idx) => {
      if (idx >= cutStart) {
        c.style.zIndex = String(80 + idx);
        c.style.transform = `translate3d(76px, ${-34 - (idx - cutStart) * 0.6}px, 24px) rotate(9deg)`;
      }
    });

    setTimeout(() => {
      riffleCards.forEach((c, idx) => {
        if (idx >= cutStart) {
          c.style.zIndex = String(1 + (idx - cutStart));
        } else {
          c.style.zIndex = String(40 + idx);
        }
        c.style.transform = `translate3d(0px, ${-idx * 0.5}px, 0px) rotate(0deg) scale(1.03)`;
      });
      const { w: sw, h: sh } = getStageSize();
      spawnShockwave(sw / 2, sh / 2, '#ffd426', 135);
    }, 185);
  }, 1450);

  // Phase 4 (1780ms): Crisp Spinning Round-Robin Dealer Pitch + 3D Starter Card Flip!
  setTimeout(() => {
    title.textContent = `🃏 DEALING ${state.settings.startingCards} CARDS EACH...`;
    stage.style.background = 'transparent';
    deckBox.style.transition = 'opacity 0.22s ease';
    deckBox.style.opacity = '0';

    const drawCenter = getElementCenter($('draw-pile-btn'));
    const players = state.players;
    const totalCardsPerPlayer = state.settings.startingCards || 7;
    const visualRounds = Math.min(totalCardsPerPlayer, players.length >= 6 ? 4 : totalCardsPerPlayer);
    const stepMs = Math.max(30, Math.floor(960 / (visualRounds * players.length)));

    let dealIdx = 0;
    let myDealtSoFar = 0;

    for (let r = 0; r < visualRounds; r++) {
      for (const p of players) {
        const delay = dealIdx * stepMs;
        const currentIdx = dealIdx;
        dealIdx += 1;

        setTimeout(() => {
          soundFX.playDealTick(currentIdx);
          const dest = getSeatCenter(p.id);
          const isMe = p.id === appState.playerId;

          animateCardFlight({
            card: null,
            size: isMe ? '' : 'sm',
            fromX: drawCenter.x,
            fromY: drawCenter.y,
            toX: dest.x + (Math.random() - 0.5) * 44,
            toY: dest.y,
            duration: 390,
            startScale: 0.78,
            endScale: isMe ? 0.96 : 0.62,
            startRot: -45,
            endRot: 180 + (Math.random() - 0.5) * 20,
            arcLift: 38,
            onDone: () => {
              if (isMe && appState.isAnimatingDeal) {
                myDealtSoFar += Math.ceil(totalCardsPerPlayer / visualRounds);
                appState.dealRevealCount = Math.min(totalCardsPerPlayer, myDealtSoFar);
                if (appState.game) {
                  renderMyHand(appState.game, false);
                }
              }
            },
          });
        }, delay);
      }
    }

    const dealDoneMs = dealIdx * stepMs + 320;

    // Dramatic 3D Starter Card Flip onto Discard Pile!
    setTimeout(() => {
      stage.remove();
      const latest = appState.game || state;
      const starter = latest.discardTopCards[latest.discardTopCards.length - 1];
      const discardCenter = getElementCenter($('discard-pile'));
      const freshDrawCenter = getElementCenter($('draw-pile-btn'));

      soundFX.playCardFlip();

      if (starter) {
        animateCardFlight({
          card: starter,
          flip: true,
          fromX: freshDrawCenter.x,
          fromY: freshDrawCenter.y,
          toX: discardCenter.x,
          toY: discardCenter.y,
          duration: 680,
          startScale: 0.96,
          endScale: 1.06,
          startRot: -8,
          endRot: 3,
          arcLift: 74,
          onDone: () => {
            appState.isAnimatingDeal = false;
            appState.dealRevealCount = 999;
            spawnShockwave(discardCenter.x, discardCenter.y, COLOR_HEX[latest.activeColor] || '#ffd426', 135);
            spawnColorSurge(discardCenter.x, discardCenter.y, latest.activeColor);
            renderGameTable(appState.game || latest);

            const firstPlayer = (appState.game || latest).players.find(
              (p) => p.id === (appState.game || latest).currentTurnPlayerId
            );
            spawnBanner(
              firstPlayer?.id === appState.playerId
                ? '🌟 YOUR TURN FIRST!'
                : `🎴 ${firstPlayer?.name || 'Player'} GOES FIRST!`,
              latest.activeColor,
              1200
            );
          },
        });
      } else {
        appState.isAnimatingDeal = false;
        appState.dealRevealCount = 999;
        renderGameTable(appState.game || latest);
      }
    }, dealDoneMs);
  }, 1780);
}

// =========================================================================
// LIVE GAMEPLAY ANIMATIONS (PLAY, DRAW, SKIP, REVERSE, +2/+4, WILD, UNO, WIN)
// =========================================================================
function triggerActionAnimations(action, prevState, nextState) {
  const discardCenter = getElementCenter($('discard-pile'));
  const drawCenter = getElementCenter($('draw-pile-btn'));
  const actorCenter =
    action.actorId === appState.playerId && appState.lastClickedCardRect
      ? viewportToStage(
          appState.lastClickedCardRect.left + appState.lastClickedCardRect.width / 2,
          appState.lastClickedCardRect.top + appState.lastClickedCardRect.height / 2
        )
      : getSeatCenter(action.actorId);

  if (action.actorId === appState.playerId) {
    appState.lastClickedCardRect = null;
  }

  const playTypes = [
    'play',
    'skip',
    'reverse',
    'reverse_skip',
    'draw2',
    'wild',
    'wild4',
    'stack_draw2',
    'stack_wild4',
    'rotate_zero',
    'swap_seven',
    'choose_swap',
    'win',
  ];

  // Fly played card onto discard pile
  if (action.card && playTypes.includes(action.type)) {
    soundFX.playCardPlace();
    animateCardFlight({
      card: action.card,
      fromX: actorCenter.x,
      fromY: actorCenter.y,
      toX: discardCenter.x,
      toY: discardCenter.y,
      duration: 560,
      startScale: action.actorId === appState.playerId ? 1.05 : 0.65,
      endScale: 1,
      startRot: action.actorId === appState.playerId ? -6 : -18,
      endRot: (Math.random() - 0.5) * 10,
      arcLift: 68,
      onDone: () => {
        spawnShockwave(discardCenter.x, discardCenter.y, COLOR_HEX[nextState.activeColor] || '#fff', 95);
      },
    });
  }

  // Specialized dramatic FX per action
  switch (action.type) {
    case 'skip': {
      soundFX.playSkip();
      spawnBanner(`⊘ ${action.targetName || 'Player'} SKIPPED!`, nextState.activeColor);
      if (action.targetId) {
        const tCenter = getSeatCenter(action.targetId);
        const stamp = document.createElement('div');
        stamp.className = 'fx-skip-stamp';
        stamp.style.left = `${tCenter.x}px`;
        stamp.style.top = `${tCenter.y}px`;
        fxLayer.appendChild(stamp);
        setTimeout(() => stamp.remove(), 950);

        const oppSeat = document.querySelector(`.opponent-seat[data-player-id="${CSS.escape(action.targetId)}"]`);
        if (oppSeat) {
          oppSeat.classList.add('seat-skipped');
          setTimeout(() => oppSeat.classList.remove('seat-skipped'), 600);
        }
      }
      break;
    }

    case 'reverse':
    case 'reverse_skip': {
      soundFX.playReverse();
      const ring = $('direction-ring');
      ring.classList.add('reverse-flash');
      setTimeout(() => ring.classList.remove('reverse-flash'), 900);
      spawnBanner(
        action.type === 'reverse_skip' ? '⇄ REVERSE — PLAY AGAIN!' : '⇄ DIRECTION REVERSED!',
        nextState.activeColor
      );
      break;
    }

    case 'draw2':
    case 'wild4': {
      soundFX.playDrawPenalty(action.type === 'wild4' ? 4 : 2);
      triggerTableShake();
      if (action.type === 'wild4') {
        spawnColorSurge(discardCenter.x, discardCenter.y, nextState.activeColor);
        soundFX.playWildSurge();
      }
      const amt = action.count || (action.type === 'wild4' ? 4 : 2);
      spawnBanner(`💥 ${action.targetName || 'Player'} DRAWS +${amt}!`, nextState.activeColor);
      if (action.targetId) {
        animateMultiDrawFlight(drawCenter, action.targetId, amt);
      }
      break;
    }

    case 'stack_draw2':
    case 'stack_wild4': {
      soundFX.playDrawPenalty(action.count || 2);
      triggerTableShake();
      if (action.type === 'stack_wild4') {
        spawnColorSurge(discardCenter.x, discardCenter.y, nextState.activeColor);
        soundFX.playWildSurge();
      }
      spawnBanner(`⚡ STACK +${action.count}!`, nextState.activeColor);
      break;
    }

    case 'wild': {
      soundFX.playWildSurge();
      spawnColorSurge(discardCenter.x, discardCenter.y, nextState.activeColor);
      spawnBanner(`🎨 COLOR → ${(nextState.activeColor || '').toUpperCase()}!`, nextState.activeColor);
      break;
    }

    case 'draw':
    case 'draw_playable':
    case 'draw_penalty': {
      const cnt = action.count || 1;
      if (action.type === 'draw_penalty') {
        soundFX.playDrawPenalty(cnt);
        triggerTableShake();
        spawnBanner(`🃏 ${action.actorName} TOOK +${cnt}!`, 'red');
      } else {
        soundFX.playDraw();
      }
      animateMultiDrawFlight(drawCenter, action.actorId, cnt);
      break;
    }

    case 'uno_call': {
      soundFX.playUnoShout();
      const seat = getSeatCenter(action.actorId);
      spawnShockwave(seat.x, seat.y, '#ffd426', 140);
      spawnBanner(`🔥 ${action.actorName} SHOUTED LAST!!`, 'uno', 1650);
      break;
    }

    case 'uno_caught': {
      soundFX.playCaught();
      triggerTableShake();
      spawnBanner(`🚨 CAUGHT! ${action.targetName} +2 CARDS!`, 'red', 1600);
      if (action.targetId) {
        animateMultiDrawFlight(drawCenter, action.targetId, 2);
      }
      break;
    }

    case 'swap_seven': {
      soundFX.playSwap();
      spawnBanner(`🔄 ${action.actorName} ⇄ ${action.targetName} SWAPPED HANDS!`, nextState.activeColor, 1600);
      if (action.actorId && action.targetId) {
        const aPos = getSeatCenter(action.actorId);
        const bPos = getSeatCenter(action.targetId);
        for (let i = 0; i < 3; i++) {
          setTimeout(() => {
            animateCardFlight({ size: 'sm', fromX: aPos.x, fromY: aPos.y, toX: bPos.x, toY: bPos.y, duration: 420, arcLift: 65 });
            animateCardFlight({ size: 'sm', fromX: bPos.x, fromY: bPos.y, toX: aPos.x, toY: aPos.y, duration: 420, arcLift: -35 });
          }, i * 75);
        }
      }
      break;
    }

    case 'rotate_zero': {
      soundFX.playSwap();
      spawnBanner('🌀 LUCKY 0 — ALL HANDS ROTATED!', nextState.activeColor, 1600);
      const players = nextState.players;
      for (let i = 0; i < players.length; i++) {
        const destIdx = (((i + nextState.direction) % players.length) + players.length) % players.length;
        const from = getSeatCenter(players[i].id);
        const to = getSeatCenter(players[destIdx].id);
        animateCardFlight({ size: 'sm', fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, duration: 480, arcLift: 50 });
      }
      break;
    }

    case 'win': {
      runFullVictoryCelebration(nextState);
      break;
    }
  }
}

function animateMultiDrawFlight(drawCenter, targetPlayerId, count) {
  const dest = getSeatCenter(targetPlayerId);
  const visualCount = Math.min(count, 6);
  for (let i = 0; i < visualCount; i++) {
    setTimeout(() => {
      if (i > 0) soundFX.playDealTick(i);
      animateCardFlight({
        card: null,
        size: targetPlayerId === appState.playerId ? '' : 'sm',
        fromX: drawCenter.x,
        fromY: drawCenter.y,
        toX: dest.x + (i - visualCount / 2) * 14,
        toY: dest.y,
        duration: 480,
        startScale: 0.82,
        endScale: targetPlayerId === appState.playerId ? 0.94 : 0.65,
        startRot: -10,
        endRot: (i - 1) * 7,
        arcLift: 46,
      });
    }, i * 115);
  }
}

// =========================================================================
// FULL WINNING CELEBRATION (FIREWORKS + CONFETTI + CARD REVEAL + SCORE ROLL)
// =========================================================================
function runFullVictoryCelebration(state) {
  const winner = state.players.find((p) => p.id === state.winnerId);
  const discardCenter = getElementCenter($('discard-pile'));

  adManager.notifyGameplayStop();
  if (winner?.id === appState.playerId) {
    adManager.notifyHappyTime();
  }
  soundFX.playVictoryFanfare();
  spawnShockwave(discardCenter.x, discardCenter.y, '#ffd426', 180);
  spawnBanner(`🏆 ${winner ? winner.name.toUpperCase() : 'PLAYER'} WINS!!`, 'uno', 1700);
  celebration.startVictoryShow();

  setTimeout(() => {
    showVictoryModal(state, winner);
  }, 850);
}

function showVictoryModal(state, winner) {
  const isHost = state.hostId === appState.playerId;

  $('victory-winner-avatar').textContent = winner?.avatar || '👑';
  $('victory-winner-name').textContent = `${winner?.name || 'Winner'} Wins Round ${state.roundNumber}!`;

  // Animated rolling point counter (0 -> state.roundPoints)
  const counterEl = $('victory-points-counter');
  const targetPts = state.roundPoints || 0;
  const startTime = performance.now();
  const duration = 950;
  function tickScore(now) {
    const progress = Math.min(1, (now - startTime) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    counterEl.textContent = String(Math.round(targetPts * eased));
    if (progress < 1) requestAnimationFrame(tickScore);
  }
  requestAnimationFrame(tickScore);

  // Revealed Opponents' Remaining Cards
  const revealedContainer = $('victory-revealed-hands');
  revealedContainer.innerHTML = '';
  const losers = state.players.filter((p) => p.id !== state.winnerId && (p.revealedHand?.length || 0) > 0);
  losers.forEach((p) => {
    const pts = p.revealedHand.reduce((sum, c) => {
      if (c.color === 'wild') return sum + 50;
      if (['skip', 'reverse', 'draw2'].includes(c.value)) return sum + 20;
      return sum + (parseInt(c.value, 10) || 0);
    }, 0);

    const row = document.createElement('div');
    row.className = 'revealed-row';
    row.innerHTML = `
      <div class="revealed-row-head">
        <span>${p.avatar} ${escapeHtml(p.name)}'s remaining cards</span>
        <span>+${pts} pts</span>
      </div>
      <div class="revealed-cards-strip"></div>
    `;
    const strip = row.querySelector('.revealed-cards-strip');
    p.revealedHand.slice(0, 12).forEach((c) => {
      strip.appendChild(createCardElement(c, { size: 'xs' }));
    });
    if (p.revealedHand.length > 12) {
      const more = document.createElement('span');
      more.className = 'muted-pill';
      more.textContent = `+${p.revealedHand.length - 12} more`;
      strip.appendChild(more);
    }
    revealedContainer.appendChild(row);
  });

  // Leaderboard sorted by totalScore desc
  const standingsEl = $('victory-standings-list');
  standingsEl.innerHTML = '';
  const sorted = [...state.players].sort((a, b) => (b.totalScore || 0) - (a.totalScore || 0));
  sorted.forEach((p, idx) => {
    const row = document.createElement('div');
    row.className = `standing-row ${idx === 0 ? 'rank-1' : ''}`;
    const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`;
    row.innerHTML = `
      <span>${medal} ${p.avatar} ${escapeHtml(p.name)} <span class="tag-mini">#${escapeHtml(p.tag || '')}</span></span>
      <span class="standing-score">${p.totalScore || 0} pts</span>
    `;
    standingsEl.appendChild(row);
  });

  $('btn-victory-rematch').classList.toggle('hidden', !isHost);
  $('btn-victory-lobby').classList.toggle('hidden', !isHost);
  $('victory-guest-wait').classList.toggle('hidden', isHost);

  $('modal-victory').classList.remove('hidden');
}

// =========================================================================
// 7-SWAP MODAL, REACTIONS & CHAT
// =========================================================================
function openSwapModal(state) {
  const list = $('swap-targets-list');
  list.innerHTML = '';
  state.players
    .filter((p) => p.id !== appState.playerId)
    .forEach((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swap-target-btn';
      btn.innerHTML = `
        <span>${p.avatar} ${escapeHtml(p.name)}</span>
        <span class="count-pill">${p.cardCount} card${p.cardCount === 1 ? '' : 's'}</span>
      `;
      btn.addEventListener('click', () => {
        sendWS({ type: 'choose_swap', targetId: p.id });
        $('modal-swap').classList.add('hidden');
      });
      list.appendChild(btn);
    });
  $('modal-swap').classList.remove('hidden');
}

function showPlayerReaction(playerId, emoji) {
  const bubble = document.createElement('div');
  bubble.className = 'opp-reaction-bubble';
  bubble.textContent = emoji;

  if (playerId === appState.playerId) {
    const anchor = $('my-seat-anchor');
    if (anchor && anchor.offsetParent) {
      anchor.appendChild(bubble);
    } else {
      const pos = getSeatCenter(playerId);
      bubble.style.position = 'absolute';
      bubble.style.left = `${pos.x}px`;
      bubble.style.top = `${pos.y - 40}px`;
      fxLayer.appendChild(bubble);
    }
  } else {
    const seat = document.querySelector(`.opponent-seat[data-player-id="${CSS.escape(playerId)}"]`);
    if (seat) {
      seat.appendChild(bubble);
    }
  }
  setTimeout(() => bubble.remove(), 1950);
}

function renderChatHistory(list) {
  const container = $('chat-messages');
  container.innerHTML = '';
  appState.unreadChat = 0;
  updateUnreadBadge();
  list.forEach((entry) => appendChatEntry(entry, true));
}

function appendChatEntry(entry, silent = false) {
  const container = $('chat-messages');
  const div = document.createElement('div');
  if (entry.system) {
    div.className = 'chat-msg system';
    div.textContent = entry.text;
  } else {
    div.className = 'chat-msg';
    div.innerHTML = `<span class="chat-msg-author">${entry.avatar || ''} ${escapeHtml(entry.name)}:</span>${escapeHtml(entry.text)}`;
  }
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;

  if (!silent && !entry.system && !appState.chatOpen && entry.playerId !== appState.playerId) {
    appState.unreadChat += 1;
    updateUnreadBadge();
  }
}

function updateUnreadBadge() {
  const badge = $('chat-unread-badge');
  badge.textContent = String(appState.unreadChat);
  badge.classList.toggle('hidden', appState.unreadChat === 0);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// =========================================================================
// HOME SCREEN INITIALIZATION & INVITE LINK DETECTION
// =========================================================================
async function detectInviteLink() {
  const params = new URLSearchParams(window.location.search);
  let code = params.get('room');
  if (!code && window.location.pathname.startsWith('/room/')) {
    code = window.location.pathname.slice('/room/'.length).split('/')[0];
  }
  if (!code) return;

  code = code.trim().toUpperCase();
  if (!code) return;

  appState.inviteRoomCode = code;
  $('btn-home-back')?.classList.remove('hidden');
  $('invite-banner').classList.remove('hidden');
  $('home-invite-actions').classList.remove('hidden');
  $('home-default-actions').classList.add('hidden');
  $('invite-room-title').textContent = `Room ${code}`;
  $('invite-room-meta').textContent = 'Checking live room details...';

  try {
    const res = await fetch(`/api/room/${encodeURIComponent(code)}`);
    const data = await res.json();
    if (data.ok && data.room) {
      $('invite-room-title').textContent = `Join ${data.room.hostName}'s LastCard! Table (${code})`;
      $('invite-room-meta').textContent = `${data.room.playerCount} / ${data.room.maxPlayers} players seated • Status: ${
        data.room.status === 'lobby' ? 'Open Lobby' : 'Match In Progress'
      }`;
    } else {
      $('invite-room-title').textContent = `Room ${code} Not Found`;
      $('invite-room-meta').textContent = 'This room may have closed — you can create a new room below.';
    }
  } catch {
    $('invite-room-meta').textContent = 'Ready to join — pick your preferred name & click Join!';
  }
}

function readHomeProfile() {
  const inputName = $('input-player-name').value.trim();
  const finalName = inputName || `Player ${appState.playerTag}`;
  appState.preferredName = finalName;
  try {
    localStorage.setItem('uno_preferred_name', finalName);
    localStorage.setItem('uno_preferred_avatar', appState.avatar);
  } catch {}
  return { name: finalName, avatar: appState.avatar };
}

function initEventListeners() {
  // Home setup
  $('home-device-id').textContent = `#${appState.playerTag}`;
  $('input-player-name').value = appState.preferredName;
  $('selected-avatar-preview').textContent = appState.avatar;

  buildAvatarGrid($('home-avatar-picker'), appState.avatar, (emoji) => {
    appState.avatar = emoji;
    $('selected-avatar-preview').textContent = emoji;
  });

  const triggerQuickPlay = () => {
    soundFX.ensureContext();
    soundFX.playClick();
    $('modal-browse')?.classList.add('hidden');
    appState.browseOpen = false;
    const { name, avatar } = readHomeProfile();
    connectWS(() => {
      sendWS({
        type: 'quick_play',
        name,
        avatar,
        sessionId: appState.sessionId,
        preferredTag: appState.playerTag,
        maxPlayers: 4,
      });
    });
  };

  $('btn-quick-play')?.addEventListener('click', triggerQuickPlay);
  $('btn-browse-quickplay')?.addEventListener('click', triggerQuickPlay);

  $('btn-browse-rooms')?.addEventListener('click', () => {
    soundFX.ensureContext();
    soundFX.playClick();
    appState.browseOpen = true;
    $('modal-browse')?.classList.remove('hidden');
    loadPublicRooms($('input-room-search')?.value || '');
  });

  $('btn-close-browse')?.addEventListener('click', () => {
    soundFX.playClick();
    appState.browseOpen = false;
    $('modal-browse')?.classList.add('hidden');
  });

  $('btn-refresh-browse')?.addEventListener('click', () => {
    soundFX.playClick();
    loadPublicRooms($('input-room-search')?.value || '');
  });

  let searchDebounce = null;
  $('input-room-search')?.addEventListener('input', (e) => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      loadPublicRooms(e.target.value || '');
    }, 180);
  });

  $('btn-automatch-now')?.addEventListener('click', () => {
    soundFX.ensureContext();
    soundFX.playClick();
    sendWS({ type: 'start_now_with_bot' });
  });

  $('btn-create-room').addEventListener('click', () => {
    soundFX.ensureContext();
    soundFX.playClick();
    const { name, avatar } = readHomeProfile();
    connectWS(() => {
      sendWS({ type: 'create_room', name, avatar, sessionId: appState.sessionId, preferredTag: appState.playerTag });
    });
  });

  $('btn-join-invite').addEventListener('click', () => {
    soundFX.ensureContext();
    soundFX.playClick();
    const { name, avatar } = readHomeProfile();
    connectWS(() => {
      sendWS({
        type: 'join_room',
        roomCode: appState.inviteRoomCode,
        name,
        avatar,
        sessionId: appState.sessionId,
        preferredTag: appState.playerTag,
      });
    });
  });

  const switchBackToMainHome = () => {
    soundFX.playClick();
    appState.inviteRoomCode = null;
    $('btn-home-back')?.classList.add('hidden');
    $('invite-banner').classList.add('hidden');
    $('home-invite-actions').classList.add('hidden');
    $('home-default-actions').classList.remove('hidden');
    syncUrlWithRoom(null);
  };
  $('btn-switch-to-create').addEventListener('click', switchBackToMainHome);
  $('btn-home-back')?.addEventListener('click', switchBackToMainHome);

  $('btn-join-code').addEventListener('click', () => {
    const code = $('input-room-code').value.trim().toUpperCase();
    if (!code) {
      showToast('Enter a room code first.', 'error');
      return;
    }
    soundFX.ensureContext();
    soundFX.playClick();
    const { name, avatar } = readHomeProfile();
    connectWS(() => {
      sendWS({ type: 'join_room', roomCode: code, name, avatar, sessionId: appState.sessionId, preferredTag: appState.playerTag });
    });
  });

  $('input-room-code').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btn-join-code').click();
  });

  // Lobby actions
  $('btn-copy-link').addEventListener('click', () => copyInviteLink(appState.roomCode));
  $('btn-hud-copy-link').addEventListener('click', () => copyInviteLink(appState.roomCode));

  $('btn-native-share').addEventListener('click', async () => {
    if (!navigator.share) return;
    try {
      await navigator.share({
        title: 'Join my LastCard! Online game!',
        text: `Tap this link to join my LastCard! table (Room ${appState.roomCode})!`,
        url: getShareableUrl(appState.roomCode),
      });
    } catch {}
  });

  $('btn-add-bot').addEventListener('click', () => {
    soundFX.playClick();
    sendWS({ type: 'add_bot' });
  });

  $('btn-start-game').addEventListener('click', () => {
    soundFX.ensureContext();
    soundFX.playClick();
    sendWS({ type: 'start_game' });
  });

  const leaveToHomeNow = () => {
    soundFX.playClick();
    sendWS({ type: 'leave_room' });
    resetToHome();
  };

  $('btn-lobby-back')?.addEventListener('click', leaveToHomeNow);
  $('btn-lobby-leave').addEventListener('click', leaveToHomeNow);
  $('btn-victory-exit')?.addEventListener('click', leaveToHomeNow);

  // Custom Exit / Back modal during active gameplay (never breaks mobile fullscreen!)
  const openExitModal = (preferBack = false) => {
    soundFX.playClick();
    const isHost = appState.game && appState.game.hostId === appState.playerId;
    const toLobbyBtn = $('btn-exit-to-lobby');
    if (toLobbyBtn) toLobbyBtn.classList.toggle('hidden', !isHost);
    const desc = $('exit-modal-desc');
    if (desc) {
      desc.textContent = isHost
        ? preferBack
          ? 'Return all players to the Lobby, or exit to Home?'
          : 'You are the Host — go back to the Lobby or exit the match?'
        : 'Leave this LastCard! match and return to the Home screen?';
    }
    $('modal-exit')?.classList.remove('hidden');
  };
  const closeExitModal = () => $('modal-exit')?.classList.add('hidden');

  $('btn-hud-back')?.addEventListener('click', () => openExitModal(true));
  $('btn-hud-leave').addEventListener('click', () => openExitModal(false));
  $('btn-close-exit')?.addEventListener('click', closeExitModal);
  $('btn-cancel-exit')?.addEventListener('click', closeExitModal);
  $('btn-exit-to-lobby')?.addEventListener('click', () => {
    soundFX.playClick();
    closeExitModal();
    sendWS({ type: 'return_lobby' });
  });
  $('btn-exit-to-home')?.addEventListener('click', () => {
    closeExitModal();
    leaveToHomeNow();
  });

  // Rules toggles
  const pushSettings = () => {
    soundFX.playClick();
    const activeCardsBtn = $('rule-cards-group').querySelector('.seg-btn.active');
    sendWS({
      type: 'update_settings',
      settings: {
        stacking: $('rule-stacking').checked,
        drawUntilPlayable: $('rule-draw-until').checked,
        sevenZero: $('rule-seven-zero').checked,
        startingCards: Number(activeCardsBtn?.dataset.cards || 7),
      },
    });
  };
  $('rule-stacking').addEventListener('change', pushSettings);
  $('rule-draw-until').addEventListener('change', pushSettings);
  $('rule-seven-zero').addEventListener('change', pushSettings);
  const pushRoomMeta = () => {
    soundFX.playClick();
    sendWS({
      type: 'update_room_meta',
      isPublic: $('rule-public')?.checked,
      autoMatch: $('rule-automatch')?.checked,
    });
  };
  $('rule-public')?.addEventListener('change', pushRoomMeta);
  $('rule-automatch')?.addEventListener('change', pushRoomMeta);
  $('rule-cards-group')
    .querySelectorAll('.seg-btn')
    .forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        $('rule-cards-group').querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        pushSettings();
      });
    });

  // Profile Edit Modal
  $('btn-lobby-edit-profile').addEventListener('click', openProfileModal);
  $('btn-hud-edit-profile').addEventListener('click', openProfileModal);
  $('btn-close-profile').addEventListener('click', closeProfileModal);
  $('btn-cancel-profile').addEventListener('click', closeProfileModal);
  $('btn-save-profile').addEventListener('click', saveProfileChanges);
  $('input-edit-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveProfileChanges();
  });

  // Sound Effects (SFX) On/Off toggles across Home, Lobby & Game HUD
  const toggleSound = () => {
    const muted = soundFX.toggleMute();
    updateSoundIcons();
    if (muted) {
      showToast('🔇 Sound effects turned OFF', 'info', 1800);
    } else {
      soundFX.playClick();
      showToast('🔊 Light sound effects ON', 'success', 1800);
    }
  };
  $('btn-home-sfx')?.addEventListener('click', toggleSound);
  $('btn-lobby-sound').addEventListener('click', toggleSound);
  $('btn-hud-sound').addEventListener('click', toggleSound);
  updateSoundIcons();

  // Voice Chat Controls (Lobby + Game HUD + Mobile Hold-to-Talk + PC Spacebar PTT)
  const toggleVoiceJoin = async () => {
    soundFX.ensureContext();
    soundFX.playClick();
    if (voice.joined) voice.leave();
    else await voice.join();
  };
  $('btn-lobby-voice')?.addEventListener('click', toggleVoiceJoin);
  $('btn-hud-voice')?.addEventListener('click', toggleVoiceJoin);
  $('btn-lobby-mic')?.addEventListener('click', () => voice.toggleMute());
  $('btn-hud-mic')?.addEventListener('click', () => voice.toggleMute());
  $('btn-hud-ptt-mode')?.addEventListener('click', () => voice.togglePttMode());
  $('btn-hud-deafen')?.addEventListener('click', () => voice.toggleDeafen());

  const holdTalkBtn = $('btn-hold-talk');
  if (holdTalkBtn) {
    const startTalk = (e) => {
      e.preventDefault();
      voice.setPttPressed(true);
    };
    const endTalk = (e) => {
      e.preventDefault();
      voice.setPttPressed(false);
    };
    holdTalkBtn.addEventListener('pointerdown', startTalk);
    holdTalkBtn.addEventListener('pointerup', endTalk);
    holdTalkBtn.addEventListener('pointercancel', endTalk);
    holdTalkBtn.addEventListener('pointerleave', endTalk);
  }

  // Fullscreen & True OS Mobile Horizontal Landscape Lock (makes screen + OS keyboard horizontal!)
  async function enterHorizontalFullscreen(fromGate = false) {
    let lockedNativeLandscape = false;
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      } else if (!fromGate && document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
        syncMobileLandscapeMode(true);
        return;
      }
      if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock('landscape');
        lockedNativeLandscape = true;
      }
    } catch {}

    if (fromGate) {
      if (lockedNativeLandscape) {
        $('mobile-landscape-gate')?.classList.add('hidden');
        document.body.classList.remove('mobile-auto-landscape');
        showToast('📱 True Horizontal Mode ON — screen & keyboard are horizontal!', 'success', 2600);
      } else {
        // iOS Safari or browser without JS orientation.lock -> keep CSS horizontal + explain phone tilt for horizontal keyboard
        userChoseCssLandscapeFallback = true;
        syncMobileLandscapeMode(true);
        showToast('💡 Tilt your phone sideways anytime so your keyboard also opens horizontally!', 'info', 3400);
      }
    } else {
      syncMobileLandscapeMode(true);
    }
  }
  $('btn-hud-fullscreen')?.addEventListener('click', () => enterHorizontalFullscreen(false));
  $('btn-enter-os-landscape')?.addEventListener('click', () => {
    soundFX.ensureContext();
    soundFX.playClick();
    enterHorizontalFullscreen(true);
  });
  $('btn-use-css-landscape')?.addEventListener('click', () => {
    soundFX.ensureContext();
    soundFX.playClick();
    userChoseCssLandscapeFallback = true;
    syncMobileLandscapeMode(true);
  });

  // Keep focused mobile text inputs cleanly visible above the horizontal keyboard
  document.addEventListener('focusin', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
      setTimeout(() => {
        syncMobileKeyboardState();
        try {
          e.target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch {}
      }, 220);
    }
  });
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      document.body.classList.remove('kb-open');
      syncMobileLandscapeMode(true);
    }, 150);
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncMobileKeyboardState);
  }

  syncMobileLandscapeMode(true);
  window.addEventListener('resize', () => syncMobileLandscapeMode(false));
  window.addEventListener('orientationchange', () => setTimeout(() => syncMobileLandscapeMode(true), 120));

  // PC Spacebar Push-To-Talk (ignored while typing in an input)
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && voice.joined && voice.pttMode && !e.repeat) {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      voice.setPttPressed(true);
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && voice.joined && voice.pttMode) {
      voice.setPttPressed(false);
    }
  });

  // Game table interactions
  $('draw-pile-btn').addEventListener('click', () => {
    if ($('draw-pile-btn').disabled) return;
    sendWS({ type: 'draw_card' });
  });

  $('btn-uno-shout').addEventListener('click', () => {
    if ($('btn-uno-shout').disabled) return;
    sendWS({ type: 'call_uno' });
  });

  $('btn-pass-turn').addEventListener('click', () => {
    soundFX.playClick();
    sendWS({ type: 'pass_turn' });
  });

  $('btn-resume-manual')?.addEventListener('click', () => {
    soundFX.playClick();
    sendWS({ type: 'resume_manual' });
    showToast('👋 Back in manual control!', 'success', 2000);
  });

  const handlePauseToggle = () => {
    soundFX.playClick();
    sendWS({ type: 'toggle_pause' });
  };
  $('btn-hud-pause')?.addEventListener('click', handlePauseToggle);
  $('btn-resume-pause')?.addEventListener('click', handlePauseToggle);

  $('btn-sort-hand').addEventListener('click', () => {
    soundFX.playClick();
    appState.handSorted = !appState.handSorted;
    $('btn-sort-hand').textContent = appState.handSorted ? '↕ Sorted ✓' : '↕ Sort';
    if (appState.game) {
      const isMyTurn = appState.game.currentTurnPlayerId === appState.playerId;
      renderMyHand(appState.game, isMyTurn);
    }
  });

  // Quick emoji reactions
  document.querySelectorAll('.react-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      soundFX.playClick();
      sendWS({ type: 'reaction', emoji: btn.dataset.emoji });
    });
  });

  // Wild color picker
  document.querySelectorAll('.wild-petal').forEach((petal) => {
    petal.addEventListener('click', () => confirmWildColor(petal.dataset.color));
  });
  $('btn-cancel-wild').addEventListener('click', () => {
    appState.pendingWildCardId = null;
    appState.pendingWildRect = null;
    $('modal-wild').classList.add('hidden');
  });

  // Victory actions (triggers non-intrusive between-round ad break if an ad provider is configured!)
  $('btn-victory-rematch').addEventListener('click', async () => {
    soundFX.playClick();
    celebration.stop();
    $('modal-victory').classList.add('hidden');
    await adManager.requestBetweenRoundAd();
    sendWS({ type: 'play_again' });
  });

  $('btn-victory-lobby').addEventListener('click', () => {
    soundFX.playClick();
    celebration.stop();
    $('modal-victory').classList.add('hidden');
    sendWS({ type: 'return_lobby' });
  });

  // Chat Drawer
  $('btn-hud-chat').addEventListener('click', () => {
    appState.chatOpen = !appState.chatOpen;
    $('chat-drawer').classList.toggle('hidden', !appState.chatOpen);
    if (appState.chatOpen) {
      appState.unreadChat = 0;
      updateUnreadBadge();
      $('chat-input').focus();
    }
  });
  $('btn-close-chat').addEventListener('click', () => {
    appState.chatOpen = false;
    $('chat-drawer').classList.add('hidden');
  });
  $('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('chat-input');
    const text = input.value.trim();
    if (!text) return;
    sendWS({ type: 'chat', text });
    input.value = '';
  });

  // Keyboard shortcuts for Wild color wheel (R/B/G/Y)
  window.addEventListener('keydown', (e) => {
    if ($('modal-wild').classList.contains('hidden')) return;
    const keyMap = { r: 'red', b: 'blue', g: 'green', y: 'yellow', '1': 'red', '2': 'blue', '3': 'yellow', '4': 'green' };
    const col = keyMap[e.key.toLowerCase()];
    if (col) confirmWildColor(col);
    if (e.key === 'Escape') $('btn-cancel-wild').click();
  });
}

// =========================================================================
// 10-SECOND TURN TIMER, 3-2-1 WARNING OVERLAY & AUTO-PLAY TICKER
// =========================================================================
let lastTimerStateRef = null;

function syncTurnTimerFromState(state) {
  const nowPerf = performance.now();
  const isPlaying = state && state.status === 'playing';

  // Auto-Play Banner & gentle notification when Auto-Play kicks in
  const myAuto = Boolean(isPlaying && state.myAutoPlay);
  $('autoplay-banner')?.classList.toggle('hidden', !myAuto);
  if (myAuto && !appState.wasMyAutoPlay) {
    soundFX.playAutoPlayStart();
    showToast('🤖 Auto-Play took over! Tap Resume or play any card to take control.', 'info', 3500);
  }
  appState.wasMyAutoPlay = myAuto;

  // Only re-anchor the local deadline when a fresh server state packet arrives
  if (state === lastTimerStateRef) {
    updateTurnTimerDisplay();
    return;
  }
  lastTimerStateRef = state;

  if (!isPlaying || state.paused || state.turnRemainingMs === null || state.turnRemainingMs === undefined) {
    appState.turnDeadlinePerf = 0;
    appState.turnGraceUntilPerf = 0;
    appState.turnActorId = null;
    appState.lastWarnSecond = null;
    updateTurnTimerDisplay();
    return;
  }

  appState.turnDurationMs = state.turnDurationMs || 15000;
  appState.turnGraceUntilPerf = state.turnGraceMs > 0 ? nowPerf + state.turnGraceMs : 0;
  appState.turnDeadlinePerf = nowPerf + state.turnRemainingMs;

  if (appState.turnActorId !== state.turnActorId) {
    appState.turnActorId = state.turnActorId;
    appState.lastWarnSecond = null;
  }
  updateTurnTimerDisplay();
}

function updateTurnTimerDisplay() {
  const timerWrap = $('turn-timer-wrap');
  const timerFill = $('turn-timer-fill');
  const timerText = $('turn-timer-text');
  const warnOverlay = $('turn-countdown-overlay');
  const warnNum = $('turn-countdown-num');

  // Hide all opponent timer chips first
  document.querySelectorAll('.opp-timer-chip').forEach((el) => el.classList.add('hidden'));

  const state = appState.game;
  if (
    !state ||
    state.status !== 'playing' ||
    state.paused ||
    !appState.turnDeadlinePerf ||
    appState.isAnimatingDeal
  ) {
    timerWrap?.classList.add('hidden');
    warnOverlay?.classList.add('hidden');
    return;
  }

  const nowPerf = performance.now();
  if (appState.turnGraceUntilPerf && nowPerf < appState.turnGraceUntilPerf) {
    timerWrap?.classList.add('hidden');
    warnOverlay?.classList.add('hidden');
    return;
  }

  const remainingMs = Math.max(0, appState.turnDeadlinePerf - nowPerf);
  const secsLeft = Math.ceil(remainingMs / 1000);
  // 15s total timer, but NEVER shown until ONLY the last 5 -> 4 -> 3 -> 2 -> 1 seconds remain!
  const inFinalFive = remainingMs > 0 && secsLeft <= 5 && secsLeft >= 1;
  const pct = Math.max(0, Math.min(100, (remainingMs / 5000) * 100));
  const isMyTurnTimer = appState.turnActorId === appState.playerId && !state.myAutoPlay;

  if (isMyTurnTimer && inFinalFive) {
    timerWrap?.classList.remove('hidden');
    timerWrap?.classList.add('urgent');
    if (timerFill) timerFill.style.width = `${pct.toFixed(1)}%`;
    if (timerText) timerText.textContent = `${secsLeft}s`;

    warnOverlay?.classList.remove('hidden');
    if (appState.lastWarnSecond !== secsLeft) {
      appState.lastWarnSecond = secsLeft;
      if (warnNum) {
        warnNum.textContent = String(secsLeft);
        warnNum.classList.remove('pop-tick');
        void warnNum.offsetWidth;
        warnNum.classList.add('pop-tick');
      }
      soundFX.playCountdownTick(secsLeft);
    }
  } else {
    timerWrap?.classList.add('hidden');
    warnOverlay?.classList.add('hidden');

    // Show subtle 5..1 countdown badge on active human opponent ONLY during their final 5s
    if (appState.turnActorId && inFinalFive) {
      const oppChip = document.querySelector(
        `.opp-timer-chip[data-timer-for="${CSS.escape(appState.turnActorId)}"]`
      );
      if (oppChip) {
        oppChip.textContent = `⏱ ${secsLeft}s`;
        oppChip.classList.remove('hidden');
        oppChip.classList.add('urgent');
      }
    }
  }
}

// =========================================================================
// PUBLIC ONLINE ROOMS SEARCH & LIVE AUTO-MATCH COUNTDOWN
// =========================================================================
async function loadPublicRooms(query = '') {
  const listEl = $('browse-rooms-list');
  const statsEl = $('browse-stats-bar');
  try {
    const res = await fetch(`/api/public-rooms?q=${encodeURIComponent(query.trim())}`);
    const data = await res.json();
    if (!data.ok) return;

    updateHomeOnlinePill(data.onlinePlayers || 0, data.openPublicRooms || 0);

    if (statsEl) {
      statsEl.textContent = `🟢 ${data.onlinePlayers || 0} players online • ${data.openPublicRooms || 0} open public table${
        data.openPublicRooms === 1 ? '' : 's'
      }`;
    }

    if (!listEl) return;
    listEl.innerHTML = '';

    if (!data.rooms || data.rooms.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'browse-empty-box';
      empty.innerHTML = query.trim()
        ? `No public rooms matched "<strong>${escapeHtml(query.trim())}</strong>".<br/>Click <strong>⚡ Auto Match</strong> to start a public table right now!`
        : `No open public tables right now.<br/>Click <strong>⚡ Auto Match</strong> above — anyone online can join you automatically!`;
      listEl.appendChild(empty);
      return;
    }

    data.rooms.forEach((r) => {
      const canJoin = r.status === 'lobby' && r.playerCount < r.maxPlayers;
      const rules = [];
      if (r.settings?.stacking) rules.push('⚡ Stack');
      if (r.settings?.sevenZero) rules.push('🔄 7-0');
      rules.push(`🃏 ${r.settings?.startingCards || 7}`);

      const statusLabel =
        r.status !== 'lobby'
          ? '🎮 In Game'
          : r.autoStartReason === 'match_ready' || r.autoStartReason === 'full'
          ? `🚀 Starting in ${Math.max(1, Math.ceil((r.autoStartRemainingMs || 1000) / 1000))}s`
          : r.autoMatch
          ? '🔍 Searching'
          : '🟢 Open Lobby';

      const item = document.createElement('div');
      item.className = 'browse-room-item';
      item.innerHTML = `
        <div class="browse-room-main">
          <div class="browse-room-title">
            <span>${r.hostAvatar || '😎'} ${escapeHtml(r.roomTitle || r.hostName)}</span>
            <span class="tag-mini">${escapeHtml(r.roomCode)}</span>
            <span class="count-pill">${r.playerCount} / ${r.maxPlayers}</span>
          </div>
          <div class="browse-room-meta">
            <span>Host: ${escapeHtml(r.hostName)}</span>
            <span>• ${statusLabel}</span>
            <span>• ${rules.join(' · ')}</span>
          </div>
        </div>
        <button type="button" class="btn ${canJoin ? 'btn-quickplay' : 'btn-soft'} btn-sm" ${
        canJoin ? '' : 'disabled'
      }>
          ${canJoin ? 'Join →' : 'Playing'}
        </button>
      `;

      const joinBtn = item.querySelector('button');
      if (canJoin && joinBtn) {
        joinBtn.addEventListener('click', () => {
          soundFX.ensureContext();
          soundFX.playClick();
          appState.browseOpen = false;
          $('modal-browse')?.classList.add('hidden');
          const { name, avatar } = readHomeProfile();
          connectWS(() => {
            sendWS({
              type: 'join_room',
              roomCode: r.roomCode,
              name,
              avatar,
              sessionId: appState.sessionId,
              preferredTag: appState.playerTag,
            });
          });
        });
      }
      listEl.appendChild(item);
    });
  } catch {}
}

function updateHomeOnlinePill(onlinePlayers, openPublicRooms) {
  const pillText = $('home-online-text');
  const openBadge = $('browse-open-badge');
  if (pillText) {
    if (onlinePlayers > 0 || openPublicRooms > 0) {
      pillText.textContent = `${onlinePlayers} Online • ${openPublicRooms} Open Public Table${
        openPublicRooms === 1 ? '' : 's'
      }`;
    } else {
      pillText.textContent = 'Online Auto-Match Ready (2–8 Players)';
    }
  }
  if (openBadge) {
    openBadge.textContent = String(openPublicRooms);
    openBadge.classList.toggle('hidden', openPublicRooms === 0);
  }
}

function updateAutoMatchBanner() {
  const banner = $('lobby-automatch-banner');
  if (!banner) return;
  const state = appState.game;
  if (!state || state.status !== 'lobby' || !state.autoMatch || !appState.autoStartDeadlinePerf) {
    banner.classList.add('hidden');
    return;
  }

  const remainingMs = Math.max(0, appState.autoStartDeadlinePerf - performance.now());
  const secs = Math.max(0, Math.ceil(remainingMs / 1000));
  const isReady = appState.autoStartReason === 'match_ready' || appState.autoStartReason === 'full';

  banner.classList.remove('hidden');
  banner.classList.toggle('ready', isReady);

  $('automatch-title').textContent = isReady
    ? `🎉 ${state.players.length} Online Players Matched! Starting Automatically...`
    : '🔍 Searching for Online Players...';
  $('automatch-sub').textContent = isReady
    ? 'Get ready! Shuffling the deck automatically when countdown hits 0.'
    : 'Any online player clicking Play Online Now joins instantly (or Smart Bot joins if empty).';
  $('automatch-timer-pill').textContent = `${secs}s`;

  const startNowBtn = $('btn-automatch-now');
  if (startNowBtn) {
    startNowBtn.textContent = state.players.length >= 2 ? '▶ Start Now' : '🤖 Start w/ Bot';
  }

  if (isReady && secs <= 3 && secs >= 1 && appState.lastAutoStartWarnSec !== secs) {
    appState.lastAutoStartWarnSec = secs;
    soundFX.playCountdownTick(secs);
  }
}

setInterval(() => {
  updateTurnTimerDisplay();
  updateAutoMatchBanner();
}, 100);

// Poll live online player/table counts while on Home or Browse modal
setInterval(() => {
  if (appState.browseOpen) {
    loadPublicRooms($('input-room-search')?.value || '');
  } else if (screens.home.classList.contains('active')) {
    fetch('/api/public-rooms')
      .then((r) => r.json())
      .then((d) => {
        if (d.ok) updateHomeOnlinePill(d.onlinePlayers || 0, d.openPublicRooms || 0);
      })
      .catch(() => {});
  }
}, 5000);

adManager.attachSoundController(soundFX);
adManager.init();
initEventListeners();
detectInviteLink();
loadPublicRooms('');
