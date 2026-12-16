// Run with: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame, applyAction, buildDeck, deckComposition, seededRng, secureRng, shuffle,
  trickWinner, sortHand, publicView, legalCards, suitOf, teamOf, SUITS, RANKS,
  riffle, cutDeck, handShuffle, dealCards, gatherPack, BUNCHES,
} from '../js/engine.js';

const uids = (n) => Array.from({ length: n }, (_, i) => `u${i}`);

function seatedGame(teamSize = 3, seed = 7) {
  let s = createGame({ teamSize });
  const n = teamSize * 2;
  for (let i = 0; i < n; i++) s = ok(s, `u${i}`, { type: 'sit', seat: i, name: `P${i + 1}` });
  return { s, rng: seededRng(seed), n };
}

function ok(state, uid, action, ctx = {}) {
  const r = applyAction(state, { uid, isHost: uid === 'u0' }, action, { rng: seededRng(99), ...ctx });
  assert.equal(r.error, undefined, `${uid} ${JSON.stringify(action)} -> ${r.error}`);
  return r.state;
}
function bad(state, uid, action, ctx = {}) {
  const r = applyAction(state, { uid, isHost: uid === 'u0' }, action, { rng: seededRng(99), ...ctx });
  assert.ok(r.error, `expected ${JSON.stringify(action)} to fail`);
  assert.equal(r.state, state);
  return r.error;
}

function started(teamSize = 3, seed = 7) {
  const { s, n } = seatedGame(teamSize);
  const r = applyAction(s, { uid: 'u0', isHost: true }, { type: 'start' }, { rng: seededRng(seed) });
  assert.equal(r.error, undefined);
  return { s: r.state, n };
}

test('deck: 6 players = 150 cards, A-10 x6, 9 x5, 8s two or three per suit', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const comp = deckComposition(6, seededRng(seed));
    let eights = [];
    for (const s of SUITS) {
      for (const r of ['A', 'K', 'Q', 'J', '10']) assert.equal(comp[s][r], 6);
      assert.equal(comp[s]['9'], 5);
      eights.push(comp[s]['8']);
    }
    assert.deepEqual([...eights].sort(), [2, 2, 3, 3]);
    assert.equal(buildDeck(6, seededRng(seed)).length, 150);
  }
});

test('deck: 8 players = 200 cards, A-10 x8, 9 x7, 8 x3', () => {
  const deck = buildDeck(8, seededRng(3));
  assert.equal(deck.length, 200);
  const count = (c) => deck.filter((x) => x === c).length;
  for (const s of SUITS) {
    for (const r of ['A', 'K', 'Q', 'J', '10']) assert.equal(count(r + s), 8);
    assert.equal(count('9' + s), 7);
    assert.equal(count('8' + s), 3);
  }
});

test('which suits get the extra 8s varies', () => {
  const seen = new Set();
  for (let i = 0; i < 100; i++) {
    const comp = deckComposition(6, secureRng());
    seen.add(SUITS.filter((s) => comp[s]['8'] === 3).join(''));
  }
  assert.ok(seen.size >= 4, `only saw ${[...seen]}`);
});

test('secure shuffle is uniform enough (card position chi-square)', () => {
  const rng = secureRng();
  const trials = 30000;
  const counts = Array(10).fill(0);
  for (let t = 0; t < trials; t++) {
    const a = shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], rng);
    counts[a.indexOf(0)]++;
  }
  const exp = trials / 10;
  const chi = counts.reduce((sum, c) => sum + (c - exp) ** 2 / exp, 0);
  assert.ok(chi < 30, `chi-square ${chi.toFixed(1)} too high: ${counts}`); // df=9, p≈0.0004
});

test('dealing gives every player 25 sorted cards from the full deck', () => {
  for (const size of [3, 4]) {
    const { s, n } = started(size);
    assert.equal(s.phase, 'bidding');
    const all = s.hands.flat().sort();
    assert.equal(all.length, n * 25);
    for (const h of s.hands) assert.equal(h.length, 25);
    // composition check of the dealt cards
    const count = (c) => all.filter((x) => x === c).length;
    assert.equal(count('AS'), n);
    assert.equal(count('9H'), n - 1);
  }
});

