// Teri game engine.
// Pure game logic: no DOM, no network. The host's device runs every action
// through applyAction(); everyone else only ever sees publicView() plus their
// own hand, so nobody can peek at other players' cards.

export const SUITS = ['S', 'D', 'C', 'H']; // also the hand sort order
export const SUIT_SYMBOL = { S: '♠', D: '♦', C: '♣', H: '♥' };
export const SUIT_NAME = { S: 'Spades', D: 'Diamonds', C: 'Clubs', H: 'Hearts' };
export const RANKS = ['A', 'K', 'Q', 'J', '10', '9', '8']; // high to low
export const RANK_VALUE = { A: 14, K: 13, Q: 12, J: 11, 10: 10, 9: 9, 8: 8 };

export const HAND_SIZE = 25;
export const MIN_BID = 14;
export const MAX_BID = 25;
export const TARGET_SUM = 26; // bidding team needs N, the other team needs 26 - N
export const RACE_TARGET = 13; // nobody bid: first team to 13
export const CHALLENGE_MULTIPLIER = 4;
export const TEAM_NAMES = ['Team A', 'Team B'];

export const suitOf = (card) => card.slice(-1);
export const rankOf = (card) => card.slice(0, -1);
export const valueOf = (card) => RANK_VALUE[rankOf(card)];
export const teamOf = (seat) => seat % 2; // seats alternate teams around the table
export const cardLabel = (card) => rankOf(card) + SUIT_SYMBOL[suitOf(card)];

export function sortHand(cards) {
  return [...cards].sort(
    (a, b) => SUITS.indexOf(suitOf(a)) - SUITS.indexOf(suitOf(b)) || valueOf(b) - valueOf(a)
  );
}

// ---------------------------------------------------------------- randomness

// Cryptographically secure, unbiased integers in [0, max).
export function secureRng() {
  const buf = new Uint32Array(1);
  return {
    int(max) {
      const limit = Math.floor(0x100000000 / max) * max; // rejection sampling removes modulo bias
      let x;
      do {
        globalThis.crypto.getRandomValues(buf);
        x = buf[0];
      } while (x >= limit);
      return x % max;
    },
  };
}

// Deterministic generator, used only by the tests.
export function seededRng(seed = 1) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { int: (max) => Math.floor(next() * max) };
}

export function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------------------------------------------------------------- the deck

// One 8-to-Ace deck per player: A, K, Q, J and 10 appear `players` times in every
// suit, 9 appears `players - 1` times, and the 8s fill the rest so that every
// suit gets the same number of 8s give or take one (2 or 3 each with 6 players).
export function deckComposition(players, rng) {
  const high = players;
  const nines = players - 1;
  const eights = players * HAND_SIZE - 4 * (5 * high + nines);
  const base = Math.floor(eights / 4);
  const extraSuits = new Set(shuffle([...SUITS], rng).slice(0, eights % 4));
  const comp = {};
  for (const s of SUITS) {
    comp[s] = { A: high, K: high, Q: high, J: high, 10: high, 9: nines, 8: base + (extraSuits.has(s) ? 1 : 0) };
  }
  return comp;
}

export function buildDeck(players, rng) {
  const comp = deckComposition(players, rng);
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) for (let i = 0; i < comp[s][r]; i++) deck.push(r + s);
  return deck;
}

// ---------------------------------------------------------------- tricks

export function trickWinner(plays, trump) {
  let best = plays[0];
  for (let i = 1; i < plays.length; i++) {
    const p = plays[i];
    const ps = suitOf(p.card);
    const bs = suitOf(best.card);
    if (ps === trump && bs !== trump) best = p;
    // Equal cards: the one played later wins (several identical cards exist).
    else if (ps === bs && valueOf(p.card) >= valueOf(best.card)) best = p;
  }
  return best;
}

// Cards in `hand` that may be played onto a trick led with `leadSuit`.
export function legalCards(hand, leadSuit) {
  if (!leadSuit) return [...hand];
  const follow = hand.filter((c) => suitOf(c) === leadSuit);
  return follow.length ? follow : [...hand];
}

// ---------------------------------------------------------------- game state

