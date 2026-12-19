import crypto from 'node:crypto';
import {
  callUno,
  catchUno,
  chooseBotAction,
  chooseSwapTarget,
  createInitialGameState,
  drawAction,
  passTurn,
  playCard,
  sanitizeSettings,
  serializeStateForPlayer,
  startRound,
} from './unoEngine.js';

export const MAX_PLAYERS = 8;
const BOT_NAMES = ['Nova Bot', 'Pixel Bot', 'Blaze Bot', 'Echo Bot', 'Mochi Bot', 'Vortex Bot', 'Zest Bot'];
const BOT_AVATARS = ['🤖', '🦊', '🐙', '🦉', '🐼', '⚡', '👾'];
const DEFAULT_AVATARS = ['😎', '🦊', '🐼', '🔥', '👑', '🦄', '🐱', '🚀', '🌟', '🎮', '🦁', '🐸'];

function generateRoomCode(existingRooms) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars[crypto.randomInt(0, chars.length)];
    }
    if (!existingRooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function generatePlayerId() {
  return 'p_' + crypto.randomBytes(6).toString('hex');
}

function generatePlayerTag() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let tag = '';
  for (let i = 0; i < 4; i++) {
    tag += chars[crypto.randomInt(0, chars.length)];
  }
  return tag;
}

function sanitizeTag(raw, existingTags = new Set()) {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (cleaned.length === 4 && !existingTags.has(cleaned)) return cleaned;
  }
  for (let i = 0; i < 30; i++) {
    const t = generatePlayerTag();
    if (!existingTags.has(t)) return t;
  }
  return generatePlayerTag();
}

function sanitizeName(raw, fallback = 'Player') {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 18);
  return cleaned.length > 0 ? cleaned : fallback;
}

function sanitizeAvatar(raw) {
  if (typeof raw === 'string' && raw.trim().length > 0 && raw.trim().length <= 8) {
    return raw.trim();
  }
  return DEFAULT_AVATARS[crypto.randomInt(0, DEFAULT_AVATARS.length)];
}

export const DEFAULT_TURN_TIMEOUT_MS = 15000;
export const DEFAULT_DEAL_GRACE_MS = 4300;
export const DEFAULT_AUTO_START_READY_MS = 6000;
export const DEFAULT_AUTO_START_SOLO_BOT_MS = 18000;

export class RoomManager {
  constructor(options = {}) {
    this.rooms = new Map();
    this.turnTimeoutMs = Number(options.turnTimeoutMs) > 0 ? Number(options.turnTimeoutMs) : DEFAULT_TURN_TIMEOUT_MS;
    this.dealGraceMs = options.dealGraceMs !== undefined ? Number(options.dealGraceMs) : DEFAULT_DEAL_GRACE_MS;
    this.botTurnDelayMs = options.botTurnDelayMs !== undefined ? Number(options.botTurnDelayMs) : null;
    this.autoStartReadyMs =
      options.autoStartReadyMs !== undefined ? Number(options.autoStartReadyMs) : DEFAULT_AUTO_START_READY_MS;
    this.autoStartSoloBotMs =
      options.autoStartSoloBotMs !== undefined ? Number(options.autoStartSoloBotMs) : DEFAULT_AUTO_START_SOLO_BOT_MS;
    this.cleanupTimer = setInterval(() => this.cleanupStaleRooms(), 5 * 60 * 1000);
    if (this.cleanupTimer.unref) this.cleanupTimer.unref();
  }

  destroy() {
    clearInterval(this.cleanupTimer);
    for (const room of this.rooms.values()) {
      this.clearRoomTimers(room);
    }
    this.rooms.clear();
  }

  clearAutoStartTimer(room) {
    if (room.autoStartTimer) {
      clearTimeout(room.autoStartTimer);
      room.autoStartTimer = null;
    }
    room.autoStartDeadlineAt = null;
    room.autoStartReason = null;
  }

