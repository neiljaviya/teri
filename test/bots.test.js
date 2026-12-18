// Scoring modes, who gets the first card, and the computer players.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, applyAction, seededRng, nextFirstSeat, leadingTeam, isBot, publicView, teamOf } from '../js/engine.js?v=8';
import { observe, decideBot, nextBotMove, fastRng } from '../js/bots.js?v=8';

const host = { uid: 'host', isHost: true };

function botTable(levels, { seed = 1, scoring = 'classic', targetScore = 100 } = {}) {
  const rng = seededRng(seed);
  let s = createGame({ teamSize: levels.length / 2, targetScore });
  levels.forEach((level, seat) => { s = applyAction(s, host, { type: 'addBot', seat, level }, { rng }).state; });
  return { s, rng };
}

// Forces a round result: winTeam wins with the given targets and multiplier.
function finishRound(s, winTeam, loseTarget, mult = 1) {
  const t = structuredClone(s);
  t.phase = 'playing';
  t.targets = [0, 0];
  t.targets[1 - winTeam] = loseTarget;
  t.targets[winTeam] = 26 - loseTarget;
  t.challenge = mult > 1 ? { seat: 1 - winTeam } : null;
  t.tricksWon = [0, 0];
  t.tricksWon[winTeam] = t.targets[winTeam] - 1;
  // One last trick that winTeam takes: everyone plays an 8 of a different player's... simplest: hand the
  // winner a lone ace of the led suit as the last card.
  const n = t.seats.length;
  t.hands = Array.from({ length: n }, () => ['8S']);
  const winner = winTeam; // seat 0 is Team A, seat 1 is Team B
  t.hands[winner] = ['AS'];
  t.trick = [];
  t.leadSuit = null;
  t.trump = 'H';
  t.spectators = [];
  t.turn = winner;
  t.trumpSeat = winner;
  t.declarerTeam = teamOf(winner);
  let r = { state: t };
  for (let k = 0; k < n; k++) {
    const seat = (winner + k) % n;
    r = applyAction(r.state, { uid: t.seats[seat] }, { type: 'play', card: t.hands[seat][0] }, { rng: seededRng(9) });
    assert.equal(r.error, undefined);
  }
  return r.state;
}

test('total scoring: points cancel the other team first', () => {
  let { s, rng } = botTable(['medium', 'medium', 'medium', 'medium', 'medium', 'medium']);
  s = applyAction(s, host, { type: 'start' }, { rng, scoring: 'total' }).state;
  assert.equal(s.scoring, 'total');
  s.scores = [50, 0];
  s = finishRound(s, 0, 10, 4); // Team B loses a challenged round worth 40
  assert.deepEqual(s.scores, [10, 0]);
  assert.deepEqual(s.result.prevScores, [50, 0]);
  s.phase = 'roundOver';
  s = finishRound(s, 0, 15, 4); // Team B loses 60: cancels A's 10, then holds 50
  assert.deepEqual(s.scores, [0, 50]);
  s = finishRound(s, 1, 25, 1); // Team A loses 25: B drops to 25
  assert.deepEqual(s.scores, [0, 25]);
  s = finishRound(s, 1, 25, 1); // exactly back to 0
  assert.deepEqual(s.scores, [0, 0]);
  assert.match(s.log.at(-1).text, /back to 0/);
});

test('total scoring: the team holding 100 loses', () => {
  let { s, rng } = botTable(['easy', 'easy', 'easy', 'easy', 'easy', 'easy']);
  s = applyAction(s, host, { type: 'start' }, { rng, scoring: 'total' }).state;
  s.scores = [0, 80];
  s = finishRound(s, 0, 20, 1);
  assert.deepEqual(s.scores, [0, 100]);
  assert.equal(s.phase, 'gameOver');
  assert.equal(s.result.gameLoser, 1);
});

test('classic scoring is unchanged', () => {
  let { s, rng } = botTable(['easy', 'easy', 'easy', 'easy', 'easy', 'easy']);
  s = applyAction(s, host, { type: 'start' }, { rng }).state;
  assert.equal(s.scoring, 'classic');
  s.scores = [50, 0];
  s = finishRound(s, 0, 10, 4);
  assert.deepEqual(s.scores, [50, 40]);
});

test('first card goes to the leading team\'s next player', () => {
  // Seats: 0 A1, 1 B1, 2 A2, 3 B2, 4 A3, 5 B3
  assert.equal(leadingTeam([10, 0]), 1);
  assert.equal(leadingTeam([0, 10]), 0);
  assert.equal(leadingTeam([5, 5]), -1);
  assert.equal(nextFirstSeat(0, 6, [0, 10]), 2); // A leads again: A1 -> A2
  assert.equal(nextFirstSeat(0, 6, [10, 0]), 1); // B leads: A1 -> B1
  assert.equal(nextFirstSeat(1, 6, [10, 0]), 3); // B1 -> B2
  assert.equal(nextFirstSeat(3, 6, [0, 10]), 4); // B2 -> A3
  assert.equal(nextFirstSeat(4, 6, [0, 10]), 0); // A3 wraps to A1
  assert.equal(nextFirstSeat(4, 6, [0, 0]), 5); // level: one seat on
  assert.equal(nextFirstSeat(7, 8, [3, 3]), 0);
  assert.equal(nextFirstSeat(6, 8, [20, 0]), 7);
});

