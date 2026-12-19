import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {
  callUno,
  catchUno,
  chooseSwapTarget,
  createDeck,
  createInitialGameState,
  drawAction,
  passTurn,
  playCard,
  serializeStateForPlayer,
  startRound,
} from '../src/unoEngine.js';
import { createUnoServer } from '../server.js';

function makePlayer(id, name) {
  return {
    id,
    tag: id.slice(-4).toUpperCase(),
    sessionId: 'sess_' + id,
    name,
    avatar: '😎',
    isBot: false,
    connected: true,
    hand: [],
    calledUno: false,
    totalScore: 0,
  };
}

test('official UNO deck has exactly 108 cards and multi-pass casino shuffle is unbiased & distinct', () => {
  const deckA = createDeck();
  const deckB = createDeck();
  assert.equal(deckA.length, 108);
  assert.equal(deckB.length, 108);
  assert.equal(deckA.filter((c) => c.value === 'wild').length, 4);
  assert.equal(deckA.filter((c) => c.value === 'wild4').length, 4);
  for (const color of ['red', 'blue', 'green', 'yellow']) {
    const colCards = deckA.filter((c) => c.color === color);
    assert.equal(colCards.length, 25);
    assert.equal(colCards.filter((c) => c.value === '0').length, 1);
    assert.equal(colCards.filter((c) => c.value === 'draw2').length, 2);
    assert.equal(colCards.filter((c) => c.value === 'skip').length, 2);
    assert.equal(colCards.filter((c) => c.value === 'reverse').length, 2);
  }
  // Verify two independently shuffled decks don't share identical order
  let samePos = 0;
  for (let i = 0; i < 108; i++) {
    if (deckA[i].id === deckB[i].id) samePos++;
  }
  assert.ok(samePos < 25, `Expected genuinely mixed shuffles, got ${samePos} identical positions`);
});

test('2-player Reverse acts like Skip (same player keeps turn)', () => {
  const state = createInitialGameState();
  state.players.push(makePlayer('p1', 'Alice'), makePlayer('p2', 'Bob'));
  startRound(state);
  state.currentTurnIndex = 0;
  state.activeColor = 'red';
  state.discardPile = [{ id: 'top', color: 'red', value: '5' }];
  state.players[0].hand = [
    { id: 'rev1', color: 'red', value: 'reverse' },
    { id: 'keep1', color: 'red', value: '2' },
  ];

  const res = playCard(state, 'p1', 'rev1');
  assert.equal(res.ok, true);
  assert.equal(state.currentTurnIndex, 0);
  assert.equal(state.lastAction.type, 'reverse_skip');
});

test('stacking +2 -> +2 -> +4 forces +8 draw penalty on next player', () => {
  const state = createInitialGameState({ stacking: true });
  state.players.push(makePlayer('p1', 'A'), makePlayer('p2', 'B'), makePlayer('p3', 'C'));
  startRound(state);
  state.currentTurnIndex = 0;
  state.direction = 1;
  state.activeColor = 'blue';
  state.discardPile = [{ id: 't0', color: 'blue', value: '3' }];

  state.players[0].hand = [
    { id: 'a1', color: 'blue', value: 'draw2' },
    { id: 'a2', color: 'red', value: '1' },
  ];
  state.players[1].hand = [
    { id: 'b1', color: 'green', value: 'draw2' },
    { id: 'b2', color: 'yellow', value: '4' },
  ];
  state.players[2].hand = [
    { id: 'c1', color: 'wild', value: 'wild4' },
    { id: 'c2', color: 'red', value: '9' },
  ];

  assert.equal(playCard(state, 'p1', 'a1').ok, true);
  assert.equal(state.pendingDrawCount, 2);
  assert.equal(state.currentTurnIndex, 1);

  assert.equal(playCard(state, 'p2', 'b1').ok, true);
  assert.equal(state.pendingDrawCount, 4);
  assert.equal(state.currentTurnIndex, 2);

  assert.equal(playCard(state, 'p3', 'c1', 'yellow').ok, true);
  assert.equal(state.pendingDrawCount, 8);
  assert.equal(state.currentTurnIndex, 0);
  assert.equal(state.activeColor, 'yellow');

  // Player 1 cannot play red 1; must draw 8
  assert.equal(playCard(state, 'p1', 'a2').ok, false);
  const before = state.players[0].hand.length;
  const drawRes = drawAction(state, 'p1');
  assert.equal(drawRes.ok, true);
  assert.equal(drawRes.drawnCount, 8);
  assert.equal(state.players[0].hand.length, before + 8);
  assert.equal(state.pendingDrawCount, 0);
  assert.equal(state.currentTurnIndex, 1);
});

