// Plays thousands of random-but-legal games and checks the invariants hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, applyAction, seededRng, legalCards, teamOf, SUITS, MAX_BID, publicView } from '../js/engine.js';

let DEAL = { style: 'random' };
function act(s, seat, action, rng) {
  const uid = seat === 'host' ? 'u0' : `u${seat}`;
  const r = applyAction(s, { uid, isHost: uid === 'u0' }, action, { rng, deal: DEAL });
  if (r.error) throw new Error(`${uid} ${JSON.stringify(action)}: ${r.error}`);
  return r.state;
}

function playGame(teamSize, seed) {
  const rng = seededRng(seed);
  const n = teamSize * 2;
  let s = createGame({ teamSize, targetScore: 100 });
  for (let i = 0; i < n; i++) s = act(s, i, { type: 'sit', seat: i, name: `P${i}` }, rng);
  s = act(s, 'host', { type: 'start' }, rng);
  const stats = { rounds: 0, challenges: 0, raceRounds: 0, spectatorRounds: 0, sweeps: 0 };

  while (s.phase !== 'gameOver') {
    if (s.phase === 'roundOver') s = act(s, 'host', { type: 'next' }, rng);
    stats.rounds++;
    assert.equal(s.phase, 'bidding');
    assert.ok(s.hands.every((h) => h.length === 25));
    assert.equal(s.turn, (s.firstSeat + 1) % n);

    // Random bidding: mostly passes, sometimes raise.
    let steps = 0;
    while (s.phase === 'bidding') {
      const min = s.highBid ? s.highBid.n + 1 : 14;
      if (min <= MAX_BID && rng.int(5) === 0) s = act(s, s.turn, { type: 'bid', n: min + rng.int(Math.min(3, MAX_BID - min + 1)), suit: SUITS[rng.int(4)] }, rng);
      else s = act(s, s.turn, { type: 'pass' }, rng);
      assert.ok(++steps < 200);
    }
    if (s.phase === 'chooseTrump') {
      assert.equal(s.turn, s.firstSeat);
      stats.raceRounds++;
      s = act(s, s.turn, { type: 'chooseTrump', suit: SUITS[rng.int(4)] }, rng);
      assert.deepEqual(s.targets, [13, 13]);
    } else {
      assert.equal(s.targets[0] + s.targets[1], 26);
    }
    assert.equal(s.phase, 'playing');

    let plays = 0;
    let sawSpectators = false;
    while (s.phase === 'playing') {
      // Occasionally challenge in the window.
      if (s.challengeOpen && rng.int(3) === 0) {
        const opp = [...Array(n).keys()].filter((i) => teamOf(i) !== s.declarerTeam);
        s = act(s, opp[rng.int(opp.length)], { type: 'challenge' }, rng);
        stats.challenges++;
      }
      const seat = s.turn;
      assert.ok(!s.spectators.includes(seat), 'spectator got the turn');
      const legal = legalCards(s.hands[seat], s.trick.length ? s.leadSuit : null);
      s = act(s, seat, { type: 'play', card: legal[rng.int(legal.length)] }, rng);
      plays++;
      if (s.spectators.length) sawSpectators = true;
      // Active players always hold the same number of cards.
      const active = [...Array(n).keys()].filter((i) => !s.spectators.includes(i));
      const inTrick = new Set(s.trick.map((p) => p.seat));
      const counts = active.map((i) => s.hands[i].length + (inTrick.has(i) ? 1 : 0));
      assert.equal(new Set(counts).size, 1, `uneven hands ${counts}`);
      assert.ok(plays <= 25 * n);
    }
    if (sawSpectators) stats.spectatorRounds++;
    const r = s.result;
    assert.ok(r, 'round result missing');
    assert.ok(s.tricksWon[r.winTeam] >= s.targets[r.winTeam], 'winner did not make its target');
    assert.ok(s.tricksWon[r.loseTeam] < s.targets[r.loseTeam], 'loser made its target');
    assert.ok(s.trickNo <= 25);
    assert.equal(s.tricksWon[0] + s.tricksWon[1], s.trickNo);
    assert.equal(r.points, s.targets[r.loseTeam] * (s.challenge ? 4 : 1));
    if (s.trickNo === 25 && plays < 25 * (n - s.spectators.length)) stats.sweeps++;
    assert.ok(!JSON.stringify(publicView(s)).includes('"hands"'));
    assert.ok(stats.rounds < 500);
  }
  assert.ok(Math.max(...s.scores) >= 100);
  return stats;
}

test('random 6- and 8-player games always obey the rules', () => {
  const total = { rounds: 0, challenges: 0, raceRounds: 0, spectatorRounds: 0, sweeps: 0 };
  for (let seed = 1; seed <= 300; seed++) {
    DEAL = seed % 3 === 0 ? { style: 'real', shuffles: 1 + (seed % 7) } : { style: 'random' };
    const st = playGame(seed % 2 ? 3 : 4, seed);
    for (const k in total) total[k] += st[k];
  }
  console.log('simulated', total);
  assert.ok(total.challenges > 0 && total.raceRounds > 0);
});