export function createGame({ teamSize = 3, targetScore = 100 } = {}) {
  const n = teamSize * 2;
  return {
    v: 0,
    settings: { teamSize, targetScore },
    seats: Array(n).fill(''), // uid per seat, '' when empty
    names: Array(n).fill(''),
    phase: 'lobby', // lobby | bidding | chooseTrump | playing | roundOver | gameOver
    round: 0,
    firstSeat: 0, // received the first card; bids last
    hands: Array.from({ length: n }, () => []),
    bids: [],
    highBid: null, // { seat, n, suit }
    passes: 0,
    turn: -1,
    trump: null,
    trumpSeat: -1, // seat that set trump (bid winner, or first-card player if nobody bid)
    declarerTeam: -1, // -1 when nobody bid
    targets: [0, 0],
    tricksWon: [0, 0],
    trickNo: 0, // completed tricks
    trick: [], // [{ seat, card }]
    leadSuit: null,
    lastTrick: null,
    challenge: null, // { seat }
    challengeOpen: false,
    spectators: [],
    scores: [0, 0],
    result: null,
    history: [],
    log: [],
    logSeq: 0,
  };
}

export function publicView(state) {
  const { hands, history, ...rest } = state;
  return { ...rest, handCounts: hands.map((h) => h.length) };
}

export const seatCount = (s) => s.seats.length;
export const nameOf = (s, seat) => s.names[seat] || `Seat ${seat + 1}`;
export const activeSeats = (s) => s.seats.map((_, i) => i).filter((i) => !s.spectators.includes(i));

function nextActive(s, seat) {
  const n = seatCount(s);
  for (let k = 1; k <= n; k++) {
    const i = (seat + k) % n;
    if (!s.spectators.includes(i)) return i;
  }
  return seat;
}

function log(s, text, kind = 'info') {
  s.logSeq += 1;
  s.log.push({ id: s.logSeq, text, kind });
  if (s.log.length > 30) s.log.shift();
}

const cleanName = (name) => String(name || '').replace(/\s+/g, ' ').trim().slice(0, 20) || 'Player';

function startRound(s, rng) {
  const n = seatCount(s);
  if (s.round > 0) s.firstSeat = (s.firstSeat + 1) % n;
  s.round += 1;
  const deck = shuffle(buildDeck(n, rng), rng);
  const hands = Array.from({ length: n }, () => []);
  deck.forEach((card, i) => hands[(s.firstSeat + i) % n].push(card)); // dealt one at a time
  s.hands = hands.map(sortHand);
  Object.assign(s, {
    bids: [], highBid: null, passes: 0, trump: null, trumpSeat: -1, declarerTeam: -1,
    targets: [0, 0], tricksWon: [0, 0], trickNo: 0, trick: [], leadSuit: null, lastTrick: null,
    challenge: null, challengeOpen: false, spectators: [], result: null,
  });
  s.phase = 'bidding';
  s.turn = (s.firstSeat + 1) % n;
  log(s, `Round ${s.round}. ${nameOf(s, s.firstSeat)} got the first card, so bidding starts with ${nameOf(s, s.turn)}.`);
}

function beginPlay(s) {
  s.phase = 'playing';
  s.turn = s.trumpSeat;
  updateSpectators(s);
  if (s.spectators.includes(s.turn)) s.turn = nextActive(s, s.turn);
}

// If someone holds nothing but trumps, every remaining trick will be won by a
// trump, so players without a single trump can no longer win anything.
function updateSpectators(s) {
  const holding = activeSeats(s).filter((i) => s.hands[i].length > 0);
  const someoneAllTrump = holding.some((i) => s.hands[i].every((c) => suitOf(c) === s.trump));
  if (!someoneAllTrump) return [];
  const added = holding.filter((i) => !s.hands[i].some((c) => suitOf(c) === s.trump));
  if (added.length) {
    s.spectators.push(...added);
    log(s, `${added.map((i) => nameOf(s, i)).join(', ')} ${added.length > 1 ? 'have' : 'has'} no trumps left and now ${added.length > 1 ? 'watch' : 'watches'} the rest of the round.`, 'spectator');
  }
  return added;
}

