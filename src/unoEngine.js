import crypto from 'node:crypto';

export const COLORS = ['red', 'blue', 'green', 'yellow'];
export const NUMBER_VALUES = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
export const ACTION_VALUES = ['skip', 'reverse', 'draw2'];
export const WILD_VALUES = ['wild', 'wild4'];

export const DEFAULT_SETTINGS = {
  stacking: true,
  drawUntilPlayable: false,
  sevenZero: false,
  startingCards: 7,
};

export function createDeck() {
  const deck = [];
  let idCounter = 1;

  for (const color of COLORS) {
    deck.push({ id: `c_${idCounter++}`, color, value: '0' });
    for (const val of ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'skip', 'reverse', 'draw2']) {
      deck.push({ id: `c_${idCounter++}`, color, value: val });
      deck.push({ id: `c_${idCounter++}`, color, value: val });
    }
  }

  for (let i = 0; i < 4; i++) {
    deck.push({ id: `c_${idCounter++}`, color: 'wild', value: 'wild' });
    deck.push({ id: `c_${idCounter++}`, color: 'wild', value: 'wild4' });
  }

  return shuffle(deck);
}

export function shuffle(list) {
  // Multi-pass cryptographic casino shuffle:
  // 1) 7 Gilbert-Shannon-Reeds riffle shuffles (mathematically mixes deck)
  // 2) Random deck cut
  // 3) Unbiased CSPRNG Fisher-Yates pass for exact uniform 1/n! distribution
  let arr = [...list];
  const n = arr.length;
  if (n <= 1) return arr;

  for (let pass = 0; pass < 7; pass++) {
    // Binomial-like cut near midpoint
    let cut = Math.floor(n / 2) + crypto.randomInt(-Math.min(6, Math.floor(n / 4) + 1), Math.min(7, Math.floor(n / 4) + 2));
    cut = Math.max(1, Math.min(n - 1, cut));
    let left = arr.slice(0, cut);
    let right = arr.slice(cut);
    const merged = [];
    let li = 0;
    let ri = 0;
    while (li < left.length || ri < right.length) {
      const remLeft = left.length - li;
      const remRight = right.length - ri;
      if (remLeft === 0) {
        merged.push(right[ri++]);
      } else if (remRight === 0) {
        merged.push(left[li++]);
      } else if (crypto.randomInt(0, remLeft + remRight) < remLeft) {
        merged.push(left[li++]);
      } else {
        merged.push(right[ri++]);
      }
    }
    arr = merged;
  }

  // Random casino cut
  const cutPoint = crypto.randomInt(0, n);
  arr = [...arr.slice(cutPoint), ...arr.slice(0, cutPoint)];

  // Final unbiased CSPRNG Fisher-Yates pass
  for (let i = n - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function generateShuffleProof(deck) {
  const hash = crypto
    .createHash('sha256')
    .update(deck.map((c) => c.id).join(',') + ':' + crypto.randomBytes(8).toString('hex'))
    .digest('hex');
  return hash.slice(0, 8).toUpperCase();
}

export function cardPoints(card) {
  if (card.color === 'wild') return 50;
  if (ACTION_VALUES.includes(card.value)) return 20;
  return parseInt(card.value, 10) || 0;
}

export function createInitialGameState(settings = {}) {
  return {
    status: 'lobby', // 'lobby' | 'playing' | 'finished'
    settings: sanitizeSettings(settings),
    players: [],
    drawPile: [],
    discardPile: [],
    activeColor: 'red',
    direction: 1,
    currentTurnIndex: 0,
    pendingDrawCount: 0,
    pendingDrawType: null, // 'draw2' | 'wild4' | null
    drawnCardId: null,
    pendingSwapPlayerId: null,
    unoVulnerablePlayerId: null,
    winnerId: null,
    roundPoints: 0,
    roundNumber: 0,
    shuffleProof: null,
    seq: 0,
    lastAction: null,
    turnStartedAt: Date.now(),
  };
}

export function sanitizeSettings(raw = {}) {
  const startingCards = [5, 7, 10].includes(Number(raw.startingCards))
    ? Number(raw.startingCards)
    : DEFAULT_SETTINGS.startingCards;
  return {
    stacking: raw.stacking !== undefined ? Boolean(raw.stacking) : DEFAULT_SETTINGS.stacking,
    drawUntilPlayable:
      raw.drawUntilPlayable !== undefined
        ? Boolean(raw.drawUntilPlayable)
        : DEFAULT_SETTINGS.drawUntilPlayable,
    sevenZero: raw.sevenZero !== undefined ? Boolean(raw.sevenZero) : DEFAULT_SETTINGS.sevenZero,
    startingCards,
  };
}

function nextIndex(state, fromIndex = state.currentTurnIndex, steps = 1) {
  const count = state.players.length;
  if (count === 0) return 0;
  return (((fromIndex + state.direction * steps) % count) + count) % count;
}

function drawOneCard(state) {
  if (state.drawPile.length === 0) {
    if (state.discardPile.length <= 1) {
      return null;
    }
    const topCard = state.discardPile[state.discardPile.length - 1];
    const recycled = state.discardPile.slice(0, -1);
    state.discardPile = [topCard];
    state.drawPile = shuffle(recycled);
  }
  return state.drawPile.pop() || null;
}

function drawCards(state, count) {
  const drawn = [];
  for (let i = 0; i < count; i++) {
    const c = drawOneCard(state);
    if (!c) break;
    drawn.push(c);
  }
  return drawn;
}

function recordAction(state, action) {
  state.seq += 1;
  state.lastAction = {
    ...action,
    seq: state.seq,
    timestamp: Date.now(),
  };
}

export function startRound(state) {
  if (state.players.length < 2) {
    return { ok: false, error: 'Need at least 2 players to start.' };
  }

  const deck = createDeck();
  state.shuffleProof = generateShuffleProof(deck);
  state.drawPile = deck;
  state.discardPile = [];
  state.direction = 1;
  state.pendingDrawCount = 0;
  state.pendingDrawType = null;
  state.drawnCardId = null;
  state.pendingSwapPlayerId = null;
  state.unoVulnerablePlayerId = null;
  state.winnerId = null;
  state.roundPoints = 0;
  state.roundNumber += 1;

  for (const player of state.players) {
    player.hand = [];
    player.calledUno = false;
  }

  const dealCount = state.settings.startingCards || 7;
  for (let r = 0; r < dealCount; r++) {
    for (const player of state.players) {
      const card = drawOneCard(state);
      if (card) player.hand.push(card);
    }
  }

  // Flip a clean starting number card so nobody gets skipped/+2 on turn 0
  let starter = null;
  const rejected = [];
  while (state.drawPile.length > 0) {
    const candidate = state.drawPile.pop();
    if (candidate.color !== 'wild' && NUMBER_VALUES.includes(candidate.value)) {
      starter = candidate;
      break;
    }
    rejected.push(candidate);
  }
  if (!starter) {
    // Fallback if somehow only non-number cards remained
    starter = rejected.pop() || { id: 'c_fallback', color: 'red', value: '0' };
  }
  if (rejected.length > 0) {
    state.drawPile = shuffle([...state.drawPile, ...rejected]);
  }

  state.discardPile.push(starter);
  state.activeColor = starter.color === 'wild' ? COLORS[crypto.randomInt(0, 4)] : starter.color;
  state.currentTurnIndex = crypto.randomInt(0, state.players.length);
  state.status = 'playing';
  state.turnStartedAt = Date.now();

  const firstPlayer = state.players[state.currentTurnIndex];
  recordAction(state, {
    type: 'round_start',
    actorId: firstPlayer.id,
    actorName: firstPlayer.name,
    card: starter,
    chosenColor: state.activeColor,
    shuffleProof: state.shuffleProof,
  });

  return { ok: true };
}

export function getTopDiscard(state) {
  return state.discardPile[state.discardPile.length - 1] || null;
}

export function canPlayCard(state, playerIndex, card) {
  if (state.status !== 'playing') return false;
  if (playerIndex !== state.currentTurnIndex) return false;
  if (state.pendingSwapPlayerId) return false;
  if (!card) return false;

  if (state.drawnCardId && card.id !== state.drawnCardId) {
    return false;
  }

  if (state.pendingDrawCount > 0) {
    if (!state.settings.stacking) return false;
    if (state.pendingDrawType === 'draw2') {
      return card.value === 'draw2' || card.value === 'wild4';
    }
    if (state.pendingDrawType === 'wild4') {
      return card.value === 'wild4';
    }
    return false;
  }

  const top = getTopDiscard(state);
  if (!top) return true;
  if (card.color === 'wild') return true;
  if (card.color === state.activeColor) return true;
  if (card.value === top.value) return true;
  return false;
}

export function getPlayableCardIds(state, playerId) {
  const idx = state.players.findIndex((p) => p.id === playerId);
  if (idx === -1 || idx !== state.currentTurnIndex || state.status !== 'playing') {
    return [];
  }
  return state.players[idx].hand
    .filter((card) => canPlayCard(state, idx, card))
    .map((card) => card.id);
}

function finishRound(state, winner, winningCard = null) {
  let points = 0;
  for (const p of state.players) {
    if (p.id === winner.id) continue;
    for (const c of p.hand) {
      points += cardPoints(c);
    }
  }
  winner.totalScore = (winner.totalScore || 0) + points;
  state.status = 'finished';
  state.winnerId = winner.id;
  state.roundPoints = points;
  state.pendingDrawCount = 0;
  state.pendingDrawType = null;
  state.drawnCardId = null;
  state.pendingSwapPlayerId = null;
  state.unoVulnerablePlayerId = null;

  recordAction(state, {
    type: 'win',
    actorId: winner.id,
    actorName: winner.name,
    card: winningCard,
    chosenColor: state.activeColor,
    points,
  });
}

export function playCard(state, playerId, cardId, chosenColor = null) {
  if (state.status !== 'playing') {
    return { ok: false, error: 'Game is not currently active.' };
  }
  if (state.pendingSwapPlayerId) {
    return { ok: false, error: 'Waiting for a 7-swap target selection.' };
  }

  const playerIndex = state.players.findIndex((p) => p.id === playerId);
  if (playerIndex === -1) return { ok: false, error: 'Player not found.' };
  if (playerIndex !== state.currentTurnIndex) {
    return { ok: false, error: 'It is not your turn.' };
  }

  const player = state.players[playerIndex];
  const cardIndex = player.hand.findIndex((c) => c.id === cardId);
  if (cardIndex === -1) return { ok: false, error: 'Card not in hand.' };

  const card = player.hand[cardIndex];
  if (!canPlayCard(state, playerIndex, card)) {
    return { ok: false, error: 'That card cannot be played right now.' };
  }

  if (card.color === 'wild') {
    if (!COLORS.includes(chosenColor)) {
      return { ok: false, error: 'Please choose a valid wild color.' };
    }
  }

  // Once the next player plays a card, any previous player's uncalled UNO window expires
  if (state.unoVulnerablePlayerId && state.unoVulnerablePlayerId !== player.id) {
    state.unoVulnerablePlayerId = null;
  }

  // Remove card from hand and place on discard pile
  player.hand.splice(cardIndex, 1);
  state.discardPile.push(card);
  state.drawnCardId = null;
  state.activeColor = card.color === 'wild' ? chosenColor : card.color;

  // Track UNO vulnerability when dropping to 1 card
  if (player.hand.length === 1) {
    if (player.calledUno) {
      state.unoVulnerablePlayerId = null;
    } else {
      state.unoVulnerablePlayerId = player.id;
    }
  } else {
    player.calledUno = false;
    if (state.unoVulnerablePlayerId === player.id) {
      state.unoVulnerablePlayerId = null;
    }
  }

  // Check immediate win on 0 cards
  if (player.hand.length === 0) {
    // Apply final +2 / +4 cards to next player before tallying points (official rule)
    if (card.value === 'draw2' || card.value === 'wild4') {
      const bonusDraw = (state.pendingDrawCount || 0) + (card.value === 'draw2' ? 2 : 4);
      const victim = state.players[nextIndex(state, playerIndex, 1)];
      if (victim && victim.id !== player.id) {
        victim.hand.push(...drawCards(state, bonusDraw));
      }
    }
    finishRound(state, player, card);
    return { ok: true, won: true };
  }

  const playerCount = state.players.length;
  let actionType = 'play';
  let targetPlayer = null;
  let drawAmount = 0;

  // Apply special card effects
  if (card.value === 'skip') {
    targetPlayer = state.players[nextIndex(state, playerIndex, 1)];
    state.currentTurnIndex = nextIndex(state, playerIndex, 2);
    actionType = 'skip';
  } else if (card.value === 'reverse') {
    state.direction *= -1;
    if (playerCount === 2) {
      // Official 2-player rule: Reverse acts like Skip
      targetPlayer = state.players[nextIndex(state, playerIndex, 1)];
      state.currentTurnIndex = playerIndex;
      actionType = 'reverse_skip';
    } else {
      state.currentTurnIndex = nextIndex(state, playerIndex, 1);
      actionType = 'reverse';
    }
  } else if (card.value === 'draw2') {
    if (state.settings.stacking) {
      state.pendingDrawCount += 2;
      state.pendingDrawType = 'draw2';
      state.currentTurnIndex = nextIndex(state, playerIndex, 1);
      actionType = 'stack_draw2';
      drawAmount = state.pendingDrawCount;
    } else {
      const victimIndex = nextIndex(state, playerIndex, 1);
      targetPlayer = state.players[victimIndex];
      const drawn = drawCards(state, 2);
      targetPlayer.hand.push(...drawn);
      targetPlayer.calledUno = false;
      state.currentTurnIndex = nextIndex(state, playerIndex, 2);
      actionType = 'draw2';
      drawAmount = drawn.length;
    }
  } else if (card.value === 'wild4') {
    if (state.settings.stacking) {
      state.pendingDrawCount += 4;
      state.pendingDrawType = 'wild4';
      state.currentTurnIndex = nextIndex(state, playerIndex, 1);
      actionType = 'stack_wild4';
      drawAmount = state.pendingDrawCount;
    } else {
      const victimIndex = nextIndex(state, playerIndex, 1);
      targetPlayer = state.players[victimIndex];
      const drawn = drawCards(state, 4);
      targetPlayer.hand.push(...drawn);
      targetPlayer.calledUno = false;
      state.currentTurnIndex = nextIndex(state, playerIndex, 2);
      actionType = 'wild4';
      drawAmount = drawn.length;
    }
  } else if (card.value === 'wild') {
    state.currentTurnIndex = nextIndex(state, playerIndex, 1);
    actionType = 'wild';
  } else if (state.settings.sevenZero && card.value === '0') {
    // Rotate all hands in the direction of play
    rotateAllHands(state);
    state.currentTurnIndex = nextIndex(state, playerIndex, 1);
    actionType = 'rotate_zero';
  } else if (state.settings.sevenZero && card.value === '7') {
    if (playerCount === 2) {
      const otherIndex = nextIndex(state, playerIndex, 1);
      targetPlayer = state.players[otherIndex];
      swapHands(state, player, targetPlayer);
      state.currentTurnIndex = otherIndex;
      actionType = 'swap_seven';
    } else {
      // Wait for player to pick swap target
      state.pendingSwapPlayerId = player.id;
      actionType = 'choose_swap';
    }
  } else {
    state.currentTurnIndex = nextIndex(state, playerIndex, 1);
    actionType = 'play';
  }

  state.turnStartedAt = Date.now();
  recordAction(state, {
    type: actionType,
    actorId: player.id,
    actorName: player.name,
    card,
    chosenColor: state.activeColor,
    count: drawAmount || undefined,
    targetId: targetPlayer?.id,
    targetName: targetPlayer?.name,
  });

  return { ok: true, won: false };
}

function swapHands(state, playerA, playerB) {
  const temp = playerA.hand;
  playerA.hand = playerB.hand;
  playerB.hand = temp;
  playerA.calledUno = playerA.hand.length === 1;
  playerB.calledUno = playerB.hand.length === 1;
  state.unoVulnerablePlayerId = null;
}

function rotateAllHands(state) {
  const n = state.players.length;
  if (n < 2) return;
  const hands = state.players.map((p) => p.hand);
  for (let i = 0; i < n; i++) {
    const dest = (((i + state.direction) % n) + n) % n;
    state.players[dest].hand = hands[i];
    state.players[dest].calledUno = state.players[dest].hand.length === 1;
  }
  state.unoVulnerablePlayerId = null;
}

export function chooseSwapTarget(state, playerId, targetId) {
  if (state.status !== 'playing') return { ok: false, error: 'Game is not active.' };
  if (state.pendingSwapPlayerId !== playerId) {
    return { ok: false, error: 'No hand swap pending for you.' };
  }
  if (playerId === targetId) {
    return { ok: false, error: 'Choose another player to swap with.' };
  }
  const actor = state.players.find((p) => p.id === playerId);
  const target = state.players.find((p) => p.id === targetId);
  if (!actor || !target) return { ok: false, error: 'Player not found.' };

  swapHands(state, actor, target);
  state.pendingSwapPlayerId = null;
  state.currentTurnIndex = nextIndex(state, state.currentTurnIndex, 1);
  state.turnStartedAt = Date.now();

  recordAction(state, {
    type: 'swap_seven',
    actorId: actor.id,
    actorName: actor.name,
    targetId: target.id,
    targetName: target.name,
  });

  return { ok: true };
}

export function drawAction(state, playerId) {
  if (state.status !== 'playing') {
    return { ok: false, error: 'Game is not currently active.' };
  }
  if (state.pendingSwapPlayerId) {
    return { ok: false, error: 'Waiting for a 7-swap target selection.' };
  }

  const playerIndex = state.players.findIndex((p) => p.id === playerId);
  if (playerIndex === -1) return { ok: false, error: 'Player not found.' };
  if (playerIndex !== state.currentTurnIndex) {
    return { ok: false, error: 'It is not your turn.' };
  }

  const player = state.players[playerIndex];

  // Clear previous player's uncalled UNO window when next player draws
  if (state.unoVulnerablePlayerId && state.unoVulnerablePlayerId !== player.id) {
    state.unoVulnerablePlayerId = null;
  }

  // Case 1: Accepting a stacked +2/+4 draw penalty
  if (state.pendingDrawCount > 0) {
    const count = state.pendingDrawCount;
    const drawn = drawCards(state, count);
    player.hand.push(...drawn);
    player.calledUno = false;
    state.pendingDrawCount = 0;
    state.pendingDrawType = null;
    state.drawnCardId = null;
    state.currentTurnIndex = nextIndex(state, playerIndex, 1);
    state.turnStartedAt = Date.now();

    recordAction(state, {
      type: 'draw_penalty',
      actorId: player.id,
      actorName: player.name,
      count: drawn.length,
    });
    return { ok: true, drawnCount: drawn.length, canPlayDrawn: false };
  }

  // Cannot draw twice in a single turn if already holding a playable drawn card
  if (state.drawnCardId) {
    return { ok: false, error: 'Play the drawn card or pass your turn.' };
  }

  // Case 2: Draw until playable house rule
  if (state.settings.drawUntilPlayable) {
    const drawn = [];
    let playableCard = null;
    const maxSafety = 108;
    for (let i = 0; i < maxSafety; i++) {
      const card = drawOneCard(state);
      if (!card) break;
      player.hand.push(card);
      drawn.push(card);
      if (canPlayCard(state, playerIndex, card)) {
        playableCard = card;
        break;
      }
    }
    player.calledUno = false;

    if (playableCard) {
      state.drawnCardId = playableCard.id;
      recordAction(state, {
        type: 'draw_playable',
        actorId: player.id,
        actorName: player.name,
        count: drawn.length,
      });
      return { ok: true, drawnCount: drawn.length, canPlayDrawn: true };
    }

    // No playable cards left anywhere in deck
    state.currentTurnIndex = nextIndex(state, playerIndex, 1);
    state.turnStartedAt = Date.now();
    recordAction(state, {
      type: 'draw',
      actorId: player.id,
      actorName: player.name,
      count: drawn.length,
    });
    return { ok: true, drawnCount: drawn.length, canPlayDrawn: false };
  }

  // Case 3: Official UNO — draw 1 card; if playable, let player play it or pass
  const card = drawOneCard(state);
  if (!card) {
    state.currentTurnIndex = nextIndex(state, playerIndex, 1);
    state.turnStartedAt = Date.now();
    recordAction(state, {
      type: 'pass',
      actorId: player.id,
      actorName: player.name,
    });
    return { ok: true, drawnCount: 0, canPlayDrawn: false };
  }

  player.hand.push(card);
  player.calledUno = false;

  if (canPlayCard(state, playerIndex, card)) {
    state.drawnCardId = card.id;
    recordAction(state, {
      type: 'draw_playable',
      actorId: player.id,
      actorName: player.name,
      count: 1,
    });
    return { ok: true, drawnCount: 1, canPlayDrawn: true };
  }

  state.currentTurnIndex = nextIndex(state, playerIndex, 1);
  state.turnStartedAt = Date.now();
  recordAction(state, {
    type: 'draw',
    actorId: player.id,
    actorName: player.name,
    count: 1,
  });
  return { ok: true, drawnCount: 1, canPlayDrawn: false };
}

export function passTurn(state, playerId) {
  if (state.status !== 'playing') return { ok: false, error: 'Game is not active.' };
  const playerIndex = state.players.findIndex((p) => p.id === playerId);
  if (playerIndex !== state.currentTurnIndex) {
    return { ok: false, error: 'It is not your turn.' };
  }
  if (!state.drawnCardId) {
    return { ok: false, error: 'You must draw a card before passing.' };
  }

  const player = state.players[playerIndex];
  state.drawnCardId = null;
  state.currentTurnIndex = nextIndex(state, playerIndex, 1);
  state.turnStartedAt = Date.now();

  recordAction(state, {
    type: 'pass',
    actorId: player.id,
    actorName: player.name,
  });

  return { ok: true };
}

export function callUno(state, playerId) {
  if (state.status !== 'playing') return { ok: false, error: 'Game is not active.' };
  const playerIndex = state.players.findIndex((p) => p.id === playerId);
  if (playerIndex === -1) return { ok: false, error: 'Player not found.' };

  const player = state.players[playerIndex];
  const canPreCall = playerIndex === state.currentTurnIndex && player.hand.length === 2;
  const canSaveSelf = player.hand.length === 1 && state.unoVulnerablePlayerId === player.id;

  if (!canPreCall && !canSaveSelf) {
    return { ok: false, error: 'You can only shout LAST! when down to 1 or 2 cards.' };
  }

  if (player.calledUno && state.unoVulnerablePlayerId !== player.id) {
    return { ok: true, alreadyCalled: true };
  }

  player.calledUno = true;
  if (state.unoVulnerablePlayerId === player.id) {
    state.unoVulnerablePlayerId = null;
  }

  recordAction(state, {
    type: 'uno_call',
    actorId: player.id,
    actorName: player.name,
  });

  return { ok: true };
}

export function catchUno(state, catcherId, targetId = null) {
  if (state.status !== 'playing') return { ok: false, error: 'Game is not active.' };
  const vulnerableId = state.unoVulnerablePlayerId;
  if (!vulnerableId) return { ok: false, error: 'Nobody can be caught right now.' };
  if (targetId && targetId !== vulnerableId) {
    return { ok: false, error: 'That player is safe.' };
  }
  if (catcherId === vulnerableId) {
    return { ok: false, error: 'You cannot catch yourself!' };
  }

  const catcher = state.players.find((p) => p.id === catcherId);
  const victim = state.players.find((p) => p.id === vulnerableId);
  if (!catcher || !victim) return { ok: false, error: 'Player not found.' };

  const drawn = drawCards(state, 2);
  victim.hand.push(...drawn);
  victim.calledUno = false;
  state.unoVulnerablePlayerId = null;

  recordAction(state, {
    type: 'uno_caught',
    actorId: catcher.id,
    actorName: catcher.name,
    targetId: victim.id,
    targetName: victim.name,
    count: drawn.length,
  });

  return { ok: true, drawnCount: drawn.length };
}

export function chooseBotAction(state, botId) {
  if (state.status !== 'playing') return null;

  // Handle pending 7-swap
  if (state.pendingSwapPlayerId === botId) {
    const others = state.players.filter((p) => p.id !== botId);
    others.sort((a, b) => a.hand.length - b.hand.length);
    if (others.length > 0) {
      return { type: 'choose_swap', targetId: others[0].id };
    }
  }

  const botIndex = state.players.findIndex((p) => p.id === botId);
  if (botIndex === -1 || botIndex !== state.currentTurnIndex) return null;

  const bot = state.players[botIndex];
  const playable = bot.hand.filter((c) => canPlayCard(state, botIndex, c));

  if (playable.length === 0) {
    if (state.drawnCardId) return { type: 'pass' };
    return { type: 'draw' };
  }

  // Pick smartest card
  const nextPlayer = state.players[nextIndex(state, botIndex, 1)];
  const nextLow = nextPlayer && nextPlayer.hand.length <= 2;

  const scored = playable.map((card) => {
    let score = 0;
    if (card.color !== 'wild') {
      score += 30; // Prefer non-wilds first
      if (card.value === 'draw2') score += nextLow ? 40 : 12;
      else if (card.value === 'skip' || card.value === 'reverse') score += nextLow ? 32 : 10;
      else score += (parseInt(card.value, 10) || 0); // Dump higher-point numbers first
    } else if (card.value === 'wild') {
      score += 8;
    } else if (card.value === 'wild4') {
      score += nextLow ? 28 : 2;
    }
    return { card, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const chosen = scored[0].card;

  let chosenColor = null;
  if (chosen.color === 'wild') {
    const counts = { red: 0, blue: 0, green: 0, yellow: 0 };
    for (const c of bot.hand) {
      if (c.id !== chosen.id && COLORS.includes(c.color)) {
        counts[c.color] += 1;
      }
    }
    chosenColor = COLORS.reduce((best, col) => (counts[col] > counts[best] ? col : best), COLORS[0]);
  }

  // 88% chance bot remembers to call UNO before playing down to 1 card
  const shouldCallUno = bot.hand.length === 2 && !bot.calledUno && Math.random() < 0.88;

  return {
    type: 'play',
    cardId: chosen.id,
    chosenColor,
    callUnoFirst: shouldCallUno,
  };
}

export function serializeStateForPlayer(state, viewerId, hostId, roomCode) {
  const viewerIndex = state.players.findIndex((p) => p.id === viewerId);
  const viewer = viewerIndex >= 0 ? state.players[viewerIndex] : null;
  const playableCardIds = viewer ? getPlayableCardIds(state, viewerId) : [];

  const canCallUno = Boolean(
    viewer &&
      state.status === 'playing' &&
      ((viewerIndex === state.currentTurnIndex && viewer.hand.length === 2 && !viewer.calledUno) ||
        (viewer.hand.length === 1 && state.unoVulnerablePlayerId === viewer.id))
  );

  const canPass = Boolean(
    viewer &&
      state.status === 'playing' &&
      viewerIndex === state.currentTurnIndex &&
      state.drawnCardId
  );

  return {
    roomCode,
    hostId,
    viewerId,
    status: state.status,
    settings: state.settings,
    activeColor: state.activeColor,
    direction: state.direction,
    currentTurnIndex: state.currentTurnIndex,
    currentTurnPlayerId: state.players[state.currentTurnIndex]?.id || null,
    drawPileCount: state.drawPile.length,
    discardTopCards: state.discardPile.slice(-5),
    discardCount: state.discardPile.length,
    pendingDrawCount: state.pendingDrawCount,
    pendingDrawType: state.pendingDrawType,
    drawnCardId: viewerIndex === state.currentTurnIndex ? state.drawnCardId : null,
    pendingSwapPlayerId: state.pendingSwapPlayerId,
    unoVulnerablePlayerId: state.unoVulnerablePlayerId,
    winnerId: state.winnerId,
    roundPoints: state.roundPoints,
    roundNumber: state.roundNumber,
    shuffleProof: state.shuffleProof,
    lastAction: state.lastAction,
    canCallUno,
    canPass,
    playableCardIds,
    hand: viewer ? viewer.hand : [],
    players: state.players.map((p, index) => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      isBot: p.isBot,
      connected: p.connected,
      cardCount: p.hand.length,
      calledUno: p.calledUno,
      totalScore: p.totalScore || 0,
      isHost: p.id === hostId,
      isCurrentTurn: state.status === 'playing' && index === state.currentTurnIndex,
      isUnoVulnerable: state.unoVulnerablePlayerId === p.id,
    })),
  };
}
