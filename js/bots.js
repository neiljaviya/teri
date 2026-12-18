// Computer players. Bots run on the host's device, but each one only ever
// sees what a person in its seat would see: its own cards, the bidding, the
// cards on the table and every card played so far this round. observe() is
// the only door into the game state, and it copies nothing else.
//
// Levels
//   easy     often plays a random legal card, rarely bids, never challenges
//   medium   sensible rules of thumb; bids from a quick look at likely deals
//   hard     also remembers every card played and who has run out of a suit
//   extreme  before every card it plays out many possible deals of the cards
//            it can't see and picks the card that works best on average

import { SUITS, MIN_BID, MAX_BID, TARGET_SUM, RACE_TARGET, HAND_SIZE, suitOf, valueOf, teamOf, isBot } from './engine.js?v=8';

const SUIT_IDX = { S: 0, D: 1, C: 2, H: 3 };
const RANK_OF_VALUE = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: '10', 9: '9', 8: '8' };
// Cards are small integers inside the bots: suit * 16 + value (8-14).
const enc = (card) => SUIT_IDX[suitOf(card)] * 16 + valueOf(card);
const dec = (c) => RANK_OF_VALUE[c & 15] + SUITS[c >> 4];
const S = (c) => c >> 4;
const V = (c) => c & 15;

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
    highBid: st.highBid ? { seat: st.highBid.seat, n: st.highBid.n, suit: SUIT_IDX[st.highBid.suit] } : null,
    trump: st.trump ? SUIT_IDX[st.trump] : -1,
    trumpSeat: st.trumpSeat,
    trumpTeam: st.trumpSeat >= 0 ? teamOf(st.trumpSeat) : -1,
    declarerTeam: st.declarerTeam,
    targets: [...st.targets],
    tricksWon: [...st.tricksWon],
    trick,
    lead: trick.length ? S(trick[0].card) : -1,
    tricks: (st.tricks || []).map((t) => conv(t.plays)),
    spect: st.seats.map((_, i) => st.spectators.includes(i)),
  };
}

// ------------------------------------------------------------------ card counting

// Which cards are still out (not in my hand, not played), and which suits
// each player is known to have run out of.
function knowledge(view, rng) {
  const n = view.n;
  const total = Array.from({ length: 4 }, () => new Array(15).fill(0));
  const seen = Array.from({ length: 4 }, () => new Array(15).fill(0));
  for (let s = 0; s < 4; s++) for (let v = 9; v <= 14; v++) total[s][v] = v === 9 ? n - 1 : n;
  const eights = n * HAND_SIZE - 4 * (5 * n + (n - 1));
  const base = Math.floor(eights / 4);
  let extra = eights % 4;

  const voids = new Array(n).fill(0);
  const playedTrumps = new Array(n).fill(0);
  const mark = (c) => { seen[S(c)][V(c)]++; };
  view.hand.forEach(mark);
  const plays = [...view.tricks, view.trick];
  for (const t of plays) {
    if (!t.length) continue;
    const lead = S(t[0].card);
    for (const p of t) {
      mark(p.card);
      if (S(p.card) !== lead) voids[p.seat] |= 1 << lead;
      if (S(p.card) === view.trump) playedTrumps[p.seat]++;
    }
  }
  if (view.trump >= 0) view.spect.forEach((sp, i) => { if (sp) voids[i] |= 1 << view.trump; });

  // The deck has 2 or 3 eights per suit and we don't know which suits got 3.
  const forced = [0, 1, 2, 3].filter((s) => seen[s][8] > base);
  const open = shuffleInPlace([0, 1, 2, 3].filter((s) => seen[s][8] <= base), rng);
  const extras = new Set([...forced, ...open.slice(0, Math.max(0, extra - forced.length))]);
  for (let s = 0; s < 4; s++) total[s][8] = base + (extras.has(s) ? 1 : 0);

  const unseen = total.map((row, s) => row.map((c, v) => Math.max(0, c - seen[s][v])));
  // Make the count of unseen cards match the cards in other hands exactly.
  const needed = view.counts.reduce((a, c, i) => a + (i === view.seat ? 0 : c), 0);
  let have = unseen.reduce((a, row) => a + row.reduce((x, y) => x + y, 0), 0);
  for (let guard = 0; have !== needed && guard < 40; guard++) {
    const s = rng.int(4);
    if (have < needed) { unseen[s][8]++; have++; } else if (unseen[s][8] > 0) { unseen[s][8]--; have--; }
  }
  const suitLeft = unseen.map((row) => row.reduce((a, b) => a + b, 0));
  return { unseen, suitLeft, voids, playedTrumps };
}