test('hands are sorted Spade, Diamond, Club, Heart, high to low', () => {
  assert.deepEqual(sortHand(['8H', 'AS', '10D', 'KC', 'QS', 'AH', '9D']), ['AS', 'QS', '10D', '9D', 'KC', 'AH', '8H']);
});

test('later identical card wins the trick (P6 beats P5 with the same A♠)', () => {
  const plays = ['8S', '8S', '8S', '8S', 'AS', 'AS'].map((card, seat) => ({ seat, card }));
  assert.equal(trickWinner(plays, 'H').seat, 5);
});

test('trump beats the led suit; off-suit discards never win', () => {
  const plays = [
    { seat: 0, card: 'KD' }, { seat: 1, card: 'AS' }, { seat: 2, card: '8C' },
    { seat: 3, card: 'AD' }, { seat: 4, card: '9C' }, { seat: 5, card: 'AH' },
  ];
  assert.equal(trickWinner(plays, 'C').seat, 4); // 9C over 8C, both trump
  assert.equal(trickWinner(plays, 'H').seat, 5);
  assert.equal(trickWinner(plays, 'S').seat, 1);
  assert.equal(trickWinner(plays, null).seat, 3); // highest diamond
});

test('legal cards: must follow the led suit when possible', () => {
  assert.deepEqual(legalCards(['AS', 'KD', '9D', 'QH'], 'D'), ['KD', '9D']);
  assert.deepEqual(legalCards(['AS', 'QH'], 'D'), ['AS', 'QH']);
  assert.deepEqual(legalCards(['AS', 'QH'], null), ['AS', 'QH']);
});

// Force a known start position: first card to seat 5 (B3), so A1 (seat 0) bids first.
function withFirstSeat(s, first) {
  return { ...s, firstSeat: first, turn: (first + 1) % s.seats.length };
}

test("the bidding example: A1 14♠ … B3 15♣ → B needs 15, A needs 11, B3 leads", () => {
  let { s } = started(3);
  s = withFirstSeat(s, 5);
  s = ok(s, 'u0', { type: 'bid', n: 14, suit: 'S' });
  for (const u of ['u1', 'u2', 'u3', 'u4']) s = ok(s, u, { type: 'pass' });
  s = ok(s, 'u5', { type: 'bid', n: 15, suit: 'C' });
  for (const u of ['u0', 'u1', 'u2', 'u3']) s = ok(s, u, { type: 'pass' });
  assert.equal(s.phase, 'bidding');
  s = ok(s, 'u4', { type: 'pass' });
  assert.equal(s.phase, 'playing');
  assert.equal(s.trump, 'C');
  assert.equal(s.declarerTeam, 1);
  assert.deepEqual(s.targets, [11, 15]);
  assert.equal(s.turn, 5);
});

test('bids must go up, start at 14, stop at 25, and be in turn', () => {
  let { s } = started(3);
  s = withFirstSeat(s, 5);
  bad(s, 'u1', { type: 'bid', n: 14, suit: 'S' }); // not your turn
  bad(s, 'u0', { type: 'bid', n: 13, suit: 'S' });
  bad(s, 'u0', { type: 'bid', n: 14, suit: 'X' });
  s = ok(s, 'u0', { type: 'bid', n: 16, suit: 'H' });
  bad(s, 'u1', { type: 'bid', n: 16, suit: 'S' });
  s = ok(s, 'u1', { type: 'bid', n: 17, suit: 'S' });
  s = ok(s, 'u2', { type: 'bid', n: 25, suit: 'D' }); // nobody can top 25: bidding closes
  assert.equal(s.phase, 'playing');
  assert.deepEqual(s.targets, [25, 1]);
});

test('teammates can raise their own side and passing does not knock you out', () => {
  let { s } = started(3);
  s = withFirstSeat(s, 5);
  s = ok(s, 'u0', { type: 'bid', n: 14, suit: 'S' });
  s = ok(s, 'u1', { type: 'pass' });
  s = ok(s, 'u2', { type: 'bid', n: 15, suit: 'S' }); // teammate of u0
  s = ok(s, 'u3', { type: 'pass' });
  s = ok(s, 'u4', { type: 'pass' });
  s = ok(s, 'u5', { type: 'pass' });
  s = ok(s, 'u0', { type: 'pass' });
  s = ok(s, 'u1', { type: 'bid', n: 16, suit: 'D' }); // passed earlier, bids now
  for (const u of ['u2', 'u3', 'u4', 'u5', 'u0']) s = ok(s, u, { type: 'pass' });
  assert.equal(s.phase, 'playing');
  assert.equal(s.trumpSeat, 1);
});