function resolveTrick(s) {
  const plays = s.trick;
  const win = trickWinner(plays, s.trump);
  const team = teamOf(win.seat);
  s.tricksWon[team] += 1;
  s.trickNo += 1;
  s.lastTrick = { no: s.trickNo, plays, winner: win.seat, leadSuit: s.leadSuit };
  s.trick = [];
  s.leadSuit = null;
  s.challengeOpen = false;
  log(s, `${nameOf(s, win.seat)} won trick ${s.trickNo} with ${cardLabel(win.card)}.`, 'trick');

  if (s.tricksWon[team] >= s.targets[team]) return endRound(s, team);

  updateSpectators(s);
  const active = activeSeats(s);
  const teamsLeft = new Set(active.map(teamOf));
  if (teamsLeft.size === 1) {
    // Only one team can still win tricks: hand it the rest of the round.
    const t = [...teamsLeft][0];
    const remaining = s.hands[active[0]].length;
    s.tricksWon[t] += remaining;
    s.trickNo += remaining;
    log(s, `${TEAM_NAMES[1 - t]} has no trumps left, so ${TEAM_NAMES[t]} takes the last ${remaining} trick${remaining === 1 ? '' : 's'}.`, 'trick');
    return endRound(s, t);
  }
  if (active.every((i) => s.hands[i].length === 0)) {
    // Unreachable in practice (targets add up to 26 over 25 tricks); kept as a guard.
    return endRound(s, s.tricksWon[0] >= s.targets[0] ? 0 : 1);
  }
  s.turn = s.spectators.includes(win.seat) ? nextActive(s, win.seat) : win.seat;
}

function endRound(s, winTeam) {
  const loseTeam = 1 - winTeam;
  const mult = s.challenge ? CHALLENGE_MULTIPLIER : 1;
  const points = s.targets[loseTeam] * mult;
  s.scores[loseTeam] += points;
  s.turn = -1;
  s.challengeOpen = false;
  s.result = {
    round: s.round, winTeam, loseTeam, points, mult,
    targets: [...s.targets], tricksWon: [...s.tricksWon],
    bid: s.highBid ? { ...s.highBid } : null, trump: s.trump, trumpSeat: s.trumpSeat,
    challengeSeat: s.challenge ? s.challenge.seat : -1,
    scores: [...s.scores],
  };
  s.history.push(s.result);
  log(s, `${TEAM_NAMES[winTeam]} made ${s.targets[winTeam]}. ${TEAM_NAMES[loseTeam]} takes ${points} point${points === 1 ? '' : 's'}${mult > 1 ? ' (challenge ×4)' : ''}.`, 'round');
  if (s.scores[loseTeam] >= s.settings.targetScore) {
    s.phase = 'gameOver';
    s.result.gameLoser = loseTeam;
    log(s, `${TEAM_NAMES[loseTeam]} reached ${s.settings.targetScore}. ${TEAM_NAMES[winTeam]} wins the game!`, 'game');
  } else {
    s.phase = 'roundOver';
  }
}

// ---------------------------------------------------------------- actions

