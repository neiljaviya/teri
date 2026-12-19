// Computer players. Bots run on the host's device, but each one only ever
// sees what a person in its seat would see: its own cards, the bidding, the
// cards on the table and every card played so far this round. observe() is
// the only door into the game state, and it copies nothing else.
//
// A bot's skill is a set of named tactics (TACTICS below). Each level turns on
// the tactics that suit it; the ones that need memory or card counting go to
// the higher levels. Tactics were kept only if they won more points than
// playing without them, over thousands of self-play deals with the teams swapped.

import { SUITS, MIN_BID, MAX_BID, TARGET_SUM, RACE_TARGET, HAND_SIZE, suitOf, valueOf, teamOf, isBot } from './engine.js?v=8';

const SUIT_IDX = { S: 0, D: 1, C: 2, H: 3 };
const RANK_OF_VALUE = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: '10', 9: '9', 8: '8' };
// Cards are small integers inside the bots: suit * 16 + value (8-14).
export const enc = (card) => SUIT_IDX[suitOf(card)] * 16 + valueOf(card);
export const dec = (c) => RANK_OF_VALUE[c & 15] + SUITS[c >> 4];
const S = (c) => c >> 4;
const V = (c) => c & 15;
const bit = (s) => 1 << s;

const clock = () => (globalThis.performance ? performance.now() : Date.now());