test('nobody bids: first-card player picks trump, race to 13, no challenge', () => {
  let { s } = started(3);
  s = withFirstSeat(s, 2);
  for (const u of ['u3', 'u4', 'u5', 'u0', 'u1']) s = ok(s, u, { type: 'pass' });
  assert.equal(s.phase, 'bidding');
  s = ok(s, 'u2', { type: 'pass' });
  assert.equal(s.phase, 'chooseTrump');
  assert.equal(s.turn, 2);
  bad(s, 'u3', { type: 'chooseTrump', suit: 'H' });
  s = ok(s, 'u2', { type: 'chooseTrump', suit: 'H' });
  assert.deepEqual(s.targets, [13, 13]);
  assert.equal(s.turn, 2);
  s = ok(s, 'u2', { type: 'play', card: s.hands[2][0] });
  assert.equal(s.challengeOpen, false);
  bad(s, 'u3', { type: 'challenge' });
});

function biddingDone(seed = 7) {
  // B3 (seat 5) wins 15 clubs, leads.
  let { s } = started(3, seed);
  s = withFirstSeat(s, 5);
  s = ok(s, 'u0', { type: 'bid', n: 14, suit: 'S' });
  for (const u of ['u1', 'u2', 'u3', 'u4']) s = ok(s, u, { type: 'pass' });
  s = ok(s, 'u5', { type: 'bid', n: 15, suit: 'C' });
  for (const u of ['u0', 'u1', 'u2', 'u3', 'u4']) s = ok(s, u, { type: 'pass' });
  return s;
}

test('challenge window: only opponents, only between the first and second card of the round', () => {
  let s = biddingDone();
  bad(s, 'u0', { type: 'challenge' }); // before the first card
  s = ok(s, 'u5', { type: 'play', card: s.hands[5][0] });
  assert.equal(s.challengeOpen, true);
  bad(s, 'u1', { type: 'challenge' }); // u1 is on team B (the bidders)
  const s2 = ok(s, 'u2', { type: 'challenge' }); // A2 challenges even though it's A1's turn
  assert.deepEqual(s2.challenge, { seat: 2 });
  bad(s2, 'u4', { type: 'challenge' }); // only once
  // Without a challenge, the window closes as soon as the next card lands.
  const legal = legalCards(s.hands[0], s.leadSuit)[0];
  const s3 = ok(s, 'u0', { type: 'play', card: legal });
  assert.equal(s3.challengeOpen, false);
  bad(s3, 'u2', { type: 'challenge' });
});

test('one card per player per trick; must follow suit; cannot play cards you do not hold', () => {
  let s = biddingDone();
  const lead = s.hands[5].find((c) => s.hands[0].some((x) => suitOf(x) === suitOf(c)) && s.hands[0].some((x) => suitOf(x) !== suitOf(c)));
  s = ok(s, 'u5', { type: 'play', card: lead });
  bad(s, 'u5', { type: 'play', card: s.hands[5][0] }); // double play
  const offSuit = s.hands[0].find((c) => suitOf(c) !== s.leadSuit);
  assert.match(bad(s, 'u0', { type: 'play', card: offSuit }), /follow/);
  bad(s, 'u0', { type: 'play', card: 'ZZ' });
  const follow = s.hands[0].find((c) => suitOf(c) === s.leadSuit);
  s = ok(s, 'u0', { type: 'play', card: follow });
  assert.equal(s.trick.length, 2);
  assert.equal(s.hands[0].length, 24);
  assert.equal(s.hands[5].length, 24);
});

function playRandomly(s, rng, { stopAtRoundEnd = true } = {}) {
  let guard = 0;
  while (s.phase === 'playing') {
    const seat = s.turn;
    const card = legalCards(s.hands[seat], s.trick.length ? s.leadSuit : null)[rng.int(legalCards(s.hands[seat], s.trick.length ? s.leadSuit : null).length)];
    s = ok(s, `u${seat}`, { type: 'play', card });
    if (++guard > 400) throw new Error('round did not end');
  }
  return s;
}