// actor: { uid, isHost }.  ctx: { rng, isOnline(uid) }.
// Returns { state } on success or { state: unchanged, error } when the action is not allowed.
export function applyAction(state, actor, action, ctx = {}) {
  const s = structuredClone(state);
  const fail = (error) => ({ state, error });
  const rng = ctx.rng || secureRng();
  const n = seatCount(s);
  const uid = actor.uid;
  const seat = s.seats.indexOf(uid);
  const type = action && action.type;
  const needHost = () => (actor.isHost ? null : 'Only the host can do that.');
  const needSeat = () => (seat >= 0 ? null : 'You are not seated in this game.');
  const needTurn = () => needSeat() || (s.turn === seat ? null : 'Wait for your turn.');

  let e;
  switch (type) {
    case 'sit': {
      if (s.phase !== 'lobby') return fail('The game has already started.');
      const to = Number(action.seat);
      if (!Number.isInteger(to) || to < 0 || to >= n) return fail('That seat does not exist.');
      if (s.seats[to] && s.seats[to] !== uid) return fail('That seat is taken.');
      if (seat >= 0) { s.seats[seat] = ''; s.names[seat] = ''; }
      s.seats[to] = uid;
      s.names[to] = cleanName(action.name);
      break;
    }
    case 'stand': {
      if (s.phase !== 'lobby') return fail('You cannot leave your seat during a game.');
      if (seat < 0) return fail('You are not seated.');
      s.seats[seat] = '';
      s.names[seat] = '';
      break;
    }
    case 'settings': {
      if ((e = needHost())) return fail(e);
      if (s.phase !== 'lobby') return fail('Change settings in the lobby.');
      if (action.teamSize !== undefined) {
        const size = Number(action.teamSize);
        if (size !== 3 && size !== 4) return fail('Teams have 3 or 4 players.');
        const m = size * 2;
        s.settings.teamSize = size;
        s.seats = Array.from({ length: m }, (_, i) => s.seats[i] || '');
        s.names = Array.from({ length: m }, (_, i) => s.names[i] || '');
        s.hands = Array.from({ length: m }, () => []);
      }
      if (action.targetScore !== undefined) {
        const t = Number(action.targetScore);
        if (!Number.isInteger(t) || t < 25 || t > 500) return fail('Losing score must be between 25 and 500.');
        s.settings.targetScore = t;
      }
      break;
    }
    case 'shuffleSeats': {
      if ((e = needHost())) return fail(e);
      if (s.phase !== 'lobby') return fail('Shuffle seats in the lobby.');
      const people = s.seats.map((u, i) => ({ u, name: s.names[i] })).filter((p) => p.u);
      const order = shuffle(s.seats.map((_, i) => i), rng);
      s.seats = Array(n).fill('');
      s.names = Array(n).fill('');
      people.forEach((p, k) => { s.seats[order[k]] = p.u; s.names[order[k]] = p.name; });
      log(s, 'The host shuffled the seats.');
      break;
    }
    case 'kick': {
      if ((e = needHost())) return fail(e);
      if (s.phase !== 'lobby') return fail('Players can only be removed in the lobby.');
      const k = Number(action.seat);
      if (!s.seats[k]) return fail('That seat is already empty.');
      s.seats[k] = '';
      s.names[k] = '';
      break;
    }
    case 'start': {
      if ((e = needHost())) return fail(e);
      if (s.phase !== 'lobby' && s.phase !== 'gameOver') return fail('A game is already running.');
      if (s.seats.some((u) => !u)) return fail(`All ${n} seats must be filled to start.`);
      s.scores = [0, 0];
      s.history = [];
      s.round = 0;
      s.firstSeat = rng.int(n);
      log(s, `New game: ${n} players, first team to ${s.settings.targetScore} points loses.`);
      startRound(s, rng);
      break;
    }
    case 'next': {
      if ((e = needHost())) return fail(e);
      if (s.phase !== 'roundOver') return fail('The round is not over yet.');
      startRound(s, rng);
      break;
    }
    case 'toLobby': {
      if ((e = needHost())) return fail(e);
      const fresh = createGame(s.settings);
      Object.assign(s, fresh, { v: s.v, seats: s.seats, names: s.names, log: s.log, logSeq: s.logSeq });
      log(s, 'The host ended the game and returned to the lobby.');
      break;
    }
    case 'claimSeat': {
      if (s.phase === 'lobby') return fail('Pick a free seat instead.');
      if (seat >= 0) return fail('You already have a seat.');
      const k = Number(action.seat);
      const occupant = s.seats[k];
      if (!occupant) return fail('That seat does not exist.');
      if (ctx.isOnline && ctx.isOnline(occupant)) return fail(`${nameOf(s, k)} is still connected.`);
      s.seats[k] = uid;
      const old = nameOf(s, k);
      s.names[k] = cleanName(action.name);
      log(s, `${s.names[k]} took over ${old}'s seat.`);
      break;
    }
    case 'bid': {
      if (s.phase !== 'bidding') return fail('Bidding is closed.');
      if ((e = needTurn())) return fail(e);
      const bid = Number(action.n);
      const min = s.highBid ? s.highBid.n + 1 : MIN_BID;
      if (!Number.isInteger(bid) || bid < min || bid > MAX_BID) {
        return fail(min > MAX_BID ? 'Nobody can bid higher than 25.' : `Bid between ${min} and ${MAX_BID}.`);
      }
      if (!SUITS.includes(action.suit)) return fail('Choose a trump suit.');
      s.highBid = { seat, n: bid, suit: action.suit };
      s.bids.push({ seat, n: bid, suit: action.suit });
      s.passes = 0;
      log(s, `${nameOf(s, seat)} bid ${bid} ${SUIT_SYMBOL[action.suit]}.`, 'bid');
      if (bid === MAX_BID) finishBidding(s);
      else s.turn = (seat + 1) % n;
      break;
    }
    case 'pass': {
      if (s.phase !== 'bidding') return fail('Bidding is closed.');
      if ((e = needTurn())) return fail(e);
      s.bids.push({ seat, pass: true });
      s.passes += 1;
      log(s, `${nameOf(s, seat)} passed.`, 'bid');
      if (s.highBid && s.passes >= n - 1) finishBidding(s);
      else if (!s.highBid && s.passes >= n) {
        s.phase = 'chooseTrump';
        s.turn = s.firstSeat;
        log(s, `Nobody bid. ${nameOf(s, s.firstSeat)} picks trump and it's a race to ${RACE_TARGET}.`, 'bid');
      } else s.turn = (seat + 1) % n;
      break;
    }
    case 'chooseTrump': {
      if (s.phase !== 'chooseTrump') return fail('Trump has already been chosen.');
      if ((e = needTurn())) return fail(e);
      if (!SUITS.includes(action.suit)) return fail('Choose a trump suit.');
      s.trump = action.suit;
      s.trumpSeat = seat;
      s.declarerTeam = -1;
      s.targets = [RACE_TARGET, RACE_TARGET];
      log(s, `${nameOf(s, seat)} chose ${SUIT_NAME[s.trump]} as trump. First team to ${RACE_TARGET} tricks wins the round.`, 'bid');
      beginPlay(s);
      break;
    }
    case 'challenge': {
      if (s.phase !== 'playing' || !s.challengeOpen) return fail('You can only challenge right after the first card of the round.');
      if ((e = needSeat())) return fail(e);
      if (teamOf(seat) === s.declarerTeam) return fail('Only the other team can challenge.');
      s.challenge = { seat };
      s.challengeOpen = false;
      log(s, `${nameOf(s, seat)} challenged! Points this round are ×${CHALLENGE_MULTIPLIER}.`, 'challenge');
      break;
    }
    case 'play': {
      if (s.phase !== 'playing') return fail('Cards cannot be played right now.');
      if ((e = needTurn())) return fail(e);
      if (s.spectators.includes(seat)) return fail('You are watching the rest of this round.');
      const hand = s.hands[seat];
      const card = String(action.card || '');
      const idx = hand.indexOf(card);
      if (idx < 0) return fail('That card is not in your hand.');
      if (s.trick.length && suitOf(card) !== s.leadSuit && hand.some((c) => suitOf(c) === s.leadSuit)) {
        return fail(`You must follow ${SUIT_NAME[s.leadSuit]}.`);
      }
      hand.splice(idx, 1);
      s.trick.push({ seat, card });
      if (s.trick.length === 1) s.leadSuit = suitOf(card);
      s.challengeOpen = s.trickNo === 0 && s.trick.length === 1 && s.declarerTeam >= 0 && !s.challenge;
      if (s.trick.length === activeSeats(s).length) resolveTrick(s);
      else s.turn = nextActive(s, seat);
      break;
    }
    default:
      return fail('Unknown action.');
  }
  s.v += 1;
  return { state: s };
}

function finishBidding(s) {
  const hb = s.highBid;
  s.trump = hb.suit;
  s.trumpSeat = hb.seat;
  s.declarerTeam = teamOf(hb.seat);
  s.targets[s.declarerTeam] = hb.n;
  s.targets[1 - s.declarerTeam] = TARGET_SUM - hb.n;
  log(s, `${nameOf(s, hb.seat)} won the bid: ${hb.n} ${SUIT_SYMBOL[hb.suit]}. ${TEAM_NAMES[s.declarerTeam]} needs ${hb.n}, ${TEAM_NAMES[1 - s.declarerTeam]} needs ${TARGET_SUM - hb.n}.`, 'bid');
  beginPlay(s);
}