// Plenty random for card play, and much faster than crypto.
export function fastRng(seed) {
  let a = seed === undefined ? globalThis.crypto.getRandomValues(new Uint32Array(1))[0] : seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { int: (max) => Math.floor(next() * max), next };
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

// ------------------------------------------------------------------ tactics

// Every tactic a bot can use. A level is a set of these switched on.
export const TACTICS = {
  // Memory
  voids: 'Remembers which players have run out of a suit',
  count: 'Counts every card played, so it knows which cards are still out',
  // Leading
  cashSure: 'Leads a card nobody can beat while it is still unbeatable',
  draw: 'Leads trumps to strip the other team of theirs when its team holds most of them',
  shortLead: 'Leads its shortest side suit early, to run out of it and trump that suit later',
  mateVoidLead: 'Leads a suit its partner has run out of, so the partner can trump it',
  avoidOppVoid: 'Avoids leading a suit an opponent has run out of',
  mateBidLead: 'On defence, leads the suit its partner bid',
  force: 'On defence, leads suits the bidding team has run out of, so they burn their trumps',
  // Following
  precise: 'Works out exactly which later players could still beat a card',
  overtake: "Overtakes a partner's card that is about to be beaten, using a card that can't be beaten",
  ruffSave: "Trumps a partner's trick that an opponent is about to take",
  urgent: 'When one more trick decides the round, plays its strongest card',
  duck: 'Keeps a high card back when it would probably be beaten anyway',
  // Throwing away
  discardVoid: 'Throws away from its shortest suit to run out of it while it still has trumps',
  keepWinners: 'Never throws away a card that can still win a trick',
  discardLong: 'With no trumps left, throws away from its longest suit and keeps short suits intact',
  // Bidding
  inferBids: 'Reads the bidding: a player who bid a suit is assumed to be long in it',
  support: "Raises its partner's suit when it has length there too",
};

// Tuned settings for each level. The numbers come out of the self-play lab.
export const LEVELS = {
  easy: {
    randomPlay: 0.4,
    tactics: ['shortLead'],
    bid: { kind: 'simple' },
  },
  medium: {
    tactics: ['draw', 'shortLead', 'support'],
    bid: { sims: 24, margin: 2, rollout: 'hard' },
    challenge: { sims: 16, minFail: 0.78, minValue: 0 },
    trumpSims: 12,
  },
  hard: {
    tactics: ['count', 'voids', 'draw', 'shortLead', 'duck', 'cashSure', 'overtake', 'mateVoidLead', 'force',
      'discardLong', 'discardVoid', 'precise', 'support'],
    // Imagines the deal played out by hard-level players, so it doesn't overrate its hand.
    bid: { sims: 60, margin: 2, rollout: 'hard' },
    challenge: { sims: 32, minFail: 0.62, minValue: 1.5 },
    trumpSims: 24,
  },
  extreme: {
    tactics: ['count', 'voids', 'draw', 'shortLead', 'duck', 'cashSure', 'overtake', 'mateVoidLead', 'force',
      'discardLong', 'discardVoid', 'precise', 'support'],
    bid: { sims: 120, margin: 2, rollout: 'hard' },
    challenge: { sims: 64, minFail: 0.62, minValue: 1.5 },
    trumpSims: 40,
    // Plays out up to 240 imagined deals per card (at most about a third of a
    // second), and only overrides its hard-level instinct when the evidence is clear.
    search: { ms: 300, min: 32, max: 240, rollout: 'hard', z: 1.5, minGain: 0.5 },
  },
};

// Default numbers for tactics that take a setting.
const PARAMS = {
  drawMin: 3, drawRatio: 0.8, drawLow: true,
  shortMax: 3, shortMinTrumps: 2, shortHigh: true, shortOnlyTrumpTeam: false,
  cashLong: false, cashAfterDraw: false,
  riskK: 3, urgentOpp: false, duckP: { 6: 0.47, 8: 0.4 }, ruffOnlySafe: false, discardLong: false, defDraw: 0, voidLeadFirst: true, avoidSide: 'both',
  leadLow: true,
  inferMin: 7,
};

// Turns a level (or any custom set, for the lab) into a quick lookup.
export function makeStyle(def) {
  const t = { ...PARAMS, ...(def.params || {}) };
  for (const k of Object.keys(TACTICS)) t[k] = false;
  for (const k of def.tactics || []) t[k] = true;
  t.randomPlay = def.randomPlay || 0;
  return t;
}
export const STYLE = Object.fromEntries(Object.entries(LEVELS).map(([k, v]) => [k, makeStyle(v)]));

// ------------------------------------------------------------------ what a seat can see

export function observe(st, seat) {
  const n = st.seats.length;
  const conv = (plays) => plays.map((p) => ({ seat: p.seat, card: enc(p.card) }));
  const trick = conv(st.trick);
  return {
    n,
    seat,
    team: teamOf(seat),
    hand: st.hands[seat].map(enc),
    counts: st.hands.map((h) => h.length), // everyone can count cards
    phase: st.phase,
    round: st.round,
    turn: st.turn,
    bids: (st.bids || []).map((b) => (b.pass ? { seat: b.seat, pass: true } : { seat: b.seat, n: b.n, suit: SUIT_IDX[b.suit] })),
    highBid: st.highBid ? { seat: st.highBid.seat, n: st.highBid.n, suit: SUIT_IDX[st.highBid.suit] } : null,
    trump: st.trump ? SUIT_IDX[st.trump] : -1,
    trumpSeat: st.trumpSeat,
    declarerTeam: st.declarerTeam,
    targets: [...st.targets],
    tricksWon: [...st.tricksWon],
    trick,
    tricks: (st.tricks || []).map((t) => conv(t.plays)),
    spect: st.seats.map((_, i) => st.spectators.includes(i)),
  };
}

// ------------------------------------------------------------------ table knowledge

// How many copies of each card the deck has, as far as anyone can tell.
// The deck has 2 or 3 eights per suit; nobody knows which suits got 3.
function composition(n) {
  const total = new Uint8Array(64);
  const eights = n * HAND_SIZE - 4 * (5 * n + (n - 1));
  const e8 = Math.ceil(eights / 4);
  for (let s = 0; s < 4; s++) {
    for (let v = 9; v <= 14; v++) total[s * 16 + v] = v === 9 ? n - 1 : n;
    total[s * 16 + 8] = e8;
  }
  return total;
}

// Public knowledge of the table: what has been played, who has run out of
// what, and what everyone bid. Shared by real decisions and imagined play-outs.
export function tableFromView(view) {
  const n = view.n;
  const K = {
    n,
    trump: view.trump,
    trumpTeam: view.trumpSeat >= 0 ? teamOf(view.trumpSeat) : -1,
    trumpSeat: view.trumpSeat,
    targets: view.targets.slice(),
    tricksWon: view.tricksWon.slice(),
    trick: [],
    lead: -1,
    spect: view.spect.slice(),
    played: new Uint8Array(64),
    voids: new Int32Array(n),
    trumpsBy: new Uint8Array(n),
    suitBy: new Uint8Array(n * 4), // cards of each suit each player has played
    total: composition(n),
    bidSuit: new Int8Array(n).fill(-1),
    bidN: new Uint8Array(n),
  };
  for (const t of view.tricks) {
    for (const p of t) notePlay(K, p.seat, p.card);
    K.trick = [];
    K.lead = -1;
  }
  for (const p of view.trick) notePlay(K, p.seat, p.card);
  if (K.trump >= 0) K.spect.forEach((sp, i) => { if (sp) K.voids[i] |= bit(K.trump); });
  for (const b of view.bids || []) {
    if (b.pass) continue;
    K.bidSuit[b.seat] = b.suit;
    K.bidN[b.seat] = Math.max(K.bidN[b.seat], b.n);
  }
  return K;
}

function notePlay(K, seat, card) {
  if (!K.trick.length) K.lead = S(card);
  else if (S(card) !== K.lead) K.voids[seat] |= bit(K.lead);
  K.trick.push({ seat, card });
  K.played[card]++;
  K.suitBy[seat * 4 + S(card)]++;
  if (S(card) === K.trump) K.trumpsBy[seat]++;
}

export function copyTable(K) {
  return {
    ...K,
    targets: K.targets.slice(),
    tricksWon: K.tricksWon.slice(),
    trick: K.trick.map((p) => ({ seat: p.seat, card: p.card })),
    spect: K.spect.slice(),
    played: K.played.slice(),
    voids: K.voids.slice(),
    trumpsBy: K.trumpsBy.slice(),
    suitBy: K.suitBy.slice(),
  };
}

// ------------------------------------------------------------------ rules of play

function winnerOf(trick, trump) {
  let best = trick[0];
  for (let i = 1; i < trick.length; i++) {
    const p = trick[i];
    const ps = S(p.card);
    const bs = S(best.card);
    if (ps === trump && bs !== trump) best = p;
    else if (ps === bs && V(p.card) >= V(best.card)) best = p; // later identical card wins
  }
  return best;
}

function nextActive(spect, n, seat) {
  for (let k = 1; k <= n; k++) {
    const i = (seat + k) % n;
    if (!spect[i]) return i;
  }
  return seat;
}

function activeCount(spect) {
  let k = 0;
  for (const x of spect) if (!x) k++;
  return k;
}

// Seats still to play in the current trick after `seat`.
function seatsAfter(K, seat) {
  const left = activeCount(K.spect) - K.trick.length - 1;
  const out = [];
  let i = seat;
  while (out.length < left) {
    i = nextActive(K.spect, K.n, i);
    if (i === seat) break;
    out.push(i);
  }
  return out;
}

const lowest = (cards) => cards.reduce((a, b) => (V(b) < V(a) ? b : a));
const highest = (cards) => cards.reduce((a, b) => (V(b) > V(a) ? b : a));

// ------------------------------------------------------------------ one decision

// What one player knows at the moment of choosing a card.
function situation(hand, K, seat, T) {
  const mine = new Uint8Array(64);
  const len = [0, 0, 0, 0];
  for (const c of hand) { mine[c]++; len[S(c)]++; }
  const team = teamOf(seat);
  const mates = [];
  const opps = [];
  for (let i = 0; i < K.n; i++) {
    if (i === seat || K.spect[i]) continue;
    (teamOf(i) === team ? mates : opps).push(i);
  }
  return { hand, K, seat, T, team, mine, len, mates, opps, after: seatsAfter(K, seat) };
}

// Copies of a card that might still be in someone else's hand.
const out = (D, c) => Math.max(0, D.K.total[c] - D.K.played[c] - D.mine[c]);
function outAtLeast(D, suit, v) {
  let k = 0;
  for (let x = v; x <= 14; x++) k += out(D, suit * 16 + x);
  return k;
}
const knownVoid = (D, seat, suit) => D.T.voids && (D.K.voids[seat] & bit(suit)) !== 0;
// Could this player still hold a trump?
function mayTrump(D, seat) {
  if (D.K.trump < 0 || knownVoid(D, seat, D.K.trump)) return false;
  return !D.T.count || outAtLeast(D, D.K.trump, 8) > 0;
}
// Could an opponent trump a lead of this suit? Could a partner?
const oppRuffs = (D, suit) => suit !== D.K.trump && D.opps.some((o) => knownVoid(D, o, suit) && mayTrump(D, o));
// Should this player steer clear of suits an opponent can trump?
const avoids = (D) => D.T.avoidOppVoid && (D.T.avoidSide === 'both' || (D.T.avoidSide === 'trumpTeam') === (D.team === D.K.trumpTeam));
const mateRuffs = (D, suit) => suit !== D.K.trump && D.mates.some((m) => knownVoid(D, m, suit) && mayTrump(D, m));

// Could opponent x, playing after us, beat card c? (lead = suit led, or c's suit if c leads)
function dangerous(D, x, c, lead) {
  const tr = D.K.trump;
  if (S(c) === lead) {
    const higher = D.T.count ? outAtLeast(D, lead, V(c)) > 0 : true;
    const voidLead = knownVoid(D, x, lead);
    if (higher && !(D.T.precise && voidLead)) return true;
    return lead !== tr && voidLead && mayTrump(D, x);
  }
  // c is a trump on a side-suit lead: x can only overtrump if out of the led suit.
  const higherTrump = D.T.count ? outAtLeast(D, tr, V(c)) > 0 : true;
  if (!higherTrump || !mayTrump(D, x)) return false;
  return D.T.voids ? knownVoid(D, x, lead) : true;
}

// Will card c win the trick against everyone still to play? (partners can't hurt)
function holds(D, c, lead = D.K.trick.length ? D.K.lead : S(c), after = D.after) {
  if (!D.T.count && !D.T.voids) return !after.some((x) => teamOf(x) !== D.team);
  for (const x of after) if (teamOf(x) !== D.team && dangerous(D, x, c, lead)) return false;
  return true;
}

// A card no unseen card can match or beat in its suit.
const isTop = (D, c) => D.T.count && outAtLeast(D, S(c), V(c)) === 0;

function urgentNow(D) {
  if (!D.T.urgent) return false;
  const K = D.K;
  const opp = 1 - D.team;
  if (K.tricksWon[opp] === K.targets[opp] - 1) return true;
  return !D.T.urgentOpp && K.tricksWon[D.team] === K.targets[D.team] - 1;
}

function discard(D, cards) {
  let pool = cards;
  if (D.T.keepWinners && D.T.count) {
    const losers = pool.filter((c) => !isTop(D, c));
    if (losers.length) pool = losers;
  }
  const hasTrump = D.K.trump >= 0 && D.len[D.K.trump] > 0;
  if (D.T.discardLong && !hasTrump) {
    let best = -1;
    for (const c of pool) if (best < 0 || D.len[S(c)] > D.len[S(best)] || (D.len[S(c)] === D.len[S(best)] && V(c) < V(best))) best = c;
    return best;
  }
  if (D.T.discardVoid && hasTrump) {
    let best = -1;
    for (const c of pool) if (best < 0 || D.len[S(c)] < D.len[S(best)] || (D.len[S(c)] === D.len[S(best)] && V(c) < V(best))) best = c;
    return best;
  }
  return pool.reduce((a, b) => (V(b) < V(a) || (V(b) === V(a) && D.len[S(b)] < D.len[S(a)]) ? b : a));
}

function trumpsLeft(D) {
  const K = D.K;
  const tr = K.trump;
  if (D.T.count) return outAtLeast(D, tr, 8);
  let total = 0;
  let gone = 0;
  for (let v = 8; v <= 14; v++) { total += K.total[tr * 16 + v]; gone += K.played[tr * 16 + v]; }
  return Math.max(0, total - gone - D.len[tr]);
}

function leadCard(D) {
  const { hand, K, T } = D;
  const tr = K.trump;
  const trumps = hand.filter((c) => S(c) === tr);
  const side = hand.filter((c) => S(c) !== tr);
  if (!side.length) return highest(trumps);
  const onTrumpTeam = D.team === K.trumpTeam;
  const everyone = [...D.mates, ...D.opps];
  const suitsHeld = [0, 1, 2, 3].filter((s) => s !== tr && D.len[s] > 0);
  const inSuit = (s) => side.filter((c) => S(c) === s);

  const oppsWithTrump = tr >= 0 ? D.opps.filter((o) => mayTrump(D, o)) : [];

  // A card nobody can beat: cash it while it lasts.
  if (T.cashSure && T.count && !(T.cashAfterDraw && oppsWithTrump.length)) {
    let pick = -1;
    for (const s of suitsHeld) {
      const top = highest(inSuit(s));
      if (isTop(D, top) && holds(D, top, s, everyone) && (pick < 0 || (T.cashLong ? D.len[s] > D.len[S(pick)] : D.len[s] < D.len[S(pick)]))) pick = top;
    }
    if (pick >= 0) return pick;
  }

  if (T.voidLeadFirst && T.mateVoidLead && T.voids) {
    const good = suitsHeld.filter((s) => mateRuffs(D, s) && !(avoids(D) && oppRuffs(D, s)));
    if (good.length) return lowest(inSuit(good.reduce((a, b) => (D.len[b] > D.len[a] ? b : a))));
  }

  // Strip the other team of trumps when our team probably holds most of the ones left.
  if (T.draw && onTrumpTeam && trumps.length >= T.drawMin && oppsWithTrump.length) {
    const left = trumpsLeft(D);
    const matesWith = D.mates.filter((m) => mayTrump(D, m)).length;
    const othersWith = oppsWithTrump.length + matesWith;
    const oppShare = (left * oppsWithTrump.length) / othersWith;
    const ours = trumps.length + (left * matesWith) / othersWith;
    if (left > 0 && ours >= oppShare * T.drawRatio) {
      const top = highest(trumps);
      return T.drawLow && !holds(D, top, tr, everyone) ? lowest(trumps) : top;
    }
  }

  // On defence with a pile of trumps, lead them to cut down the bidders' trumping.
  if (T.defDraw && !onTrumpTeam && trumps.length >= T.defDraw) return highest(trumps);

  // Give a partner who has run out of a suit the chance to trump it.
  if (T.mateVoidLead && T.voids) {
    const good = suitsHeld.filter((s) => mateRuffs(D, s) && !(avoids(D) && oppRuffs(D, s)));
    if (good.length) return lowest(inSuit(good.reduce((a, b) => (D.len[b] > D.len[a] ? b : a))));
  }

  // Run out of a short side suit so we can trump it later.
  if (T.shortLead && trumps.length >= T.shortMinTrumps && (!T.shortOnlyTrumpTeam || onTrumpTeam)) {
    const short = suitsHeld.filter((s) => D.len[s] <= T.shortMax && !(avoids(D) && oppRuffs(D, s)));
    if (short.length) {
      const s = short.reduce((a, b) => (D.len[b] < D.len[a] || (D.len[b] === D.len[a] && V(highest(inSuit(b))) > V(highest(inSuit(a)))) ? b : a));
      return T.shortHigh ? highest(inSuit(s)) : lowest(inSuit(s));
    }
  }

  // On defence, lead the suit partner bid: they are long and strong there.
  if (T.mateBidLead && !onTrumpTeam) {
    for (const m of D.mates) {
      const s = K.bidSuit[m];
      if (s >= 0 && s !== tr && D.len[s] && !(avoids(D) && oppRuffs(D, s))) return highest(inSuit(s));
    }
  }

  // Otherwise lead from a long suit, away from suits an opponent can trump.
  let best = -1;
  let bestScore = -Infinity;
  for (const s of suitsHeld) {
    let score = D.len[s] + V(highest(inSuit(s))) / 100;
    if (avoids(D) && oppRuffs(D, s)) score -= 6;
    if (T.force && !onTrumpTeam && oppRuffs(D, s)) score += 6; // make the bidders spend trumps
    if (score > bestScore) { bestScore = score; best = s; }
  }
  const cards = inSuit(best);
  const top = highest(cards);
  return V(top) === 14 || !T.leadLow ? top : lowest(cards);
}

function followCard(D) {
  const { hand, K, T } = D;
  const tr = K.trump;
  const lead = K.lead;
  const win = winnerOf(K.trick, tr);
  const wc = win.card;
  const trumped = S(wc) === tr && lead !== tr;
  const partnerWins = teamOf(win.seat) === D.team;
  const oppsAfter = D.after.filter((x) => teamOf(x) !== D.team);
  const follow = hand.filter((c) => S(c) === lead);
  const urgent = urgentNow(D);

  if (follow.length) {
    if (partnerWins) {
      if (oppsAfter.length && !trumped && (T.overtake || urgent) && !holds(D, wc)) {
        const over = follow.filter((c) => V(c) >= V(wc));
        const safe = over.filter((c) => holds(D, c));
        if (safe.length) return lowest(safe);
        if (urgent && over.length) return highest(over);
      }
      return lowest(follow);
    }
    if (trumped) return lowest(follow);
    const beaters = follow.filter((c) => V(c) >= V(wc));
    if (!beaters.length) return lowest(follow);
    if (!oppsAfter.length) return lowest(beaters);
    if (T.count || T.voids) {
      const safe = beaters.filter((c) => holds(D, c));
      if (safe.length) return lowest(safe);
    }
    if (urgent) return highest(beaters);
    const top = highest(beaters);
    if (T.duck && T.count) {
      const bar = typeof T.duckP === 'object' ? T.duckP[K.n] || 0 : T.duckP;
      if (bar > 0 ? holdChance(D, top, oppsAfter) < bar : outAtLeast(D, lead, V(top)) > T.riskK) return lowest(follow);
    }
    return top;
  }

  const trumps = hand.filter((c) => S(c) === tr);
  const rest = hand.filter((c) => S(c) !== tr);
  if (partnerWins) {
    if (T.ruffSave && trumps.length && oppsAfter.length && !holds(D, wc)) {
      const over = trumps.filter((c) => !trumped || V(c) >= V(wc));
      const safe = over.filter((c) => holds(D, c));
      if (safe.length) return lowest(safe);
    }
    return rest.length ? discard(D, rest) : lowest(trumps);
  }
  if (trumps.length) {
    const need = trumped || lead === tr ? V(wc) : 0;
    const beaters = trumps.filter((c) => V(c) >= need);
    if (beaters.length) {
      if (!oppsAfter.length) return lowest(beaters);
      if (T.count || T.voids) {
        const safe = beaters.filter((c) => holds(D, c));
        if (safe.length) return lowest(safe);
      }
      if (urgent) return highest(beaters);
      if (T.ruffOnlySafe && rest.length && oppsAfter.some((o) => knownVoid(D, o, lead) && mayTrump(D, o))) return discard(D, rest);
      return lowest(beaters);
    }
  }
  return rest.length ? discard(D, rest) : lowest(trumps);
}

// Rough chance that card c survives the opponents still to play: each card
// that could beat it is in one of their hands with probability equal to
// their share of the unseen cards.
function holdChance(D, c, oppsAfter) {
  const K = D.K;
  let theirs = 0;
  let total = 0;
  for (let x = 0; x < 64; x++) total += out(D, x);
  for (const o of oppsAfter) theirs += handSize(D, o);
  if (!total) return 1;
  const q = Math.min(1, theirs / total);
  const k = outAtLeast(D, S(c), V(c));
  return Math.pow(1 - q, k);
}

// Cards left in a player's hand, from what has been played.
function handSize(D, seat) {
  const K = D.K;
  let played = 0;
  for (let s = 0; s < 4; s++) played += K.suitBy[seat * 4 + s];
  return HAND_SIZE - played;
}

// The card a player with style T picks.
export function chooseCard(hand, K, seat, T) {
  if (hand.length === 1) return hand[0];
  const D = situation(hand, K, seat, T);
  if (!K.trick.length) return leadCard(D);
  return followCard(D);
}

// ------------------------------------------------------------------ fast play-out

// Mirrors the engine: players with no trumps sit out once someone holds only trumps.
export function updateSpect(K, hands) {
  let allTrump = false;
  for (let i = 0; i < K.n; i++) {
    const h = hands[i];
    if (K.spect[i] || !h.length) continue;
    if (h.every((c) => S(c) === K.trump)) { allTrump = true; break; }
  }
  if (!allTrump) return;
  for (let i = 0; i < K.n; i++) {
    const h = hands[i];
    if (!K.spect[i] && h.length && !h.some((c) => S(c) === K.trump)) {
      K.spect[i] = true;
      K.voids[i] |= bit(K.trump);
    }
  }
}

// Plays the round out. pick(hand, K, seat) chooses each card. Returns the winning team.
export function playOut(K, hands, turn, pick) {
  for (let guard = 0; guard < 400; guard++) {
    const seat = turn;
    const hand = hands[seat];
    const card = pick(hand, K, seat);
    hand.splice(hand.indexOf(card), 1);
    notePlay(K, seat, card);
    if (K.trick.length < activeCount(K.spect)) { turn = nextActive(K.spect, K.n, seat); continue; }

    const w = winnerOf(K.trick, K.trump);
    const t = teamOf(w.seat);
    K.tricksWon[t]++;
    K.trick = [];
    K.lead = -1;
    if (K.tricksWon[t] >= K.targets[t]) return t;
    updateSpect(K, hands);
    let teams = 0;
    let firstActive = -1;
    for (let i = 0; i < K.n; i++) if (!K.spect[i]) { teams |= 1 << teamOf(i); if (firstActive < 0) firstActive = i; }
    if (teams !== 3) {
      const only = teams === 1 ? 0 : 1;
      K.tricksWon[only] += hands[firstActive].length;
      return only;
    }
    if (!hands[firstActive].length) return K.tricksWon[0] >= K.targets[0] ? 0 : 1;
    turn = K.spect[w.seat] ? nextActive(K.spect, K.n, w.seat) : w.seat;
  }
  return K.tricksWon[0] >= K.tricksWon[1] ? 0 : 1;
}

// ------------------------------------------------------------------ imagining the other hands

// Cards still unseen by `view.seat`, adjusted to exactly fill the other hands.
function unseenPool(view, K, rng) {
  const n = view.n;
  const seen = new Uint8Array(64);
  for (const c of view.hand) seen[c]++;
  for (let c = 0; c < 64; c++) seen[c] += K.played[c];
  const total = composition(n);
  // Choose which suits have a third 8 (only matters with 6 players).
  const eights = n * HAND_SIZE - 4 * (5 * n + (n - 1));
  const base = Math.floor(eights / 4);
  const extra = eights % 4;
  const forced = [0, 1, 2, 3].filter((s) => seen[s * 16 + 8] > base);
  const open = shuffleInPlace([0, 1, 2, 3].filter((s) => seen[s * 16 + 8] <= base), rng);
  const extras = new Set([...forced, ...open.slice(0, Math.max(0, extra - forced.length))]);
  for (let s = 0; s < 4; s++) total[s * 16 + 8] = base + (extras.has(s) ? 1 : 0);
  const pool = [[], [], [], []];
  let have = 0;
  for (let s = 0; s < 4; s++) for (let v = 8; v <= 14; v++) {
    const k = Math.max(0, total[s * 16 + v] - seen[s * 16 + v]);
    for (let i = 0; i < k; i++) pool[s].push(s * 16 + v);
    have += k;
  }
  const needed = view.counts.reduce((a, c, i) => a + (i === view.seat ? 0 : c), 0);
  for (let guard = 0; have !== needed && guard < 40; guard++) {
    const s = rng.int(4);
    if (have < needed) { pool[s].push(s * 16 + 8); have++; } else {
      const i = pool[s].indexOf(s * 16 + 8);
      if (i >= 0) { pool[s].splice(i, 1); have--; }
    }
  }
  return pool;
}

// What the bidding says about each player's hand: a player who bid a suit
// probably holds plenty of it. Only counts cards not yet played.
function bidHints(view, K, T, trumpHint) {
  const hints = [];
  if (T.inferBids) {
    for (let i = 0; i < view.n; i++) {
      if (i === view.seat || K.bidSuit[i] < 0 || !view.counts[i]) continue;
      const s = K.bidSuit[i];
      const min = T.inferMin + Math.floor((K.bidN[i] - MIN_BID) / 2) - K.suitBy[i * 4 + s];
      if (min > 0) hints.push({ seat: i, suit: s, min: Math.min(min, view.counts[i]) });
    }
  }
  const ts = K.trumpSeat;
  if (trumpHint && K.trump >= 0 && ts >= 0 && ts !== view.seat && view.counts[ts] && !hints.some((h) => h.seat === ts && h.suit === K.trump)) {
    const start = K.bidN[ts] >= 18 ? 9 : K.bidN[ts] >= 16 ? 8 : K.bidN[ts] ? 7 : 6;
    const min = start - K.trumpsBy[ts];
    if (min > 0) hints.push({ seat: ts, suit: K.trump, min: Math.min(min, view.counts[ts]) });
  }
  return hints;
}

// Deal the unseen cards to the other players at random, respecting what is
// known: hand sizes, suits they have run out of, and the hints above.
function sampleWorld(view, K, pool, rng, hints) {
  const n = view.n;
  const me = view.seat;
  const others = [];
  for (let i = 0; i < n; i++) if (i !== me && view.counts[i] > 0) others.push(i);

  for (let attempt = 0; attempt < 40; attempt++) {
    const useVoids = attempt < 30;
    const useHints = attempt < 15;
    const hands = Array.from({ length: n }, (_, i) => (i === me ? view.hand.slice() : []));
    const cap = view.counts.slice();
    cap[me] = 0;
    const cards = pool.map((p) => shuffleInPlace(p.slice(), rng));
    if (useHints) {
      for (const h of hints) {
        if (useVoids && (K.voids[h.seat] & bit(h.suit))) continue;
        const want = Math.min(h.min, cap[h.seat], cards[h.suit].length);
        for (let k = 0; k < want; k++) { hands[h.seat].push(cards[h.suit].pop()); cap[h.seat]--; }
      }
    }
    const canHold = (i, s) => cap[i] > 0 && (!useVoids || !(K.voids[i] & bit(s)));
    const order = [0, 1, 2, 3].sort((a, b) => others.filter((i) => canHold(i, a)).length - others.filter((i) => canHold(i, b)).length);
    let ok = true;
    for (const s of order) {
      for (const c of cards[s]) {
        let weight = 0;
        for (const i of others) if (canHold(i, s)) weight += cap[i];
        if (!weight) { ok = false; break; }
        let r = rng.int(weight);
        for (const i of others) {
          if (!canHold(i, s)) continue;
          r -= cap[i];
          if (r < 0) { hands[i].push(c); cap[i]--; break; }
        }
      }
      if (!ok) break;
    }
    if (ok) return hands;
  }
  return null;
}

// ------------------------------------------------------------------ decisions

export const rolloutPick = (T) => (hand, K, seat) => chooseCard(hand, K, seat, T);

// Odds for my team over many imagined deals if `suit` is trump and `leader`
// leads. Used for bidding and picking trump.
function trickOdds(view, rng, suit, leader, sims, T, targets = [TARGET_SUM, TARGET_SUM]) {
  const base = tableFromView({ ...view, trump: suit, trumpSeat: leader, targets, tricksWon: [0, 0], tricks: [], trick: [] });
  const pool = unseenPool(view, base, rng);
  const hints = bidHints(view, base, T, false);
  const pick = rolloutPick(T);
  const dist = new Array(TARGET_SUM + 1).fill(0);
  let wins = 0;
  let done = 0;
  for (let k = 0; k < sims; k++) {
    const hands = sampleWorld(view, base, pool, rng, hints);
    if (!hands) continue;
    const K = copyTable(base);
    updateSpect(K, hands);
    const w = playOut(K, hands, K.spect[leader] ? nextActive(K.spect, K.n, leader) : leader, pick);
    if (w === view.team) wins++;
    dist[Math.min(TARGET_SUM, K.tricksWon[view.team])]++;
    done++;
  }
  const atLeast = (b) => {
    if (!done) return 0;
    let k = 0;
    for (let x = b; x <= TARGET_SUM; x++) k += dist[x];
    return k / done;
  };
  return { atLeast, winRate: done ? wins / done : 0 };
}

// Expected points for my side if my team plays a contract of b tricks:
// the other side's target if we make it, minus ours if we don't.
const contractValue = (p, b) => p * (TARGET_SUM - b) - (1 - p) * b;

function decideBid(view, level, rng) {
  const def = LEVELS[level];
  const T = STYLE[level];
  const min = view.highBid ? view.highBid.n + 1 : MIN_BID;
  const pass = { type: 'pass' };
  if (min > MAX_BID) return pass;
  const hb = view.highBid;
  const partnerHolds = hb && teamOf(hb.seat) === view.team;
  const len = [0, 0, 0, 0];
  for (const c of view.hand) len[S(c)]++;

  if (def.bid.kind === 'simple') {
    const s = len.indexOf(Math.max(...len));
    if (!partnerHolds && len[s] >= 10 && min <= 15) return { type: 'bid', n: min, suit: SUITS[s] };
    return pass;
  }
  // Imagined play-outs use quick, sensible play; the bidding read depends on the level.
  const evalT = { ...STYLE[def.bid.rollout || 'medium'], inferBids: T.inferBids };

  // Candidate trumps: my long suits, plus my partner's suit if I can support it.
  const longest = Math.max(...len);
  const cands = new Set();
  for (let s = 0; s < 4; s++) if (len[s] >= 5 && len[s] >= longest - 2) cands.add(s);
  if (T.support) {
    for (const b of view.bids) {
      if (!b.pass && teamOf(b.seat) === view.team && b.seat !== view.seat && len[b.suit] >= 5) cands.add(b.suit);
    }
  }
  if (partnerHolds && !T.support) return pass;

  let best = -1;
  let bestValue = -Infinity;
  for (const s of cands) {
    const odds = trickOdds(view, rng, s, view.seat, def.bid.sims, evalT);
    const value = contractValue(odds.atLeast(min), min);
    if (value > bestValue) { bestValue = value; best = s; }
  }
  if (best < 0) return pass;

  let bar = def.bid.margin;
  if (hb) {
    // What happens if we let the current high bid stand?
    const odds = trickOdds(view, rng, hb.suit, hb.seat, Math.round(def.bid.sims / 2), { ...evalT, inferBids: true });
    const standing = partnerHolds ? contractValue(odds.atLeast(hb.n), hb.n) : contractValue(odds.atLeast(TARGET_SUM - hb.n), TARGET_SUM - hb.n);
    if (partnerHolds) {
      // Only take over from a partner for a clearly better contract.
      bar = Math.max(bar, standing + 3);
    } else {
      // Let them play it if we expect to beat them; outbid if we'd do better.
      const floor = def.bid.sacrifice !== undefined ? def.bid.sacrifice : def.bid.margin;
      bar = Math.min(def.bid.margin + 6, Math.max(floor, standing + 1));
    }
  }
  return bestValue > bar ? { type: 'bid', n: min, suit: SUITS[best] } : pass;
}

function decideTrump(view, level, rng) {
  const len = [0, 0, 0, 0];
  for (const c of view.hand) len[S(c)]++;
  const def = LEVELS[level];
  if (def.bid.kind === 'simple') return { type: 'chooseTrump', suit: SUITS[len.indexOf(Math.max(...len))] };
  let best = 0;
  let bestRate = -1;
  for (let s = 0; s < 4; s++) {
    if (len[s] < 3) continue;
    const odds = trickOdds(view, rng, s, view.seat, def.trumpSims, STYLE.medium, [RACE_TARGET, RACE_TARGET]);
    const rate = odds.winRate + len[s] * 0.001;
    if (rate > bestRate) { bestRate = rate; best = s; }
  }
  return { type: 'chooseTrump', suit: SUITS[best] };
}

// Card choice from a view.
export function playFromView(view, level, rng) {
  const me = { n: view.n, seat: view.seat, team: view.team, hand: view.hand, counts: view.counts };
  return pickCard(me, tableFromView(view), level, rng);
}

// Card choice for `me` ({ n, seat, team, hand, counts }) at table K. Exported for the lab.
export function pickCard(me, K, level, rng) {
  const lead = K.trick.length ? S(K.trick[0].card) : -1;
  const follow = lead >= 0 ? me.hand.filter((c) => S(c) === lead) : [];
  const options = follow.length ? follow : me.hand.slice();
  if (options.length === 1) return options[0];
  const T = STYLE[level];
  if (T.randomPlay && rng.next() < T.randomPlay) return options[rng.int(options.length)];
  const rule = chooseCard(me.hand, K, me.seat, T);
  const search = LEVELS[level].search;
  if (!search) return rule;

  // Search: try each different card against many imagined deals.
  const cands = [...new Set(options)];
  if (cands.length === 1) return cands[0];
  const pool = unseenPool(me, K, rng);
  const hints = search.hints === false ? [] : bidHints(me, K, T, true);
  const pick = rolloutPick(STYLE[search.rollout]);
  let ruleIdx = cands.indexOf(rule);
  if (ruleIdx < 0) ruleIdx = 0;
  // Paired comparison against the rule card: every candidate is tried in the
  // same imagined deals, and the bot only switches with clear evidence.
  const diff = new Float64Array(cands.length);
  const diffSq = new Float64Array(cands.length);
  const value = new Float64Array(cands.length);
  const myTeam = me.team;
  const start = clock();
  let samples = 0;
  while (samples < search.max && (samples < search.min || clock() - start < search.ms)) {
    const hands = sampleWorld(me, K, pool, rng, hints);
    if (!hands) break;
    for (let i = 0; i < cands.length; i++) {
      const sim = copyTable(K);
      const hs = hands.map((h) => h.slice());
      let tried = false;
      const w = playOut(sim, hs, me.seat, (h, k, seat) => {
        if (!tried && seat === me.seat) { tried = true; return cands[i]; }
        return pick(h, k, seat);
      });
      // Score by points: the other side's target when we win, minus ours when we lose,
      // plus a little for every trick so close calls still pick the stronger card.
      const pts = w === myTeam ? K.targets[1 - myTeam] : -K.targets[myTeam];
      value[i] = pts + 0.05 * (sim.tricksWon[myTeam] - sim.tricksWon[1 - myTeam]);
    }
    for (let i = 0; i < cands.length; i++) {
      const d = value[i] - value[ruleIdx];
      diff[i] += d;
      diffSq[i] += d * d;
    }
    samples++;
  }
  if (samples < 4) return rule;
  let best = ruleIdx;
  let bestGain = 0;
  for (let i = 0; i < cands.length; i++) {
    if (i === ruleIdx) continue;
    const mean = diff[i] / samples;
    const se = Math.sqrt(Math.max(0, diffSq[i] / samples - mean * mean) / samples);
    if (mean > bestGain && mean > (search.z ?? 1.5) * se && mean >= (search.minGain ?? 0.5)) { best = i; bestGain = mean; }
  }
  return cands[best];
}

export function wantsChallenge(st, seat, level, rng = fastRng()) {
  const def = LEVELS[level];
  if (!def.challenge) return false;
  if (st.phase !== 'playing' || !st.challengeOpen || st.challenge || teamOf(seat) === st.declarerTeam) return false;
  const view = observe(st, seat);
  const T = STYLE[level];
  const K = tableFromView(view);
  const pool = unseenPool(view, K, rng);
  const hints = bidHints(view, K, { ...T, inferBids: true }, true);
  const pick = rolloutPick(STYLE[def.challenge.rollout || 'medium']);
  let fails = 0;
  let done = 0;
  for (let k = 0; k < def.challenge.sims; k++) {
    const hands = sampleWorld(view, K, pool, rng, hints);
    if (!hands) continue;
    const w = playOut(copyTable(K), hands, view.turn, pick);
    if (w === view.team) fails++;
    done++;
  }
  if (!done) return false;
  const p = fails / done; // chance the bidding team falls short
  const value = p * view.targets[1 - view.team] - (1 - p) * view.targets[view.team];
  return p >= def.challenge.minFail && value > def.challenge.minValue;
}

// The move a bot in `seat` makes now, or null if it has nothing to do.
export function decideBot(st, seat, level, rng = fastRng()) {
  const view = observe(st, seat);
  switch (st.phase) {
    case 'bidding': return decideBid(view, level, rng);
    case 'chooseTrump': return decideTrump(view, level, rng);
    case 'playing': return { type: 'play', card: dec(playFromView(view, level, rng)) };
    default: return null;
  }
}

// ------------------------------------------------------------------ for the host

const ACTIVE = ['bidding', 'chooseTrump', 'playing'];

// Does a bot need to act? Cheap check, used to schedule the next bot move.
export function botWaiting(st, memo) {
  if (!st || !st.bots || !ACTIVE.includes(st.phase)) return null;
  if (st.phase === 'playing' && st.challengeOpen && !st.challenge) {
    for (let i = 0; i < st.seats.length; i++) {
      const uid = st.seats[i];
      if (!isBot(uid) || teamOf(i) === st.declarerTeam) continue;
      const v = memo.get(`${st.round}:${uid}`);
      if (v === undefined || v) return 'challenge';
    }
  }
  const uid = st.seats[st.turn];
  if (st.turn >= 0 && isBot(uid) && !st.spectators.includes(st.turn)) return 'turn';
  return null;
}

// The next bot move: { uid, action } or null.
export function nextBotMove(st, memo, rng = fastRng()) {
  const waiting = botWaiting(st, memo);
  if (!waiting) return null;
  if (waiting === 'challenge') {
    for (let i = 0; i < st.seats.length; i++) {
      const uid = st.seats[i];
      if (!isBot(uid) || teamOf(i) === st.declarerTeam) continue;
      const key = `${st.round}:${uid}`;
      if (!memo.has(key)) memo.set(key, wantsChallenge(st, i, st.bots[uid] || 'medium', rng));
      if (memo.get(key)) return { uid, action: { type: 'challenge' } };
    }
  }
  const uid = st.seats[st.turn];
  if (st.turn >= 0 && isBot(uid) && !st.spectators.includes(st.turn)) {
    const action = decideBot(st, st.turn, st.bots[uid] || 'medium', rng);
    return action ? { uid, action } : null;
  }
  return null;
}

// How long a bot "thinks" before moving, so people can follow the game.
export function botDelay(st, waiting, rng = fastRng()) {
  if (waiting === 'challenge') return 650;
  if (st.phase === 'bidding') return 800 + rng.int(500);
  if (st.phase === 'chooseTrump') return 1100;
  if (!st.trick.length && st.lastTrick) return 1750; // let the last trick be seen first
  return 600 + rng.int(400);
}