test('round ends the moment a team reaches its target; loser takes its own target', () => {
  let s = biddingDone(11);
  s = playRandomly(s, seededRng(5));
  assert.equal(s.phase, 'roundOver');
  const r = s.result;
  assert.ok(s.tricksWon[r.winTeam] === s.targets[r.winTeam] || s.spectators.length > 0);
  assert.ok(s.tricksWon[r.loseTeam] < s.targets[r.loseTeam]);
  assert.equal(r.points, s.targets[r.loseTeam]);
  assert.deepEqual(s.scores, r.loseTeam === 0 ? [r.points, 0] : [0, r.points]);
});

test('a challenge multiplies the loser\'s points by 4', () => {
  let s = biddingDone(13);
  s = ok(s, 'u5', { type: 'play', card: s.hands[5][0] });
  s = ok(s, 'u0', { type: 'challenge' });
  s = playRandomly(s, seededRng(8));
  const r = s.result;
  assert.equal(r.mult, 4);
  assert.equal(r.points, s.targets[r.loseTeam] * 4);
  assert.equal(r.challengeSeat, 0);
});

test('spectators: if anyone holds only trumps, players without trumps sit out', () => {
  let s = biddingDone();
  // Rig the hands (trump is clubs). Seat 5 leads; everyone has 2 cards.
  s.hands = [['AS', 'KS'], ['9C', '8C'], ['QD', 'JD'], ['AC', 'KH'], ['AH', 'QH'], ['10S', 'JC']];
  s.turn = 5;
  s = ok(s, 'u5', { type: 'play', card: '10S' });
  s = ok(s, 'u0', { type: 'play', card: 'AS' });
  s = ok(s, 'u1', { type: 'play', card: '8C' });
  s = ok(s, 'u2', { type: 'play', card: 'QD' });
  s = ok(s, 'u3', { type: 'play', card: 'KH' });
  s = ok(s, 'u4', { type: 'play', card: 'AH' });
  // u1 won with the trump 8C. u1 has only trumps left (9C) → 0, 2, 4 have none → spectators.
  assert.equal(s.lastTrick.winner, 1);
  assert.deepEqual(s.spectators.sort(), [0, 2, 4]);
  // Only team B (1, 3, 5) is still active, so it takes the remaining trick.
  assert.ok(s.phase === 'roundOver' || s.phase === 'gameOver');
  assert.equal(s.tricksWon[1], 2);
  assert.equal(s.trickNo, 2);
});

test('spectators are skipped in turn order and cannot play', () => {
  let s = biddingDone();
  // Trump clubs. Seat 0 has only trumps, seat 3 has none -> seat 3 sits out.
  s.hands = [['AC', 'KC', 'QC'], ['AS', 'KS', '9C'], ['AD', 'KD', 'JC'], ['AH', 'KH', 'QH'], ['QS', 'JS', '10C'], ['10S', '9S', '8C']];
  s.turn = 5;
  s = ok(s, 'u5', { type: 'play', card: '10S' });
  s = ok(s, 'u0', { type: 'play', card: 'AC' });
  s = ok(s, 'u1', { type: 'play', card: 'AS' });
  s = ok(s, 'u2', { type: 'play', card: 'AD' });
  s = ok(s, 'u3', { type: 'play', card: 'AH' });
  s = ok(s, 'u4', { type: 'play', card: 'QS' });
  assert.deepEqual(s.spectators, [3]);
  assert.equal(s.turn, 0); // AC won
  s = ok(s, 'u0', { type: 'play', card: 'KC' });
  s = ok(s, 'u1', { type: 'play', card: '9C' });
  s = ok(s, 'u2', { type: 'play', card: 'JC' });
  assert.equal(s.turn, 4); // seat 3 skipped
  bad(s, 'u3', { type: 'play', card: 'KH' });
  s = ok(s, 'u4', { type: 'play', card: '10C' });
  s = ok(s, 'u5', { type: 'play', card: '8C' });
  assert.equal(s.lastTrick.plays.length, 5);
  assert.equal(s.hands[3].length, 2);
});

test('public view hides every hand', () => {
  const { s } = started(3);
  const v = publicView(s);
  assert.equal(v.hands, undefined);
  assert.deepEqual(v.handCounts, [25, 25, 25, 25, 25, 25]);
  assert.ok(!JSON.stringify(v).match(/"(A|K|Q|J|10|9|8)[SDCH]"/));
});