test('UNO shout protects player; forgetting UNO allows catch (+2 penalty)', () => {
  const state = createInitialGameState();
  state.players.push(makePlayer('p1', 'Alice'), makePlayer('p2', 'Bob'));
  startRound(state);
  state.currentTurnIndex = 0;
  state.activeColor = 'green';
  state.discardPile = [{ id: 'top', color: 'green', value: '4' }];
  state.players[0].hand = [
    { id: 'g1', color: 'green', value: '8' },
    { id: 'g2', color: 'blue', value: '9' },
  ];

  // Forget to call UNO before playing down to 1 card
  assert.equal(playCard(state, 'p1', 'g1').ok, true);
  assert.equal(state.unoVulnerablePlayerId, 'p1');

  // Bob catches Alice -> Alice draws 2 cards
  const catchRes = catchUno(state, 'p2', 'p1');
  assert.equal(catchRes.ok, true);
  assert.equal(state.players[0].hand.length, 3);
  assert.equal(state.unoVulnerablePlayerId, null);

  // Now Alice pre-calls UNO on 2 cards -> she is safe!
  state.currentTurnIndex = 0;
  state.players[0].hand = [
    { id: 'g3', color: 'green', value: '1' },
    { id: 'g4', color: 'green', value: '2' },
  ];
  assert.equal(callUno(state, 'p1').ok, true);
  assert.equal(playCard(state, 'p1', 'g3').ok, true);
  assert.equal(state.unoVulnerablePlayerId, null);
  assert.equal(catchUno(state, 'p2', 'p1').ok, false);
});

test('7-0 house rule swaps hands on 7 and rotates all hands on 0', () => {
  const state = createInitialGameState({ sevenZero: true });
  state.players.push(makePlayer('p1', 'A'), makePlayer('p2', 'B'), makePlayer('p3', 'C'));
  startRound(state);
  state.currentTurnIndex = 0;
  state.direction = 1;
  state.activeColor = 'red';
  state.discardPile = [{ id: 'top', color: 'red', value: '1' }];

  state.players[0].hand = [
    { id: 'seven', color: 'red', value: '7' },
    { id: 'a_hold', color: 'blue', value: '2' },
  ];
  state.players[1].hand = [{ id: 'b_hold', color: 'green', value: '3' }];
  state.players[2].hand = [{ id: 'c_hold', color: 'yellow', value: '4' }];

  assert.equal(playCard(state, 'p1', 'seven').ok, true);
  assert.equal(state.pendingSwapPlayerId, 'p1');
  assert.equal(chooseSwapTarget(state, 'p1', 'p3').ok, true);
  assert.equal(state.players[0].hand[0].id, 'c_hold');
  assert.equal(state.players[2].hand[0].id, 'a_hold');

  // Test 0 rotation clockwise
  state.currentTurnIndex = 1;
  state.activeColor = 'green';
  state.discardPile = [{ id: 'top2', color: 'green', value: '5' }];
  state.players[1].hand = [
    { id: 'zero', color: 'green', value: '0' },
    { id: 'b_zero', color: 'red', value: '8' },
  ];
  assert.equal(playCard(state, 'p2', 'zero').ok, true);
  // Hand from p0 -> p1, p1 -> p2, p2 -> p0
  assert.equal(state.players[1].hand[0].id, 'c_hold');
  assert.equal(state.players[2].hand[0].id, 'b_zero');
  assert.equal(state.players[0].hand[0].id, 'a_hold');
});