test('the engine uses the rule between rounds, in both scoring modes', () => {
  for (const scoring of ['classic', 'total']) {
    let { s, rng } = botTable(['easy', 'easy', 'easy', 'easy', 'easy', 'easy'], { seed: 4 });
    s = applyAction(s, host, { type: 'start' }, { rng, scoring }).state;
    const first = s.firstSeat;
    s = finishRound(s, 1, 12); // Team A takes 12, so Team B is ahead
    assert.equal(s.phase, 'roundOver');
    s = applyAction(s, host, { type: 'next' }, { rng }).state;
    assert.equal(s.firstSeat, nextFirstSeat(first, 6, [12, 0]));
    assert.equal(teamOf(s.firstSeat), 1);
    assert.equal(s.turn, (s.firstSeat + 1) % 6);
    assert.match(s.log.at(-1).text, /Team B is ahead/);
  }
});

test('bots: add, change level, remove, and replace', () => {
  const rng = seededRng(2);
  let s = createGame({ teamSize: 3 });
  s = applyAction(s, { uid: 'u1' }, { type: 'sit', seat: 0, name: 'Nick' }).state;
  let r = applyAction(s, { uid: 'u1' }, { type: 'addBot', seat: 1, level: 'hard' }, { rng });
  assert.equal(r.error, 'Only the host can do that.');
  for (let i = 1; i < 6; i++) s = applyAction(s, host, { type: 'addBot', seat: i, level: 'hard' }, { rng }).state;
  assert.ok(s.seats.slice(1).every(isBot));
  assert.deepEqual(s.names.slice(1), ['Bot 1', 'Bot 2', 'Bot 3', 'Bot 4', 'Bot 5']);
  assert.equal(applyAction(s, host, { type: 'addBot', seat: 2, level: 'easy' }, { rng }).error, 'That seat is taken.');
  s = applyAction(s, host, { type: 'setBot', seat: 3, level: 'extreme' }).state;
  assert.equal(s.bots[s.seats[3]], 'extreme');
  s = applyAction(s, host, { type: 'kick', seat: 2 }).state;
  assert.equal(Object.keys(s.bots).length, 4);
  s = applyAction(s, host, { type: 'addBot', seat: 2, level: 'easy' }, { rng }).state;
  assert.equal(s.names[2], 'Bot 2');
  s = applyAction(s, host, { type: 'start' }, { rng }).state;
  // Someone arriving mid-game can take over a bot.
  const bot = s.seats[4];
  s = applyAction(s, { uid: 'late' }, { type: 'claimSeat', seat: 4, name: 'Asha' }, { isOnline: () => true }).state;
  assert.equal(s.seats[4], 'late');
  assert.equal(s.bots[bot], undefined);
  // Back to the lobby keeps the bots in their seats.
  s = applyAction(s, host, { type: 'toLobby' }).state;
  assert.equal(Object.keys(s.bots).length, 4);
  assert.equal(publicView(s).tricks, undefined);
});

test('bots see only their own cards', () => {
  let { s, rng } = botTable(['hard', 'hard', 'hard', 'hard', 'hard', 'hard'], { seed: 8 });
  s = applyAction(s, host, { type: 'start' }, { rng }).state;
  const seat = 2;
  const before = JSON.stringify(observe(s, seat));
  // Swap cards around between everyone else, keeping their hand sizes.
  const t = structuredClone(s);
  const others = [0, 1, 3, 4, 5];
  const pool = others.flatMap((i) => t.hands[i]).reverse();
  for (const i of others) t.hands[i] = pool.splice(0, t.hands[i].length);
  assert.notDeepEqual(t.hands[0], s.hands[0]);
  assert.equal(JSON.stringify(observe(t, seat)), before);
  // ...so the decision depends only on what the seat can see.
  const a = decideBot(s, seat, 'extreme', fastRng(5));
  const b = decideBot(t, seat, 'extreme', fastRng(5));
  assert.deepEqual(a, b);
});

test('bot-only games run to the end without a single refused move', { timeout: 120000 }, () => {
  const tables = [
    [['easy', 'medium', 'hard', 'easy', 'medium', 'hard'], 'classic'],
    [['hard', 'medium', 'easy', 'medium', 'hard', 'easy', 'medium', 'medium'], 'total'],
  ];
  for (const [levels, scoring] of tables) {
    for (let seed = 1; seed <= 3; seed++) {
      let { s, rng } = botTable(levels, { seed, scoring, targetScore: 50 });
      s = applyAction(s, host, { type: 'start' }, { rng, scoring, deal: { style: seed === 2 ? 'real' : 'random', shuffles: 2 } }).state;
      const memo = new Map();
      const brng = fastRng(seed);
      let moves = 0;
      while (s.phase !== 'gameOver') {
        if (s.phase === 'roundOver') { s = applyAction(s, host, { type: 'next' }, { rng, deal: { style: seed === 2 ? 'real' : 'random', shuffles: 2 } }).state; continue; }
        const mv = nextBotMove(s, memo, brng);
        assert.ok(mv, `a bot should act in ${s.phase}`);
        const r = applyAction(s, { uid: mv.uid }, mv.action, { rng });
        assert.equal(r.error, undefined, JSON.stringify(mv.action));
        s = r.state;
        assert.ok(++moves < 20000);
      }
      assert.ok(Math.max(...s.scores) >= 50);
      if (scoring === 'total') assert.ok(s.scores.includes(0));
    }
  }
});