test('lobby: seats, host-only controls, team size, claiming an offline seat', () => {
  let s = createGame({ teamSize: 3 });
  s = ok(s, 'u0', { type: 'sit', seat: 0, name: 'Nick' });
  bad(s, 'u1', { type: 'sit', seat: 0, name: 'X' });
  s = ok(s, 'u1', { type: 'sit', seat: 3, name: 'Asha' });
  s = ok(s, 'u1', { type: 'sit', seat: 1, name: 'Asha' }); // moves
  assert.deepEqual(s.seats.slice(0, 4), ['u0', 'u1', '', '']);
  bad(s, 'u1', { type: 'start' });
  bad(s, 'u0', { type: 'start' }); // seats not full
  bad(s, 'u1', { type: 'settings', teamSize: 4 });
  s = ok(s, 'u0', { type: 'settings', teamSize: 4, targetScore: 150 });
  assert.equal(s.seats.length, 8);
  for (let i = 2; i < 8; i++) s = ok(s, `u${i}`, { type: 'sit', seat: i, name: `P${i}` });
  s = ok(s, 'u0', { type: 'start' });
  assert.equal(s.hands.every((h) => h.length === 25), true);
  bad(s, 'u9', { type: 'claimSeat', seat: 3, name: 'New' }, { isOnline: () => true });
  s = ok(s, 'u9', { type: 'claimSeat', seat: 3, name: 'New' }, { isOnline: () => false });
  assert.equal(s.seats[3], 'u9');
});

test('game ends when a team reaches the losing score', () => {
  let { s } = started(3, 21);
  s.settings.targetScore = 30;
  const rng = seededRng(4);
  let rounds = 0;
  while (s.phase !== 'gameOver') {
    if (s.phase === 'roundOver') s = ok(s, 'u0', { type: 'next' });
    while (s.phase === 'bidding') s = ok(s, `u${s.turn}`, { type: 'pass' });
    if (s.phase === 'chooseTrump') s = ok(s, `u${s.turn}`, { type: 'chooseTrump', suit: SUITS[rng.int(4)] });
    s = playRandomly(s, rng);
    if (++rounds > 50) throw new Error('game never ended');
  }
  assert.ok(Math.max(...s.scores) >= 30);
  assert.equal(s.result.gameLoser, s.scores[0] >= 30 ? 0 : 1);
});

// ---------------------------------------------------------------- real-life dealing

const bag = (cards) => [...cards].sort().join(',');

test('bunch deal: everyone gets 9, then 8, then 8, starting with the first-card player', () => {
  const deck = Array.from({ length: 150 }, (_, i) => `c${i}`);
  const hands = dealCards(deck, 6, 4, 'real');
  assert.deepEqual(hands[4].slice(0, 9), deck.slice(0, 9)); // first bunch to seat 4
  assert.deepEqual(hands[5].slice(0, 9), deck.slice(9, 18));
  assert.deepEqual(hands[0].slice(0, 9), deck.slice(18, 27));
  assert.deepEqual(hands[4].slice(9, 17), deck.slice(54, 62)); // second round of bunches starts after 6 x 9
  assert.deepEqual(hands[3].slice(17), deck.slice(142, 150)); // last bunch to the last seat
  assert.ok(hands.every((h) => h.length === 25));
  const one = dealCards(deck, 6, 2, 'random');
  assert.deepEqual(one[2].slice(0, 3), ['c0', 'c6', 'c12']);
});

test('riffles and cuts keep every card, and mixing grows with more riffles', () => {
  const rng = seededRng(3);
  const deck = Array.from({ length: 150 }, (_, i) => i);
  for (const times of [1, 3, 7]) assert.equal(bag(handShuffle(deck, times, rng)), bag(deck));
  assert.equal(bag(riffle(deck, rng)), bag(deck));
  assert.equal(bag(cutDeck(deck, rng)), bag(deck));
  // Count how many neighbours stay neighbours: one riffle keeps many, seven keep few.
  const adj = (d) => d.reduce((a, x, i) => a + (i && Math.abs(x - d[i - 1]) === 1 ? 1 : 0), 0);
  let one = 0, seven = 0;
  for (let i = 0; i < 200; i++) { one += adj(handShuffle(deck, 1, rng)); seven += adj(handShuffle(deck, 7, rng)); }
  assert.ok(one / 200 > 40, `one riffle kept ${one / 200} neighbours`);
  assert.ok(seven / 200 < 8, `seven riffles kept ${seven / 200} neighbours`);
});