test('win calculation scores opponent cards and serializes private hands securely', () => {
  const state = createInitialGameState();
  state.players.push(makePlayer('p1', 'Winner'), makePlayer('p2', 'RunnerUp'));
  startRound(state);
  state.currentTurnIndex = 0;
  state.activeColor = 'yellow';
  state.discardPile = [{ id: 'top', color: 'yellow', value: '6' }];
  state.players[0].hand = [{ id: 'last', color: 'yellow', value: '9' }];
  state.players[1].hand = [
    { id: 'opp1', color: 'wild', value: 'wild4' }, // 50
    { id: 'opp2', color: 'blue', value: 'skip' }, // 20
    { id: 'opp3', color: 'red', value: '7' }, // 7
  ];

  // Before winning, p1 cannot see p2's hand!
  const midView = serializeStateForPlayer(state, 'p1', 'p1', 'ROOM1');
  assert.equal(midView.hand.length, 1);
  assert.equal(midView.players[1].hand, undefined);
  assert.equal(midView.players[1].cardCount, 3);

  const winRes = playCard(state, 'p1', 'last');
  assert.equal(winRes.ok, true);
  assert.equal(winRes.won, true);
  assert.equal(state.status, 'finished');
  assert.equal(state.winnerId, 'p1');
  assert.equal(state.roundPoints, 77);
  assert.equal(state.players[0].totalScore, 77);
  assert.equal(state.lastAction.card.id, 'last');
});

test('draw 1 playable card allows passing turn', () => {
  const state = createInitialGameState({ drawUntilPlayable: false });
  state.players.push(makePlayer('p1', 'A'), makePlayer('p2', 'B'));
  startRound(state);
  state.currentTurnIndex = 0;
  state.activeColor = 'red';
  state.discardPile = [{ id: 'top', color: 'red', value: '5' }];
  state.drawPile = [{ id: 'playable_draw', color: 'red', value: '9' }];

  const dRes = drawAction(state, 'p1');
  assert.equal(dRes.ok, true);
  assert.equal(dRes.canPlayDrawn, true);
  assert.equal(state.drawnCardId, 'playable_draw');
  assert.equal(state.currentTurnIndex, 0);

  const pRes = passTurn(state, 'p1');
  assert.equal(pRes.ok, true);
  assert.equal(state.drawnCardId, null);
  assert.equal(state.currentTurnIndex, 1);
});

// Live WebSocket + HTTP End-to-End Integration Test (up to 8 players, unique device IDs, name edit, reconnect!)
function connectClient(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    const waiters = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (waiters.length > 0) {
        const idx = waiters.findIndex((w) => w.predicate(msg));
        if (idx !== -1) {
          const [waiter] = waiters.splice(idx, 1);
          waiter.resolve(msg);
          return;
        }
      }
      queue.push(msg);
    });

    ws.waitFor = (predicate, timeoutMs = 4000) => {
      const qIdx = queue.findIndex(predicate);
      if (qIdx !== -1) {
        return Promise.resolve(queue.splice(qIdx, 1)[0]);
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('Timed out waiting for WS message')), timeoutMs);
        waiters.push({
          predicate,
          resolve: (m) => {
            clearTimeout(timer);
            res(m);
          },
        });
      });
    };

    ws.sendJson = (obj) => ws.send(JSON.stringify(obj));

    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