// Unseen cards of `suit` that would beat or tie a card of value v.
function unseenAtLeast(know, suit, v) {
  let k = 0;
  for (let x = v; x <= 14; x++) k += know.unseen[suit][x];
  return k;
}

// ------------------------------------------------------------------ imagining the other hands

// Deal the unseen cards to the other players at random, respecting what is
// known: hand sizes, suits they have run out of, and (optionally) that the
// player who set trump holds a decent number of trumps.
function sampleWorld(view, know, rng, bias) {
  const n = view.n;
  const me = view.seat;
  const pool = [[], [], [], []];
  for (let s = 0; s < 4; s++) for (let v = 8; v <= 14; v++) for (let k = 0; k < know.unseen[s][v]; k++) pool[s].push(s * 16 + v);
  const others = [];
  for (let i = 0; i < n; i++) if (i !== me && view.counts[i] > 0) others.push(i);

  for (let attempt = 0; attempt < 40; attempt++) {
    const useVoids = attempt < 30;
    const hands = Array.from({ length: n }, (_, i) => (i === me ? view.hand.slice() : []));
    const cap = view.counts.slice();
    cap[me] = 0;
    const cards = pool.map((p) => shuffleInPlace(p.slice(), rng));
    if (bias && attempt < 15 && bias.seat !== me && cap[bias.seat] > 0) {
      const want = Math.min(bias.trumps, cap[bias.seat], cards[bias.suit].length);
      for (let k = 0; k < want; k++) { hands[bias.seat].push(cards[bias.suit].pop()); cap[bias.seat]--; }
    }
    const canHold = (i, s) => cap[i] > 0 && (!useVoids || !(know.voids[i] & (1 << s)));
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

// Roughly how many trumps a player who chose trump is likely to hold.
function trumpBias(view, know) {
  if (view.trump < 0 || view.trumpSeat < 0 || view.trumpSeat === view.seat) return null;
  const bid = view.highBid ? view.highBid.n : 0;
  const start = bid >= 18 ? 9 : bid >= 16 ? 8 : bid ? 7 : 6;
  const still = Math.max(0, start - know.playedTrumps[view.trumpSeat]);
  return still > 0 ? { seat: view.trumpSeat, suit: view.trump, trumps: still } : null;
}

// ------------------------------------------------------------------ fast play-out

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
function seatsAfter(ctx, seat) {
  const left = activeCount(ctx.spect) - ctx.trick.length - 1;
  const out = [];
  let i = seat;
  while (out.length < left) {
    i = nextActive(ctx.spect, ctx.n, i);
    if (i === seat) break;
    out.push(i);
  }
  return out;
}

// Mirrors the engine: players with no trumps sit out once someone holds only trumps.
function updateSpect(sim) {
  let allTrump = false;
  for (let i = 0; i < sim.n; i++) {
    const h = sim.hands[i];
    if (sim.spect[i] || !h.length) continue;
    if (h.every((c) => S(c) === sim.trump)) { allTrump = true; break; }
  }
  if (!allTrump) return;
  for (let i = 0; i < sim.n; i++) {
    const h = sim.hands[i];
    if (!sim.spect[i] && h.length && !h.some((c) => S(c) === sim.trump)) sim.spect[i] = true;
  }
}

function makeSim(view, hands, over = {}) {
  return {
    n: view.n,
    hands,
    trick: view.trick.map((p) => ({ seat: p.seat, card: p.card })),
    lead: view.lead,
    turn: view.turn,
    trump: view.trump,
    trumpTeam: view.trumpSeat >= 0 ? teamOf(view.trumpSeat) : -1,
    tricksWon: view.tricksWon.slice(),
    targets: view.targets.slice(),
    spect: view.spect.slice(),
    ...over,
  };
}

// Plays the round out with `policy` for everyone. Returns the winning team.
function playOut(sim, policy) {
  for (let guard = 0; guard < 400; guard++) {
    const seat = sim.turn;
    const hand = sim.hands[seat];
    const card = policy(hand, sim, seat);
    hand.splice(hand.indexOf(card), 1);
    sim.trick.push({ seat, card });
    if (sim.trick.length === 1) sim.lead = S(card);
    if (sim.trick.length < activeCount(sim.spect)) { sim.turn = nextActive(sim.spect, sim.n, seat); continue; }

    const w = winnerOf(sim.trick, sim.trump);
    const t = teamOf(w.seat);
    sim.tricksWon[t]++;
    sim.trick = [];
    sim.lead = -1;
    if (sim.tricksWon[t] >= sim.targets[t]) return t;
    updateSpect(sim);
    let teams = 0;
    let firstActive = -1;
    for (let i = 0; i < sim.n; i++) if (!sim.spect[i]) { teams |= 1 << teamOf(i); if (firstActive < 0) firstActive = i; }
    if (teams !== 3) {
      const only = teams === 1 ? 0 : 1;
      sim.tricksWon[only] += sim.hands[firstActive].length;
      return only;
    }
    if (!sim.hands[firstActive].length) return sim.tricksWon[0] >= sim.targets[0] ? 0 : 1;
    sim.turn = sim.spect[w.seat] ? nextActive(sim.spect, sim.n, w.seat) : w.seat;
  }
  return sim.tricksWon[0] >= sim.tricksWon[1] ? 0 : 1;
}

// ------------------------------------------------------------------ rules of thumb

const lowest = (cards) => cards.reduce((a, b) => (V(b) < V(a) ? b : a));
const highest = (cards) => cards.reduce((a, b) => (V(b) > V(a) ? b : a));

// Throw away the least useful card: the lowest, from the shortest suit.
function discard(cards, hand) {
  const len = [0, 0, 0, 0];
  for (const c of hand) len[S(c)]++;
  return cards.reduce((a, b) => (V(b) < V(a) || (V(b) === V(a) && len[S(b)] < len[S(a)]) ? b : a));
}

function leadCard(hand, ctx, seat, know) {
  const trump = ctx.trump;
  const myTeam = teamOf(seat);
  const trumps = hand.filter((c) => S(c) === trump);
  const rest = hand.filter((c) => S(c) !== trump);
  if (!rest.length) return highest(trumps);
  const onTrumpTeam = myTeam === ctx.trumpTeam;

  if (know) {
    const opps = [];
    const mates = [];
    for (let i = 0; i < ctx.n; i++) if (i !== seat && !ctx.spect[i]) (teamOf(i) === myTeam ? mates : opps).push(i);
    const trumpsOut = know.suitLeft[trump] > 0;
    // A side-suit card nobody can beat, unless an opponent can ruff it.
    for (let s = 0; s < 4; s++) {
      if (s === trump) continue;
      const mine = rest.filter((c) => S(c) === s);
      if (!mine.length) continue;
      const top = highest(mine);
      const ruffable = trumpsOut && opps.some((o) => know.voids[o] & (1 << s));
      if (!unseenAtLeast(know, s, V(top)) && !ruffable) return top;
    }
    if (trumps.length && onTrumpTeam && trumpsOut) {
      const top = highest(trumps);
      if (!unseenAtLeast(know, trump, V(top))) return top; // draw their trumps
    }
    if (onTrumpTeam && trumps.length >= 3 && trumps.length * 2.5 >= hand.length && trumpsOut) return highest(trumps);
    // Lead low where a partner can ruff or win, away from suits opponents can ruff.
    let best = -1;
    let bestScore = -Infinity;
    for (let s = 0; s < 4; s++) {
      if (s === trump) continue;
      const k = rest.filter((c) => S(c) === s).length;
      if (!k) continue;
      let score = k;
      if (trumpsOut && mates.some((m) => know.voids[m] & (1 << s))) score += 3;
      if (trumpsOut && opps.some((o) => know.voids[o] & (1 << s))) score -= 5;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    return lowest(rest.filter((c) => S(c) === best));
  }

  if (onTrumpTeam && trumps.length >= 3 && trumps.length * 2.5 >= hand.length) return highest(trumps);
  let best = -1;
  let bestLen = -1;
  let bestTop = -1;
  for (let s = 0; s < 4; s++) {
    if (s === trump) continue;
    const mine = rest.filter((c) => S(c) === s);
    if (!mine.length) continue;
    const top = V(highest(mine));
    if (mine.length > bestLen || (mine.length === bestLen && top > bestTop)) { best = s; bestLen = mine.length; bestTop = top; }
  }
  const cards = rest.filter((c) => S(c) === best);
  const top = highest(cards);
  return V(top) === 14 ? top : lowest(cards);
}

// The card a sensible player would pick. `know` (card counting) makes it sharper.
function ruleCard(hand, ctx, seat, know) {
  if (!ctx.trick.length) return leadCard(hand, ctx, seat, know);
  const trump = ctx.trump;
  const lead = ctx.lead;
  const myTeam = teamOf(seat);
  const win = winnerOf(ctx.trick, trump);
  const wc = win.card;
  const trumped = S(wc) === trump && lead !== trump;
  const partnerWins = teamOf(win.seat) === myTeam;
  const after = seatsAfter(ctx, seat);
  const oppsAfter = after.filter((i) => teamOf(i) !== myTeam);
  const follow = hand.filter((c) => S(c) === lead);

  if (follow.length) {
    if (partnerWins) {
      if (know && oppsAfter.length && !trumped) {
        const ruffRisk = lead !== trump && know.suitLeft[trump] > 0 && oppsAfter.some((o) => know.voids[o] & (1 << lead));
        const atRisk = unseenAtLeast(know, lead, V(wc)) > 0;
        if (atRisk && !ruffRisk) {
          const safe = follow.filter((c) => V(c) >= V(wc) && !unseenAtLeast(know, lead, V(c)));
          if (safe.length) return lowest(safe);
        }
      }
      return lowest(follow);
    }
    if (trumped) return lowest(follow);
    const beaters = follow.filter((c) => V(c) >= V(wc));
    if (!beaters.length) return lowest(follow);
    if (!oppsAfter.length) return lowest(beaters);
    if (know) {
      const safe = beaters.filter((c) => !unseenAtLeast(know, lead, V(c)));
      if (safe.length) return lowest(safe);
    }
    return highest(beaters);
  }

  const trumps = hand.filter((c) => S(c) === trump);
  const rest = hand.filter((c) => S(c) !== trump);
  if (partnerWins) return rest.length ? discard(rest, hand) : lowest(trumps);
  if (trumps.length) {
    const need = S(wc) === trump ? V(wc) : 0;
    const beaters = trumps.filter((c) => V(c) >= need);
    if (beaters.length) {
      if (!oppsAfter.length) return lowest(beaters);
      if (know) {
        const overruff = oppsAfter.some((o) => know.voids[o] & (1 << lead));
        if (overruff) {
          const safe = beaters.filter((c) => !unseenAtLeast(know, trump, V(c)));
          if (safe.length) return lowest(safe);
        }
      }
      return lowest(beaters);
    }
  }
  return rest.length ? discard(rest, hand) : lowest(trumps);
}

const quickPolicy = (hand, sim, seat) => ruleCard(hand, sim, seat, null);

// ------------------------------------------------------------------ decisions

export const SETTINGS = {
  easy: { bidSims: 0, trumpSims: 0, challengeSims: 0 },
  medium: { bidSims: 24, trumpSims: 12, challengeSims: 16, bidMargin: 2 },
  hard: { bidSims: 48, trumpSims: 24, challengeSims: 32, bidMargin: 1 },
  extreme: { bidSims: 96, trumpSims: 48, challengeSims: 72, bidMargin: 0.5, playMs: 260, playMin: 24, playMax: 400 },
};

function legal(view) {
  if (!view.trick.length) return view.hand.slice();
  const f = view.hand.filter((c) => S(c) === view.lead);
  return f.length ? f : view.hand.slice();
}

// Distribution of my team's tricks over many imagined deals if `suit` is
// trump and `leader` leads. Used for bidding and picking trump.
export function trickOdds(view, rng, suit, leader, sims, bias, targets = [TARGET_SUM, TARGET_SUM]) {
  const know = knowledge(view, rng);
  const dist = new Array(TARGET_SUM + 1).fill(0);
  let wins = 0;
  let done = 0;
  for (let k = 0; k < sims; k++) {
    const hands = sampleWorld(view, know, rng, bias);
    if (!hands) continue;
    const sim = makeSim(view, hands, {
      trick: [], lead: -1, turn: leader, trump: suit, trumpTeam: teamOf(leader),
      tricksWon: [0, 0], targets: targets.slice(), spect: new Array(view.n).fill(false),
    });
    updateSpect(sim);
    if (sim.spect[leader]) sim.turn = nextActive(sim.spect, sim.n, leader);
    const w = playOut(sim, quickPolicy);
    if (w === view.team) wins++;
    dist[Math.min(TARGET_SUM, sim.tricksWon[view.team])]++;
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
  const min = view.highBid ? view.highBid.n + 1 : MIN_BID;
  const pass = { type: 'pass' };
  if (min > MAX_BID) return pass;
  const hb = view.highBid;
  const partnerHolds = hb && teamOf(hb.seat) === view.team;
  const len = [0, 0, 0, 0];
  for (const c of view.hand) len[S(c)]++;

  if (level === 'easy') {
    const s = len.indexOf(Math.max(...len));
    if (!partnerHolds && len[s] >= 10 && min <= 15) return { type: 'bid', n: min, suit: SUITS[s] };
    return pass;
  }
  const cfg = SETTINGS[level];
  if (partnerHolds && level === 'medium') return pass;

  let best = -1;
  let bestValue = -Infinity;
  const longest = Math.max(...len);
  for (let s = 0; s < 4; s++) {
    if (len[s] < 5 || len[s] < longest - 2) continue; // only the long suits make sense as trump
    const odds = trickOdds(view, rng, s, view.seat, cfg.bidSims, null);
    const value = contractValue(odds.atLeast(min), min);
    if (value > bestValue) { bestValue = value; best = s; }
  }
  if (best < 0) return pass;

  let bar = cfg.bidMargin;
  if (hb && level !== 'medium') {
    // What happens if we let the current high bid stand?
    const bias = { seat: hb.seat, suit: hb.suit, trumps: hb.n >= 18 ? 9 : hb.n >= 16 ? 8 : 7 };
    if (bias.trumps > view.counts[hb.seat]) bias.trumps = view.counts[hb.seat];
    const odds = trickOdds({ ...view, trump: hb.suit, trumpSeat: hb.seat }, rng, hb.suit, hb.seat, Math.round(cfg.bidSims / 2), bias);
    const theirs = odds.atLeast(partnerHolds ? hb.n : TARGET_SUM - hb.n);
    // For us: partner's contract made, or our defence against theirs.
    const standing = partnerHolds ? contractValue(theirs, hb.n) : contractValue(theirs, TARGET_SUM - hb.n);
    if (partnerHolds) bar = Math.max(bar, standing + 3); // only overbid a partner for a clearly better contract
    else {
      // Let them play it if we expect to beat them; outbid if we'd do better ourselves.
      // Only the extreme bot will bid at a small expected loss to stop a likely contract.
      const floor = level === 'extreme' ? -4 : cfg.bidMargin;
      bar = Math.min(cfg.bidMargin + 6, Math.max(floor, standing + 1));
    }
  }
  return bestValue > bar ? { type: 'bid', n: min, suit: SUITS[best] } : pass;
}

function decideTrump(view, level, rng) {
  const len = [0, 0, 0, 0];
  for (const c of view.hand) len[S(c)]++;
  if (level === 'easy') return { type: 'chooseTrump', suit: SUITS[len.indexOf(Math.max(...len))] };
  const cfg = SETTINGS[level];
  let best = 0;
  let bestRate = -1;
  for (let s = 0; s < 4; s++) {
    if (len[s] < 3) continue;
    const odds = trickOdds(view, rng, s, view.seat, cfg.trumpSims, null, [RACE_TARGET, RACE_TARGET]);
    const rate = odds.winRate + len[s] * 0.001;
    if (rate > bestRate) { bestRate = rate; best = s; }
  }
  return { type: 'chooseTrump', suit: SUITS[best] };
}

function decidePlay(view, level, rng) {
  const options = legal(view);
  if (options.length === 1) return options[0];
  if (level === 'easy') return rng.next() < 0.55 ? options[rng.int(options.length)] : ruleCard(view.hand, view, view.seat, null);
  if (level === 'medium') return ruleCard(view.hand, view, view.seat, null);
  const know = knowledge(view, rng);
  const fallback = ruleCard(view.hand, view, view.seat, know);
  if (level === 'hard') return fallback;

  // Extreme: try each different card against many imagined deals.
  const cands = [...new Set(options)];
  if (cands.length === 1) return cands[0];
  const cfg = SETTINGS.extreme;
  const bias = trumpBias(view, know);
  const totals = new Float64Array(cands.length);
  const myTeam = view.team;
  const start = clock();
  let samples = 0;
  while (samples < cfg.playMax && (samples < cfg.playMin || clock() - start < cfg.playMs)) {
    const hands = sampleWorld(view, know, rng, bias);
    if (!hands) break;
    for (let i = 0; i < cands.length; i++) {
      const sim = makeSim(view, hands.map((h) => h.slice()));
      let tried = false;
      const w = playOut(sim, (h, s, seat) => {
        if (!tried && seat === view.seat) { tried = true; return cands[i]; }
        return quickPolicy(h, s, seat);
      });
      // Score by points: the other side's target when we win, minus ours when we lose,
      // plus a little for every trick so close calls still pick the stronger card.
      const pts = w === myTeam ? view.targets[1 - myTeam] : -view.targets[myTeam];
      totals[i] += pts + 0.05 * (sim.tricksWon[myTeam] - sim.tricksWon[1 - myTeam]);
    }
    samples++;
  }
  if (!samples) return fallback;
  let best = cands.indexOf(fallback);
  if (best < 0) best = 0;
  for (let i = 0; i < cands.length; i++) if (totals[i] > totals[best] + 1e-9) best = i;
  return cands[best];
}

export function wantsChallenge(st, seat, level, rng = fastRng()) {
  if (level === 'easy') return false;
  if (st.phase !== 'playing' || !st.challengeOpen || st.challenge || teamOf(seat) === st.declarerTeam) return false;
  const view = observe(st, seat);
  const cfg = SETTINGS[level];
  const know = knowledge(view, rng);
  const bias = trumpBias(view, know);
  let fails = 0;
  let done = 0;
  for (let k = 0; k < cfg.challengeSims; k++) {
    const hands = sampleWorld(view, know, rng, bias);
    if (!hands) continue;
    const w = playOut(makeSim(view, hands), quickPolicy);
    if (w === view.team) fails++;
    done++;
  }
  if (!done) return false;
  const p = fails / done; // chance the bidding team falls short
  const value = p * view.targets[1 - view.team] - (1 - p) * view.targets[view.team];
  if (level === 'medium') return p >= 0.78;
  if (level === 'hard') return p >= 0.62 && value > 1.5;
  return p >= 0.56 && value > 0.5;
}

// The move a bot in `seat` makes now, or null if it has nothing to do.
export function decideBot(st, seat, level, rng = fastRng()) {
  const view = observe(st, seat);
  switch (st.phase) {
    case 'bidding': return decideBid(view, level, rng);
    case 'chooseTrump': return decideTrump(view, level, rng);
    case 'playing': return { type: 'play', card: dec(decidePlay(view, level, rng)) };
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