test('gathering keeps every card and keeps each stack together', () => {
  const rng = seededRng(5);
  const piles = [['AS', 'KS', 'QS'], ['9D', '8D']];
  const hands = [['AH'], [], ['8C', 'KC']];
  const pack = gatherPack(piles, hands, rng);
  assert.equal(bag(pack), bag(['AS', 'KS', 'QS', '9D', '8D', 'AH', '8C', 'KC']));
  const s = pack.join(',');
  assert.ok(s.includes('AS,KS,QS') && s.includes('9D,8D') && s.includes('KC,8C'));
});

function playRoundRandomly(s, rng, deal) {
  const act = (uid, a) => { const r = applyAction(s, { uid, isHost: uid === 'u0' }, a, { rng, deal }); assert.equal(r.error, undefined, r.error); s = r.state; };
  while (s.phase === 'bidding') act(`u${s.turn}`, { type: 'pass' });
  act(`u${s.turn}`, { type: 'chooseTrump', suit: 'S' });
  while (s.phase === 'playing') {
    const legal = legalCards(s.hands[s.turn], s.trick.length ? s.leadSuit : null);
    act(`u${s.turn}`, { type: 'play', card: legal[rng.int(legal.length)] });
  }
  return s;
}

test('real-life rounds: first deal is a fresh pack, later deals reuse the gathered cards', () => {
  const rng = seededRng(17);
  const deal = { style: 'real', shuffles: 3 };
  let { s } = seatedGame(3);
  let r = applyAction(s, { uid: 'u0', isHost: true }, { type: 'start' }, { rng, deal });
  s = r.state;
  assert.equal(s.dealStyle, 'real');
  assert.equal(s.fresh, true);
  const firstPack = bag(s.hands.flat());
  s = playRoundRandomly(s, rng, deal);
  assert.equal(s.pack.length, 150);
  assert.equal(bag(s.pack), firstPack); // same physical cards
  assert.equal(s.piles[0].length + s.piles[1].length + s.hands.flat().length, 150); // tricks + unplayed cards
  assert.ok(!('pack' in publicView(s)) && !('piles' in publicView(s)));
  r = applyAction(s, { uid: 'u0', isHost: true }, { type: 'next' }, { rng, deal });
  s = r.state;
  assert.equal(s.fresh, false);
  assert.equal(bag(s.hands.flat()), firstPack);
  assert.ok(s.hands.every((h) => h.length === 25));
  assert.match(s.log[s.log.length - 1].text, /bunches of 9, 8, 8 after 3 hand shuffles/);
  // Switching back to random deals a fresh pack.
  s = playRoundRandomly(s, rng, deal);
  r = applyAction(s, { uid: 'u0', isHost: true }, { type: 'next' }, { rng, deal: { style: 'random' } });
  assert.equal(r.state.fresh, true);
  assert.equal(r.state.dealStyle, 'random');
});

test('real-life deals leave hands more lopsided than a perfect shuffle', () => {
  const rng = seededRng(99);
  const longest = (s) => Math.max(...s.hands.map((h) => Math.max(...SUITS.map((x) => h.filter((c) => suitOf(c) === x).length))));
  let real = 0, rand = 0, rounds = 0;
  for (let g = 0; g < 30; g++) {
    for (const style of ['real', 'random']) {
      let { s } = seatedGame(3);
      s = applyAction(s, { uid: 'u0', isHost: true }, { type: 'start' }, { rng, deal: { style, shuffles: 2 } }).state;
      for (let k = 0; k < 3; k++) {
        s = playRoundRandomly(s, rng, { style, shuffles: 2 });
        if (s.phase === 'gameOver') break;
        s = applyAction(s, { uid: 'u0', isHost: true }, { type: 'next' }, { rng, deal: { style, shuffles: 2 } }).state;
        if (style === 'real') { real += longest(s); rounds++; } else rand += longest(s);
      }
    }
  }
  console.log('average longest suit, real-life vs random:', (real / rounds).toFixed(2), (rand / rounds).toFixed(2));
  assert.ok(real > rand);
});