test('live server supports 8 unique device IDs, live name editing, gameplay, and session reconnect', async () => {
  const { server } = createUnoServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseHttp = `http://127.0.0.1:${port}`;
  const baseWs = `ws://127.0.0.1:${port}`;

  const sockets = [];
  try {
    // Check health, rebranded static HTML, AdSense endpoints, and required legal/rules pages
    const healthRes = await fetch(`${baseHttp}/api/health`);
    assert.equal(healthRes.status, 200);
    const htmlRes = await fetch(`${baseHttp}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('LastCard!'));

    for (const p of ['/api/ad-config', '/ads.txt', '/robots.txt', '/sitemap.xml', '/how-to-play.html', '/about.html', '/privacy.html']) {
      const r = await fetch(`${baseHttp}${p}`);
      assert.equal(r.status, 200, `Expected 200 OK for ${p}`);
    }

    // Host creates room
    const hostWs = await connectClient(baseWs);
    sockets.push(hostWs);
    hostWs.sendJson({ type: 'create_room', name: 'HostPlayer', avatar: '👑', sessionId: 'dev_host_001' });
    const hostJoined = await hostWs.waitFor((m) => m.type === 'joined');
    const roomCode = hostJoined.roomCode;
    assert.equal(roomCode.length, 6);

    // Preview endpoint works for invite links
    const previewRes = await fetch(`${baseHttp}/api/room/${roomCode}`);
    assert.equal(previewRes.status, 200);
    const previewJson = await previewRes.json();
    assert.equal(previewJson.room.playerCount, 1);
    assert.equal(previewJson.room.maxPlayers, 8);

    // 7 more devices join via room link -> total 8 unique player IDs!
    const playerIds = new Set([hostJoined.playerId]);
    for (let i = 2; i <= 8; i++) {
      const ws = await connectClient(baseWs);
      sockets.push(ws);
      ws.sendJson({
        type: 'join_room',
        roomCode,
        name: `Friend ${i}`,
        avatar: '😎',
        sessionId: `dev_friend_00${i}`,
      });
      const joined = await ws.waitFor((m) => m.type === 'joined');
      assert.ok(!playerIds.has(joined.playerId), 'Every device must get a unique player ID');
      playerIds.add(joined.playerId);
    }
    assert.equal(playerIds.size, 8);

    // 9th player is cleanly rejected (max 8!)
    const ninthWs = await connectClient(baseWs);
    sockets.push(ninthWs);
    ninthWs.sendJson({ type: 'join_room', roomCode, name: 'Ninth', sessionId: 'dev_friend_009' });
    const ninthErr = await ninthWs.waitFor((m) => m.type === 'error');
    assert.match(ninthErr.message, /full|8/i);

    // Friend 2 edits preferred name live!
    sockets[1].sendJson({ type: 'update_profile', name: 'SuperNova', avatar: '🚀' });
    const updatedState = await hostWs.waitFor(
      (m) => m.type === 'state' && m.state.players.some((p) => p.name === 'SuperNova' && p.avatar === '🚀')
    );
    assert.equal(updatedState.state.players.length, 8);

    // Host starts the 8-player match!
    hostWs.sendJson({ type: 'start_game' });
    const startedState = await hostWs.waitFor(
      (m) => m.type === 'state' && m.state.status === 'playing' && m.state.lastAction?.type === 'round_start'
    );
    assert.equal(startedState.state.hand.length, 7);
    assert.equal(startedState.state.players.every((p) => p.cardCount === 7), true);

    // Friend 2 disconnects and reconnects with same device sessionId -> keeps exact seat & hand!
    const f2OldId = updatedState.state.players[1].id;
    sockets[1].close();
    const f2Reconnected = await connectClient(baseWs);
    sockets.push(f2Reconnected);
    f2Reconnected.sendJson({
      type: 'join_room',
      roomCode,
      name: 'SuperNova',
      avatar: '🚀',
      sessionId: 'dev_friend_002',
    });
    const reconJoined = await f2Reconnected.waitFor((m) => m.type === 'joined');
    assert.equal(reconJoined.reconnected, true);
    assert.equal(reconJoined.playerId, f2OldId);

    // Fair shuffle seed proof is present on live state!
    assert.ok(startedState.state.shuffleProof && startedState.state.shuffleProof.length === 8);

    // WebRTC Voice Chat signaling between PC (host) and Mobile (Friend 2)
    hostWs.sendJson({ type: 'voice_join', muted: false });
    const hostPeers = await hostWs.waitFor((m) => m.type === 'voice_peers');
    assert.deepEqual(hostPeers.peers, []);

    f2Reconnected.sendJson({ type: 'voice_join', muted: false });
    const f2Peers = await f2Reconnected.waitFor((m) => m.type === 'voice_peers');
    assert.equal(f2Peers.peers.length, 1);
    assert.equal(f2Peers.peers[0].playerId, hostJoined.playerId);

    // Relay WebRTC SDP offer from Mobile -> PC
    f2Reconnected.sendJson({
      type: 'voice_signal',
      targetId: hostJoined.playerId,
      signal: { type: 'offer', sdp: { type: 'offer', sdp: 'v=0-mock-sdp' } },
    });
    const relayedOffer = await hostWs.waitFor((m) => m.type === 'voice_signal');
    assert.equal(relayedOffer.fromId, f2OldId);
    assert.equal(relayedOffer.signal.type, 'offer');

    // Relay firewall-proof WSS voice audio frame from Mobile -> PC (even to non-mic listeners!)
    f2Reconnected.sendJson({
      type: 'voice_audio',
      data: Buffer.alloc(64, 0x7f).toString('base64'),
      sr: 16000,
    });
    const relayedAudio = await hostWs.waitFor((m) => m.type === 'voice_audio' && m.fromId === f2OldId);
    assert.equal(relayedAudio.sr, 16000);
    assert.ok(relayedAudio.data.length > 0);

    // Mute sync & leave voice
    f2Reconnected.sendJson({ type: 'voice_mute', muted: true });
    const muteMsg = await hostWs.waitFor((m) => m.type === 'voice_peer_muted' && m.playerId === f2OldId);
    assert.equal(muteMsg.muted, true);

    f2Reconnected.sendJson({ type: 'voice_leave' });
    const leftMsg = await hostWs.waitFor((m) => m.type === 'voice_peer_left' && m.playerId === f2OldId);
    assert.equal(leftMsg.playerId, f2OldId);
  } finally {
    for (const ws of sockets) {
      try {
        ws.close();
      } catch {}
    }
    await new Promise((resolve) => server.close(resolve));
  }
});

test('turn timeout triggers Auto-Play until human player resumes manual control', async () => {
  const { server } = createUnoServer({
    turnTimeoutMs: 220,
    dealGraceMs: 0,
    botTurnDelayMs: 60,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseWs = `ws://127.0.0.1:${port}`;
  const sockets = [];

  try {
    const p1 = await connectClient(baseWs);
    const p2 = await connectClient(baseWs);
    sockets.push(p1, p2);

    p1.sendJson({ type: 'create_room', name: 'AfkHost', sessionId: 'afk_p1' });
    const j1 = await p1.waitFor((m) => m.type === 'joined');
    p2.sendJson({ type: 'join_room', roomCode: j1.roomCode, name: 'ActiveFriend', sessionId: 'afk_p2' });
    await p2.waitFor((m) => m.type === 'joined');

    // Start game: whoever goes first receives a live turn timer and will time out after 220ms
    p1.sendJson({ type: 'start_game' });
    const startState = await p1.waitFor((m) => m.type === 'state' && m.state.status === 'playing');
    assert.equal(startState.state.turnDurationMs, 220);
    assert.ok(startState.state.turnRemainingMs > 0);

    const firstActorId = startState.state.turnActorId;
    const firstClient = firstActorId === j1.playerId ? p1 : p2;

    // Wait for first player to time out and enter autoPlay: true while server plays their turn
    const timedOutState = await p1.waitFor(
      (m) =>
        m.type === 'state' &&
        m.state.players.some((pl) => pl.id === firstActorId && pl.autoPlay === true) &&
        m.state.lastAction?.seq > startState.state.lastAction.seq,
      3000
    );
    assert.equal(
      timedOutState.state.players.find((pl) => pl.id === firstActorId).autoPlay,
      true
    );

    // Wait for at least one more automated turn proving Auto-Play continues until player returns!
    const seqAfterFirstAuto = timedOutState.state.lastAction.seq;
    const continuedState = await p1.waitFor(
      (m) => m.type === 'state' && m.state.lastAction?.seq > seqAfterFirstAuto,
      3000
    );
    assert.ok(continuedState.state.lastAction.seq > seqAfterFirstAuto);

    // First player comes back and resumes manual control!
    firstClient.sendJson({ type: 'resume_manual' });
    const resumedState = await p1.waitFor(
      (m) =>
        m.type === 'state' &&
        m.state.players.some((pl) => pl.id === firstActorId && pl.autoPlay === false),
      3000
    );
    assert.equal(
      resumedState.state.players.find((pl) => pl.id === firstActorId).autoPlay,
      false
    );
  } finally {
    for (const ws of sockets) {
      try {
        ws.close();
      } catch {}
    }
    await new Promise((resolve) => server.close(resolve));
  }
});

test('public room search, automatic quick_play matchmaking, and automatic match start', async () => {
  const { server } = createUnoServer({
    autoStartReadyMs: 180,
    autoStartSoloBotMs: 5000,
    dealGraceMs: 0,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseHttp = `http://127.0.0.1:${port}`;
  const baseWs = `ws://127.0.0.1:${port}`;
  const sockets = [];

  try {
    // 1. Private room must NOT appear in /api/public-rooms search
    const privWs = await connectClient(baseWs);
    sockets.push(privWs);
    privWs.sendJson({ type: 'create_room', name: 'SecretHost', isPublic: false, sessionId: 'priv_1' });
    await privWs.waitFor((m) => m.type === 'joined');

    const emptyPublic = await (await fetch(`${baseHttp}/api/public-rooms`)).json();
    assert.equal(emptyPublic.rooms.length, 0);

    // 2. Online Player A clicks Quick Play -> opens a public auto-match table & appears in search!
    const pA = await connectClient(baseWs);
    sockets.push(pA);
    pA.sendJson({ type: 'quick_play', name: 'Rina', avatar: '🦊', sessionId: 'qp_a' });
    const jA = await pA.waitFor((m) => m.type === 'joined');

    const searchByName = await (await fetch(`${baseHttp}/api/public-rooms?q=Rina`)).json();
    assert.equal(searchByName.rooms.length, 1);
    assert.equal(searchByName.rooms[0].roomCode, jA.roomCode);
    assert.equal(searchByName.rooms[0].isPublic, true);

    // 3. Online Player B clicks Quick Play (no link!) -> automatically matches into Player A's room!
    const pB = await connectClient(baseWs);
    sockets.push(pB);
    pB.sendJson({ type: 'quick_play', name: 'Tariq', avatar: '🚀', sessionId: 'qp_b' });
    const jB = await pB.waitFor((m) => m.type === 'joined');
    assert.equal(jB.roomCode, jA.roomCode, 'Two online quick_play players must match into the same room');

    // 4. Match automatically starts after autoStartReadyMs without anyone clicking Start!
    const autoStarted = await pA.waitFor(
      (m) => m.type === 'state' && m.state.status === 'playing' && m.state.hand.length === 7,
      3000
    );
    assert.equal(autoStarted.state.players.length, 2);
    assert.equal(autoStarted.state.status, 'playing');
    assert.equal(autoStarted.state.turnDurationMs, 15000);

    // 5. Pause freezes game turns & timers, blocks plays, keeps voice live, and Resume unfreezes!
    pA.sendJson({ type: 'toggle_pause' });
    const pausedState = await pA.waitFor((m) => m.type === 'state' && m.state.paused === true, 3000);
    assert.equal(pausedState.state.pausedByName, 'Rina');

    // Attempt draw while paused -> cleanly rejected
    pA.sendJson({ type: 'draw_card' });
    const pauseErr = await pA.waitFor((m) => m.type === 'error', 3000);
    assert.match(pauseErr.message, /paused/i);

    // Voice STILL works while paused!
    pA.sendJson({ type: 'voice_join', muted: false });
    await pA.waitFor((m) => m.type === 'voice_peers');
    pA.sendJson({ type: 'voice_audio', data: Buffer.alloc(64, 0x66).toString('base64'), sr: 16000 });
    const voiceDuringPause = await pB.waitFor((m) => m.type === 'voice_audio', 3000);
    assert.equal(voiceDuringPause.sr, 16000);

    // Resume game
    pB.sendJson({ type: 'toggle_pause' });
    const resumed = await pA.waitFor(
      (m) => m.type === 'state' && m.state.status === 'playing' && m.state.paused === false && m.state.turnRemainingMs > 0,
      3000
    );
    assert.equal(resumed.state.paused, false);
    assert.ok(resumed.state.turnRemainingMs > 0);
  } finally {
    for (const ws of sockets) {
      try {
        ws.close();
      } catch {}
    }
    await new Promise((resolve) => server.close(resolve));
  }
});

test('SEO endpoints, structured data, and dynamic Google Search Console verification work cleanly', async () => {
  const prevTag = process.env.GOOGLE_SITE_VERIFICATION;
  const prevFile = process.env.GOOGLE_VERIFICATION_FILE;
  process.env.GOOGLE_SITE_VERIFICATION = '<meta name="google-site-verification" content="testToken_123-XYZ" />';
  process.env.GOOGLE_VERIFICATION_FILE = 'googleabcdef123456.html';

  const { server } = createUnoServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseHttp = `http://127.0.0.1:${port}`;

  try {
    const robotsRes = await fetch(`${baseHttp}/robots.txt`);
    assert.equal(robotsRes.status, 200);
    const robotsTxt = await robotsRes.text();
    assert.match(robotsTxt, /Allow:\s*\//);
    assert.match(robotsTxt, /Sitemap:\s*https?:\/\/.+\/sitemap\.xml/);

    const sitemapRes = await fetch(`${baseHttp}/sitemap.xml`);
    assert.equal(sitemapRes.status, 200);
    const sitemapXml = await sitemapRes.text();
    assert.match(sitemapXml, /how-to-play\.html/);
    assert.match(sitemapXml, /<priority>1\.0<\/priority>/);

    const homeRes = await fetch(`${baseHttp}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /<meta name="google-site-verification" content="testToken_123-XYZ" \/>/);
    assert.match(homeHtml, /"@type":\s*"VideoGame"/);
    assert.match(homeHtml, /og:image/);
    assert.match(homeHtml, /rel="canonical"/);

    const verifyFileRes = await fetch(`${baseHttp}/googleabcdef123456.html`);
    assert.equal(verifyFileRes.status, 200);
    assert.equal(await verifyFileRes.text(), 'google-site-verification: googleabcdef123456.html');
  } finally {
    if (prevTag === undefined) delete process.env.GOOGLE_SITE_VERIFICATION;
    else process.env.GOOGLE_SITE_VERIFICATION = prevTag;
    if (prevFile === undefined) delete process.env.GOOGLE_VERIFICATION_FILE;
    else process.env.GOOGLE_VERIFICATION_FILE = prevFile;
    await new Promise((resolve) => server.close(resolve));
  }
});