  clearRoomTimers(room) {
    if (room.botTimer) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
    }
    if (room.botCatchTimer) {
      clearTimeout(room.botCatchTimer);
      room.botCatchTimer = null;
    }
    if (room.turnTimer) {
      clearTimeout(room.turnTimer);
      room.turnTimer = null;
    }
    this.clearAutoStartTimer(room);
    room.turnDeadlineAt = null;
    room.turnGraceUntil = null;
  }

  cleanupStaleRooms() {
    const now = Date.now();
    for (const [code, room] of this.rooms.entries()) {
      const anyConnected = room.state.players.some((p) => !p.isBot && p.connected);
      if (!anyConnected && now - room.lastActivity > 30 * 60 * 1000) {
        this.clearRoomTimers(room);
        this.rooms.delete(code);
      }
    }
  }

  getRoom(code) {
    if (!code || typeof code !== 'string') return null;
    return this.rooms.get(code.trim().toUpperCase()) || null;
  }

  getRoomSummary(code) {
    const room = this.getRoom(code);
    if (!room) return null;
    const host = room.state.players.find((p) => p.id === room.hostId);
    return {
      roomCode: room.code,
      roomTitle: room.roomTitle,
      isPublic: room.isPublic,
      autoMatch: room.autoMatch,
      status: room.state.status,
      playerCount: room.state.players.length,
      humanCount: room.state.players.filter((p) => !p.isBot && p.connected).length,
      maxPlayers: room.maxPlayers,
      hostName: host?.name || 'Host',
      hostAvatar: host?.avatar || '😎',
      settings: room.state.settings,
      autoStartRemainingMs: room.autoStartDeadlineAt
        ? Math.max(0, room.autoStartDeadlineAt - Date.now())
        : null,
      autoStartReason: room.autoStartReason,
    };
  }

  getOnlineStats() {
    let onlinePlayers = 0;
    let openPublicRooms = 0;
    for (const room of this.rooms.values()) {
      const connectedHumans = room.state.players.filter((p) => !p.isBot && p.connected).length;
      onlinePlayers += connectedHumans;
      if (room.isPublic && room.state.status === 'lobby' && room.state.players.length < room.maxPlayers && connectedHumans > 0) {
        openPublicRooms += 1;
      }
    }
    return { onlinePlayers, openPublicRooms, totalRooms: this.rooms.size };
  }

  listPublicRooms(query = '') {
    const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
    const list = [];
    for (const room of this.rooms.values()) {
      if (!room.isPublic) continue;
      const connectedHumans = room.state.players.filter((p) => !p.isBot && p.connected).length;
      if (connectedHumans === 0) continue;

      const summary = this.getRoomSummary(room.code);
      if (!summary) continue;

      if (q) {
        const hay = `${summary.roomCode} ${summary.roomTitle} ${summary.hostName}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      list.push(summary);
    }

    // Open joinable lobbies first (sorted by most players waiting), then active games
    list.sort((a, b) => {
      const aOpen = a.status === 'lobby' && a.playerCount < a.maxPlayers ? 1 : 0;
      const bOpen = b.status === 'lobby' && b.playerCount < b.maxPlayers ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      return b.playerCount - a.playerCount;
    });

    const stats = this.getOnlineStats();
    return { ...stats, rooms: list };
  }

  quickPlay({ name, avatar, sessionId, preferredTag, maxPlayers = 4, ws }) {
    const desiredMax = Math.max(2, Math.min(MAX_PLAYERS, Number(maxPlayers) || 4));

    // Find best open public lobby with real players waiting (highest player count first so games fill fast!)
    const candidates = [];
    for (const room of this.rooms.values()) {
      if (!room.isPublic) continue;
      if (room.state.status !== 'lobby') continue;
      if (room.state.players.length >= room.maxPlayers) continue;
      const connectedHumans = room.state.players.filter((p) => !p.isBot && p.connected).length;
      if (connectedHumans === 0) continue;
      candidates.push(room);
    }

    candidates.sort((a, b) => {
      // Prefer auto-match tables & fuller tables
      if (a.autoMatch !== b.autoMatch) return a.autoMatch ? -1 : 1;
      return b.state.players.length - a.state.players.length;
    });

    if (candidates.length > 0) {
      const target = candidates[0];
      return this.joinRoom({
        roomCode: target.code,
        name,
        avatar,
        sessionId,
        preferredTag,
        ws,
      });
    }

    // No open public room available -> create a fresh Public Auto-Match table!
    return this.createRoom({
      name,
      avatar,
      sessionId,
      preferredTag,
      isPublic: true,
      autoMatch: true,
      maxPlayers: desiredMax,
      roomTitle: 'Online Quick Match',
      ws,
    });
  }

  createRoom({
    name,
    avatar,
    sessionId,
    preferredTag,
    isPublic = false,
    autoMatch = false,
    roomTitle = '',
    maxPlayers = MAX_PLAYERS,
    ws,
  }) {
    const code = generateRoomCode(this.rooms);
    const playerId = generatePlayerId();
    const playerTag = sanitizeTag(preferredTag);
    const safeName = sanitizeName(name, `Player ${playerTag}`);
    const safeAvatar = sanitizeAvatar(avatar);
    const safeMax = Math.max(2, Math.min(MAX_PLAYERS, Number(maxPlayers) || MAX_PLAYERS));
    const safeTitle =
      typeof roomTitle === 'string' && roomTitle.trim().length > 0
        ? roomTitle.trim().slice(0, 28)
        : isPublic
        ? `${safeName}'s Online Table`
        : `${safeName}'s Room`;

    const state = createInitialGameState();
    const player = {
      id: playerId,
      tag: playerTag,
      sessionId: typeof sessionId === 'string' && sessionId.length >= 6 ? sessionId : generatePlayerId(),
      name: safeName,
      avatar: safeAvatar,
      isBot: false,
      autoPlay: false,
      connected: true,
      hand: [],
      calledUno: false,
      totalScore: 0,
    };
    state.players.push(player);

    const room = {
      code,
      hostId: playerId,
      isPublic: Boolean(isPublic),
      autoMatch: Boolean(autoMatch),
      roomTitle: safeTitle,
      maxPlayers: safeMax,
      state,
      sockets: new Map([[playerId, ws]]),
      voicePeers: new Map(), // playerId -> { muted: boolean }
      chat: [],
      botTimer: null,
      botCatchTimer: null,
      turnTimer: null,
      turnDeadlineAt: null,
      turnGraceUntil: null,
      autoStartTimer: null,
      autoStartDeadlineAt: null,
      autoStartReason: null,
      paused: false,
      pausedByName: null,
      pausedById: null,
      pausedTurnRemainingMs: null,
      lastActivity: Date.now(),
    };

    this.rooms.set(code, room);
    this.sendToPlayer(room, playerId, {
      type: 'joined',
      roomCode: code,
      playerId,
      playerTag,
      sessionId: player.sessionId,
      chat: room.chat,
    });
    if (room.autoMatch) {
      this.pushSystemChat(room, '🔍 Searching for online players — match will start automatically!');
    }
    this.evaluateAutoStart(room);
    this.broadcastState(room);
    return { ok: true, room, playerId };
  }

  joinRoom({ roomCode, name, avatar, sessionId, preferredTag, ws }) {
    const room = this.getRoom(roomCode);
    if (!room) {
      return { ok: false, error: 'Room not found. Double-check the invite link or code.' };
    }
    room.lastActivity = Date.now();

    // Reconnect if this exact device/tab sessionId is already seated in the room
    if (typeof sessionId === 'string' && sessionId.length >= 6) {
      const existing = room.state.players.find((p) => !p.isBot && p.sessionId === sessionId);
      if (existing) {
        existing.connected = true;
        if (typeof name === 'string' && name.trim().length > 0) {
          existing.name = sanitizeName(name, existing.name);
        }
        if (typeof avatar === 'string' && avatar.trim().length > 0) {
          existing.avatar = sanitizeAvatar(avatar);
        }
        const prevSocket = room.sockets.get(existing.id);
        if (prevSocket && prevSocket !== ws && prevSocket.readyState === 1) {
          try {
            prevSocket.close(4001, 'Reconnected from another window');
          } catch {}
        }
        room.sockets.set(existing.id, ws);
        this.sendToPlayer(room, existing.id, {
          type: 'joined',
          roomCode: room.code,
          playerId: existing.id,
          playerTag: existing.tag,
          sessionId: existing.sessionId,
          chat: room.chat,
          reconnected: true,
        });
        this.broadcastState(room);
        return { ok: true, room, playerId: existing.id };
      }
    }

    if (room.state.status !== 'lobby') {
      return { ok: false, error: 'This game has already started. Wait for the next round!' };
    }
    if (room.state.players.length >= room.maxPlayers) {
      return { ok: false, error: `Room is full (maximum ${room.maxPlayers} players).` };
    }

    // Every new device/session gets a brand-new unique playerId & tag
    const playerId = generatePlayerId();
    const usedTags = new Set(room.state.players.map((p) => p.tag));
    const playerTag = sanitizeTag(preferredTag, usedTags);
    const safeName = sanitizeName(name, `Player ${playerTag}`);
    const safeAvatar = sanitizeAvatar(avatar);
    const assignedSessionId =
      typeof sessionId === 'string' && sessionId.length >= 6 ? sessionId : generatePlayerId();

    const player = {
      id: playerId,
      tag: playerTag,
      sessionId: assignedSessionId,
      name: safeName,
      avatar: safeAvatar,
      isBot: false,
      autoPlay: false,
      connected: true,
      hand: [],
      calledUno: false,
      totalScore: 0,
    };

    room.state.players.push(player);
    room.sockets.set(playerId, ws);

    this.sendToPlayer(room, playerId, {
      type: 'joined',
      roomCode: room.code,
      playerId,
      playerTag,
      sessionId: player.sessionId,
      chat: room.chat,
    });

    this.pushSystemChat(room, `${player.avatar} ${player.name} joined the table (#${player.tag})`);
    this.evaluateAutoStart(room);
    this.broadcastState(room);
    return { ok: true, room, playerId };
  }

  handleDisconnect(roomCode, playerId, ws) {
    const room = this.getRoom(roomCode);
    if (!room) return;
    if (room.sockets.get(playerId) !== ws) return;

    room.sockets.delete(playerId);
    const player = room.state.players.find((p) => p.id === playerId);
    if (!player) return;

    player.connected = false;
    room.lastActivity = Date.now();
    this.removeFromVoice(room, playerId);

    this.broadcastState(room);
  }

  leaveRoom(roomCode, playerId) {
    const room = this.getRoom(roomCode);
    if (!room) return;
    const idx = room.state.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return;

    const [removed] = room.state.players.splice(idx, 1);
    room.sockets.delete(playerId);
    this.removeFromVoice(room, playerId);
    room.lastActivity = Date.now();

    if (room.state.players.filter((p) => !p.isBot).length === 0) {
      this.clearRoomTimers(room);
      this.rooms.delete(room.code);
      return;
    }

    if (room.hostId === playerId) {
      const nextHuman = room.state.players.find((p) => !p.isBot);
      if (nextHuman) room.hostId = nextHuman.id;
    }

    if (room.state.status === 'playing') {
      if (room.state.players.length < 2) {
        room.state.status = 'lobby';
        this.clearRoomTimers(room);
        this.pushSystemChat(room, `${removed.name} left — returned to lobby.`);
      } else {
        if (room.state.currentTurnIndex >= room.state.players.length) {
          room.state.currentTurnIndex = 0;
        }
        if (room.state.pendingSwapPlayerId === playerId) {
          room.state.pendingSwapPlayerId = null;
        }
        if (room.state.unoVulnerablePlayerId === playerId) {
          room.state.unoVulnerablePlayerId = null;
        }
        this.pushSystemChat(room, `${removed.name} left the table.`);
        this.scheduleBotActions(room);
      }
    } else {
      this.pushSystemChat(room, `${removed.name} left the lobby.`);
      this.evaluateAutoStart(room);
    }

    this.broadcastState(room);
  }

  updateProfile(room, playerId, { name, avatar }) {
    const player = room.state.players.find((p) => p.id === playerId && !p.isBot);
    if (!player) return { ok: false, error: 'Player not found.' };

    const oldName = player.name;
    if (typeof name === 'string' && name.trim().length > 0) {
      player.name = sanitizeName(name, player.name);
    }
    if (typeof avatar === 'string' && avatar.trim().length > 0) {
      player.avatar = sanitizeAvatar(avatar);
    }
    room.lastActivity = Date.now();

    if (oldName !== player.name) {
      this.pushSystemChat(room, `${oldName} changed their name to ${player.avatar} ${player.name}`);
    }
    this.broadcastState(room);
    return { ok: true };
  }

  updateSettings(room, playerId, settings) {
    if (room.hostId !== playerId) return { ok: false, error: 'Only the host can change rules.' };
    if (room.state.status !== 'lobby') return { ok: false, error: 'Can only change rules in the lobby.' };
    room.state.settings = sanitizeSettings({ ...room.state.settings, ...settings });
    room.lastActivity = Date.now();
    this.broadcastState(room);
    return { ok: true };
  }

  addBot(room, playerId) {
    if (room.hostId !== playerId) return { ok: false, error: 'Only the host can add bots.' };
    if (room.state.status !== 'lobby') return { ok: false, error: 'Cannot add bots mid-game.' };
    if (room.state.players.length >= room.maxPlayers) {
      return { ok: false, error: `Maximum ${room.maxPlayers} players per room.` };
    }

    this.pushBotPlayer(room);
    room.lastActivity = Date.now();
    this.evaluateAutoStart(room);
    this.broadcastState(room);
    return { ok: true };
  }

  pushBotPlayer(room) {
    const usedNames = new Set(room.state.players.map((p) => p.name));
    let botIndex = 0;
    while (botIndex < BOT_NAMES.length && usedNames.has(BOT_NAMES[botIndex])) {
      botIndex++;
    }
    const name = BOT_NAMES[botIndex] || `Card Bot ${room.state.players.length + 1}`;
    const avatar = BOT_AVATARS[botIndex % BOT_AVATARS.length];
    const botId = 'bot_' + crypto.randomBytes(4).toString('hex');

    room.state.players.push({
      id: botId,
      tag: 'BOT',
      sessionId: null,
      name,
      avatar,
      isBot: true,
      autoPlay: false,
      connected: true,
      hand: [],
      calledUno: false,
      totalScore: 0,
    });
  }

  updateRoomMeta(room, playerId, { isPublic, autoMatch, roomTitle }) {
    if (room.hostId !== playerId) return { ok: false, error: 'Only the host can change room visibility.' };
    if (room.state.status !== 'lobby') return { ok: false, error: 'Can only change room visibility in lobby.' };
    if (isPublic !== undefined) room.isPublic = Boolean(isPublic);
    if (autoMatch !== undefined) room.autoMatch = Boolean(autoMatch);
    if (typeof roomTitle === 'string' && roomTitle.trim().length > 0) {
      room.roomTitle = roomTitle.trim().slice(0, 28);
    }
    room.lastActivity = Date.now();
    this.evaluateAutoStart(room);
    this.broadcastState(room);
    return { ok: true };
  }

  evaluateAutoStart(room) {
    this.clearAutoStartTimer(room);
    if (room.state.status !== 'lobby' || !room.autoMatch) return;

    const count = room.state.players.length;
    if (count === 0) return;

    if (count >= room.maxPlayers) {
      // Table full -> quick 2s countdown then auto-start!
      const delay = Math.min(2000, this.autoStartReadyMs);
      room.autoStartReason = 'full';
      room.autoStartDeadlineAt = Date.now() + delay;
      room.autoStartTimer = setTimeout(() => this.triggerAutoStart(room), delay);
    } else if (count >= 2) {
      // 2+ online players matched -> brief countdown so extra friends can hop in, then auto-start!
      room.autoStartReason = 'match_ready';
      room.autoStartDeadlineAt = Date.now() + this.autoStartReadyMs;
      room.autoStartTimer = setTimeout(() => this.triggerAutoStart(room), this.autoStartReadyMs);
    } else if (this.autoStartSoloBotMs > 0) {
      // Searching solo -> wait for a real human online player; if none joins in time, auto-fill 1 Smart Bot & start!
      room.autoStartReason = 'searching';
      room.autoStartDeadlineAt = Date.now() + this.autoStartSoloBotMs;
      room.autoStartTimer = setTimeout(() => this.triggerAutoStart(room), this.autoStartSoloBotMs);
    }
  }

  triggerAutoStart(room) {
    if (!this.rooms.has(room.code) || room.state.status !== 'lobby') return;
    if (room.state.players.length < 2) {
      this.pushBotPlayer(room);
      this.pushSystemChat(room, '🤖 No other player joined yet — added a Smart Bot so your match starts right away!');
    }
    this.startGameInternal(room);
  }

  startNowWithBot(room, playerId) {
    if (room.state.status !== 'lobby') return { ok: false, error: 'Game already started.' };
    if (room.hostId !== playerId && !room.autoMatch) {
      return { ok: false, error: 'Only the host can start the game.' };
    }
    if (room.state.players.length < 2) {
      this.pushBotPlayer(room);
    }
    return this.startGameInternal(room);
  }

  startGameInternal(room) {
    if (room.state.status === 'playing') return { ok: false, error: 'Game is already in progress.' };
    if (room.state.players.length < 2) {
      return { ok: false, error: 'Need at least 2 players (invite a friend or add a bot!).' };
    }

    this.clearRoomTimers(room);
    const res = startRound(room.state);
    if (!res.ok) return res;

    // Reset AFK auto-play and pause flags at the start of a fresh round
    room.paused = false;
    room.pausedByName = null;
    room.pausedById = null;
    room.pausedTurnRemainingMs = null;
    for (const p of room.state.players) {
      p.autoPlay = false;
    }

    room.lastActivity = Date.now();
    // Schedule turn timer / bot move AFTER the realistic riffle-bridge-cut-deal animation
    this.scheduleBotActions(room, this.dealGraceMs);
    this.broadcastState(room);
    return { ok: true };
  }

  removePlayer(room, hostId, targetId) {
    if (room.hostId !== hostId) return { ok: false, error: 'Only the host can remove players.' };
    if (room.state.status !== 'lobby') return { ok: false, error: 'Cannot remove players mid-game.' };
    if (hostId === targetId) return { ok: false, error: 'Cannot remove yourself.' };

    const idx = room.state.players.findIndex((p) => p.id === targetId);
    if (idx === -1) return { ok: false, error: 'Player not found.' };
    const [removed] = room.state.players.splice(idx, 1);

    const sock = room.sockets.get(targetId);
    if (sock && sock.readyState === 1) {
      sock.send(JSON.stringify({ type: 'kicked', message: 'You were removed from the room by the host.' }));
      sock.close(4002, 'Kicked');
    }
    room.sockets.delete(targetId);
    this.pushSystemChat(room, `${removed.name} was removed from the lobby.`);
    this.broadcastState(room);
    return { ok: true };
  }

  startGame(room, playerId) {
    if (room.hostId !== playerId) return { ok: false, error: 'Only the host can start the game.' };
    return this.startGameInternal(room);
  }

  returnToLobby(room, playerId) {
    if (room.hostId !== playerId) return { ok: false, error: 'Only the host can return to lobby.' };
    this.clearRoomTimers(room);
    room.paused = false;
    room.pausedByName = null;
    room.pausedById = null;
    room.pausedTurnRemainingMs = null;
    room.state.status = 'lobby';
    room.state.drawPile = [];
    room.state.discardPile = [];
    room.state.pendingDrawCount = 0;
    room.state.pendingDrawType = null;
    room.state.drawnCardId = null;
    room.state.pendingSwapPlayerId = null;
    room.state.unoVulnerablePlayerId = null;
    room.state.winnerId = null;
    for (const p of room.state.players) {
      p.hand = [];
      p.calledUno = false;
      p.autoPlay = false;
    }
    this.evaluateAutoStart(room);
    this.broadcastState(room);
    return { ok: true };
  }

  handleGameMessage(room, playerId, msg) {
    room.lastActivity = Date.now();
    let res = { ok: false, error: 'Unknown action.' };

    switch (msg.type) {
      case 'update_profile':
        return this.updateProfile(room, playerId, msg);
      case 'update_settings':
        return this.updateSettings(room, playerId, msg.settings || {});
      case 'update_room_meta':
        return this.updateRoomMeta(room, playerId, msg);
      case 'start_now_with_bot':
        return this.startNowWithBot(room, playerId);
      case 'add_bot':
        return this.addBot(room, playerId);
      case 'remove_player':
        return this.removePlayer(room, playerId, msg.targetId);
      case 'start_game':
      case 'play_again':
        return this.startGame(room, playerId);
      case 'return_lobby':
        return this.returnToLobby(room, playerId);
      case 'resume_manual':
        return this.resumeManualControl(room, playerId);
      case 'toggle_pause':
        return this.togglePause(room, playerId);
      case 'play_card':
        if (room.paused) return { ok: false, error: 'Game is paused. Resume to play!' };
        this.disableAutoPlayIfActive(room, playerId, false);
        res = playCard(room.state, playerId, msg.cardId, msg.chosenColor);
        break;
      case 'draw_card':
        if (room.paused) return { ok: false, error: 'Game is paused. Resume to play!' };
        this.disableAutoPlayIfActive(room, playerId, false);
        res = drawAction(room.state, playerId);
        break;
      case 'pass_turn':
        if (room.paused) return { ok: false, error: 'Game is paused. Resume to play!' };
        this.disableAutoPlayIfActive(room, playerId, false);
        res = passTurn(room.state, playerId);
        break;
      case 'call_uno':
        if (room.paused) return { ok: false, error: 'Game is paused.' };
        this.disableAutoPlayIfActive(room, playerId, false);
        res = callUno(room.state, playerId);
        break;
      case 'catch_uno':
        if (room.paused) return { ok: false, error: 'Game is paused.' };
        this.disableAutoPlayIfActive(room, playerId, false);
        res = catchUno(room.state, playerId, msg.targetId);
        break;
      case 'choose_swap':
        if (room.paused) return { ok: false, error: 'Game is paused. Resume to play!' };
        this.disableAutoPlayIfActive(room, playerId, false);
        res = chooseSwapTarget(room.state, playerId, msg.targetId);
        break;
      case 'reaction':
        return this.handleReaction(room, playerId, msg.emoji);
      case 'chat':
        return this.handleChat(room, playerId, msg.text);
      case 'voice_join':
        return this.handleVoiceJoin(room, playerId, Boolean(msg.muted));
      case 'voice_leave':
        return this.handleVoiceLeave(room, playerId);
      case 'voice_mute':
        return this.handleVoiceMute(room, playerId, Boolean(msg.muted));
      case 'voice_signal':
        return this.handleVoiceSignal(room, playerId, msg.targetId, msg.signal);
      case 'voice_audio':
        return this.handleVoiceAudio(room, playerId, msg);
      default:
        return { ok: false, error: `Unsupported action: ${msg.type}` };
    }

    if (!res.ok) return res;

    this.scheduleBotActions(room);
    this.broadcastState(room);
    return res;
  }

  disableAutoPlayIfActive(room, playerId, rescheduleIfCurrent = true) {
    const player = room.state.players.find((p) => p.id === playerId && !p.isBot);
    if (!player || !player.autoPlay) return false;
    player.autoPlay = false;
    this.pushSystemChat(room, `👋 ${player.name} is back in manual control!`);
    if (rescheduleIfCurrent && room.state.status === 'playing') {
      const actorId = room.state.pendingSwapPlayerId || room.state.players[room.state.currentTurnIndex]?.id;
      if (actorId === playerId) {
        this.scheduleBotActions(room);
      }
    }
    return true;
  }

  resumeManualControl(room, playerId) {
    const changed = this.disableAutoPlayIfActive(room, playerId, true);
    if (changed) {
      this.broadcastState(room);
    }
    return { ok: true, resumed: changed };
  }

  togglePause(room, playerId) {
    if (room.state.status !== 'playing') {
      return { ok: false, error: 'Pause is only available during an active match.' };
    }
    const player = room.state.players.find((p) => p.id === playerId && !p.isBot);
    if (!player) return { ok: false, error: 'Player not found.' };

    if (!room.paused) {
      const remaining = room.turnDeadlineAt ? Math.max(1000, room.turnDeadlineAt - Date.now()) : null;
      this.clearRoomTimers(room);
      room.paused = true;
      room.pausedByName = player.name;
      room.pausedById = player.id;
      room.pausedTurnRemainingMs = remaining;
      this.pushSystemChat(room, `⏸ ${player.name} paused the game`);
      this.broadcastState(room);
      return { ok: true, paused: true };
    }

    // Resume game cleanly with at least 6s remaining on the active human's timer (capped at turnTimeoutMs)
    const saved = room.pausedTurnRemainingMs;
    room.paused = false;
    room.pausedByName = null;
    room.pausedById = null;
    room.pausedTurnRemainingMs = null;
    this.pushSystemChat(room, `▶ ${player.name} resumed the game`);
    const resumeOverrideMs = saved ? Math.min(this.turnTimeoutMs, Math.max(saved, Math.min(6000, this.turnTimeoutMs))) : null;
    this.scheduleBotActions(room, 0, resumeOverrideMs);
    this.broadcastState(room);
    return { ok: true, paused: false };
  }

  handleVoiceJoin(room, playerId, muted = false) {
    const player = room.state.players.find((p) => p.id === playerId && !p.isBot);
    if (!player) return { ok: false, error: 'Player not found.' };

    const existingPeers = Array.from(room.voicePeers.entries())
      .filter(([id]) => id !== playerId)
      .map(([id, info]) => ({ playerId: id, muted: info.muted }));

    room.voicePeers.set(playerId, { muted: Boolean(muted) });

    // Send the joining peer the current list of active voice peers to connect with
    this.sendToPlayer(room, playerId, {
      type: 'voice_peers',
      peers: existingPeers,
    });

    // Notify everyone else in the room
    this.broadcastExcept(room, playerId, {
      type: 'voice_peer_joined',
      playerId,
      name: player.name,
      muted: Boolean(muted),
    });
    this.broadcastState(room);
    return { ok: true };
  }

  handleVoiceLeave(room, playerId) {
    this.removeFromVoice(room, playerId);
    this.broadcastState(room);
    return { ok: true };
  }

  removeFromVoice(room, playerId) {
    if (!room.voicePeers || !room.voicePeers.has(playerId)) return;
    room.voicePeers.delete(playerId);
    this.broadcastExcept(room, playerId, {
      type: 'voice_peer_left',
      playerId,
    });
  }

  handleVoiceMute(room, playerId, muted) {
    if (!room.voicePeers.has(playerId)) return { ok: false, error: 'Not in voice chat.' };
    room.voicePeers.set(playerId, { muted: Boolean(muted) });
    this.broadcast(room, {
      type: 'voice_peer_muted',
      playerId,
      muted: Boolean(muted),
    });
    this.broadcastState(room);
    return { ok: true };
  }

  handleVoiceSignal(room, fromId, targetId, signal) {
    if (!targetId || !signal || typeof signal !== 'object') {
      return { ok: false, error: 'Invalid voice signal.' };
    }
    if (!room.voicePeers.has(fromId) || !room.voicePeers.has(targetId)) {
      return { ok: false, error: 'Target peer is not in voice chat.' };
    }
    this.sendToPlayer(room, targetId, {
      type: 'voice_signal',
      fromId,
      signal,
    });
    return { ok: true };
  }

  // Relay lightweight 16kHz u-law voice frames over existing WSS (works on 100% of mobile 4G/5G & PC!)
  handleVoiceAudio(room, fromId, msg) {
    const peerInfo = room.voicePeers?.get(fromId);
    if (!peerInfo || peerInfo.muted) return { ok: true };
    if (typeof msg.data !== 'string' || msg.data.length === 0 || msg.data.length > 16000) {
      return { ok: false, error: 'Invalid voice frame.' };
    }
    const sampleRate = msg.sr === 8000 || msg.sr === 16000 || msg.sr === 24000 ? msg.sr : 16000;
    // Broadcast to EVERY other human player in the room so PC/Mobile listeners hear you immediately
    this.broadcastExcept(room, fromId, {
      type: 'voice_audio',
      fromId,
      data: msg.data,
      sr: sampleRate,
    });
    return { ok: true };
  }

  broadcastExcept(room, excludePlayerId, payload) {
    const data = JSON.stringify(payload);
    for (const [pid, ws] of room.sockets.entries()) {
      if (pid === excludePlayerId) continue;
      if (ws && ws.readyState === 1) {
        ws.send(data);
      }
    }
  }

  handleReaction(room, playerId, emoji) {
    const allowed = ['🔥', '😂', '😱', '😭', '👏', '💀', '🃏', '😎', '💥', '❤️'];
    if (!allowed.includes(emoji)) return { ok: false, error: 'Invalid reaction.' };
    const player = room.state.players.find((p) => p.id === playerId);
    if (!player) return { ok: false, error: 'Player not found.' };

    this.broadcast(room, {
      type: 'reaction',
      playerId,
      playerName: player.name,
      emoji,
      timestamp: Date.now(),
    });
    return { ok: true };
  }

  handleChat(room, playerId, text) {
    if (typeof text !== 'string') return { ok: false, error: 'Empty message.' };
    const clean = text.trim().slice(0, 180);
    if (!clean) return { ok: false, error: 'Empty message.' };
    const player = room.state.players.find((p) => p.id === playerId);
    if (!player) return { ok: false, error: 'Player not found.' };

    const entry = {
      id: crypto.randomBytes(4).toString('hex'),
      playerId,
      name: player.name,
      avatar: player.avatar,
      text: clean,
      timestamp: Date.now(),
    };
    room.chat.push(entry);
    if (room.chat.length > 60) room.chat.shift();

    this.broadcast(room, { type: 'chat', entry });
    return { ok: true };
  }

  pushSystemChat(room, text) {
    const entry = {
      id: crypto.randomBytes(4).toString('hex'),
      system: true,
      text,
      timestamp: Date.now(),
    };
    room.chat.push(entry);
    if (room.chat.length > 60) room.chat.shift();
    this.broadcast(room, { type: 'chat', entry });
  }

  scheduleBotActions(room, customDelayMs = null, overrideTurnMs = null) {
    this.clearRoomTimers(room);
    const { state } = room;
    if (state.status !== 'playing' || room.paused) return;

    // Bots might catch a human who forgot to say UNO (fair 2.2s-3.4s delay)
    if (state.unoVulnerablePlayerId) {
      const catchingBot = state.players.find(
        (p) => p.isBot && p.id !== state.unoVulnerablePlayerId
      );
      if (catchingBot && Math.random() < 0.55) {
        room.botCatchTimer = setTimeout(() => {
          if (state.status !== 'playing' || room.paused || !state.unoVulnerablePlayerId) return;
          const res = catchUno(state, catchingBot.id, state.unoVulnerablePlayerId);
          if (res.ok) {
            this.broadcastState(room);
          }
        }, 2200 + crypto.randomInt(0, 1200));
      }
    }

    // Check current actor (or pending 7-swap chooser)
    const actorId = state.pendingSwapPlayerId || state.players[state.currentTurnIndex]?.id;
    const actor = state.players.find((p) => p.id === actorId);
    if (!actor) return;

    const dealDelay = customDelayMs !== null && customDelayMs > 0 ? customDelayMs : 0;

    // Bots OR AFK human players in Auto-Play move at a smooth, relaxed online pace
    if (actor.isBot || actor.autoPlay) {
      const autoDelay =
        dealDelay > 0
          ? dealDelay
          : this.botTurnDelayMs !== null
          ? this.botTurnDelayMs
          : 1550 + crypto.randomInt(0, 700);
      room.botTimer = setTimeout(() => {
        this.executeBotTurn(room, actor.id);
      }, autoDelay);
      return;
    }

    // Human player's active turn: 15-second turn timer (only final 5..1 shown on screen!)
    const now = Date.now();
    const timeoutDuration = overrideTurnMs && overrideTurnMs > 0 ? overrideTurnMs : this.turnTimeoutMs;
    room.turnGraceUntil = dealDelay > 0 ? now + dealDelay : null;
    room.turnDeadlineAt = now + dealDelay + timeoutDuration;

    room.turnTimer = setTimeout(() => {
      this.handleHumanTurnTimeout(room, actor.id);
    }, dealDelay + timeoutDuration);
  }

  handleHumanTurnTimeout(room, playerId) {
    const { state } = room;
    if (state.status !== 'playing' || room.paused) return;
    const actorId = state.pendingSwapPlayerId || state.players[state.currentTurnIndex]?.id;
    if (actorId !== playerId) return;

    const player = state.players.find((p) => p.id === playerId && !p.isBot);
    if (!player) return;

    player.autoPlay = true;
    room.turnDeadlineAt = null;
    room.turnGraceUntil = null;
    this.pushSystemChat(
      room,
      `🤖 ${player.name} timed out (${Math.round(this.turnTimeoutMs / 1000)}s) — Auto-Play active until they return!`
    );
    this.executeBotTurn(room, player.id);
  }

  executeBotTurn(room, botId) {
    const { state } = room;
    if (state.status !== 'playing' || room.paused) return;

    const action = chooseBotAction(state, botId);
    if (!action) return;

    if (action.type === 'choose_swap') {
      chooseSwapTarget(state, botId, action.targetId);
    } else if (action.type === 'play') {
      if (action.callUnoFirst) {
        callUno(state, botId);
        this.broadcastState(room);
        // Relaxed beat before playing the card so everyone sees UNO! call
        room.botTimer = setTimeout(() => {
          if (state.status !== 'playing' || room.paused) return;
          playCard(state, botId, action.cardId, action.chosenColor);
          this.scheduleBotActions(room);
          this.broadcastState(room);
        }, this.botTurnDelayMs !== null ? Math.min(200, this.botTurnDelayMs) : 650);
        return;
      }
      playCard(state, botId, action.cardId, action.chosenColor);
    } else if (action.type === 'draw') {
      drawAction(state, botId);
    } else if (action.type === 'pass') {
      passTurn(state, botId);
    }

    this.scheduleBotActions(room);
    this.broadcastState(room);
  }

  sendToPlayer(room, playerId, payload) {
    const ws = room.sockets.get(playerId);
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  broadcast(room, payload) {
    const data = JSON.stringify(payload);
    for (const ws of room.sockets.values()) {
      if (ws && ws.readyState === 1) {
        ws.send(data);
      }
    }
  }

  broadcastState(room) {
    const now = Date.now();
    const actorId =
      room.state.status === 'playing'
        ? room.state.pendingSwapPlayerId || room.state.players[room.state.currentTurnIndex]?.id || null
        : null;
    const turnGraceMs = room.turnGraceUntil ? Math.max(0, room.turnGraceUntil - now) : 0;
    const turnRemainingMs = room.turnDeadlineAt ? Math.max(0, room.turnDeadlineAt - now) : null;

    for (const player of room.state.players) {
      if (player.isBot) continue;
      const ws = room.sockets.get(player.id);
      if (!ws || ws.readyState !== 1) continue;

      const serialized = serializeStateForPlayer(
        room.state,
        player.id,
        room.hostId,
        room.code
      );
      serialized.isPublic = Boolean(room.isPublic);
      serialized.autoMatch = Boolean(room.autoMatch);
      serialized.roomTitle = room.roomTitle;
      serialized.maxPlayers = room.maxPlayers;
      serialized.autoStartRemainingMs = room.autoStartDeadlineAt
        ? Math.max(0, room.autoStartDeadlineAt - now)
        : null;
      serialized.autoStartReason = room.autoStartReason || null;
      serialized.paused = Boolean(room.paused);
      serialized.pausedByName = room.pausedByName || null;
      serialized.turnDurationMs = this.turnTimeoutMs;
      serialized.turnGraceMs = turnGraceMs;
      serialized.turnRemainingMs = turnRemainingMs;
      serialized.turnActorId = actorId;
      serialized.myAutoPlay = Boolean(player.autoPlay);

      // Enrich players with tags, voice status, auto-play status, and on-win hands
      serialized.players = serialized.players.map((p) => {
        const full = room.state.players.find((orig) => orig.id === p.id);
        const voiceInfo = room.voicePeers?.get(p.id) || null;
        return {
          ...p,
          tag: full?.tag || '',
          autoPlay: Boolean(full?.autoPlay),
          inVoice: Boolean(voiceInfo),
          voiceMuted: voiceInfo ? voiceInfo.muted : false,
          // Reveal remaining cards only after the round finishes for the victory point tally animation!
          revealedHand: room.state.status === 'finished' ? full?.hand || [] : undefined,
        };
      });

      ws.send(JSON.stringify({ type: 'state', state: serialized }));
    }
  }
}
