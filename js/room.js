// Rooms: joining, syncing and (on the host's device) refereeing the game.
//
// Database layout (see database.rules.json):
//   lobbies/{code}            public list of open rooms
//   rooms/{code}/meta         host uid, created time, settings
//   rooms/{code}/players/{u}  name + online flag of everyone in the room
//   rooms/{code}/public       game state everyone may see (JSON string)
//   rooms/{code}/history      round results (JSON string)
//   rooms/{code}/hands/{u}    a player's own cards - only that player can read it
//   rooms/{code}/secret       full state incl. all hands - only the host can read it
//   rooms/{code}/actions/{id} moves sent by players, applied in order by the host
//   rooms/{code}/notices/{u}  "that move isn't allowed" messages for one player
//   rooms/{code}/chat/{id}    chat bubbles, stickers and typed messages
//   roomIndex/{code}          when someone was last connected (rooms expire)
//   settings, chatPresets, stickers   set from the admin panel

import { createGame, applyAction, publicView, sortHand, isBot } from './engine.js?v=8';
import { nextBotMove, botWaiting, botDelay } from './bots.js?v=9';

export const DEFAULT_SETTINGS = { dealStyle: 'random', shuffles: 3, allowCustomText: true, roomTtlMin: 30, scoring: 'classic' };
export const withDefaults = (s) => ({ ...DEFAULT_SETTINGS, ...(s || {}) });
const HEARTBEAT_MS = 2 * 60 * 1000;
const MIN_TTL_MIN = 15; // the database rules refuse to delete rooms younger than this

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function makeCode(length = 5) {
  const buf = new Uint32Array(length);
  crypto.getRandomValues(buf);
  return [...buf].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
}

export const normalizeCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);

export async function createRoom(net, { name, teamSize = 3, targetScore = 100, isPublic = false }) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = makeCode();
    if (await net.get(`rooms/${code}/meta`)) continue;
    await net.set(`rooms/${code}/meta`, {
      hostUid: net.uid, hostName: name, createdAt: net.now(), teamSize, targetScore, isPublic: !!isPublic,
    });
    return code;
  }
  throw new Error('Could not create a room. Please try again.');
}

// Rooms nobody has been connected to for a while are deleted by whichever
// device opens Teri next (there's no server of our own to do it).
export async function sweepRooms(net, ttlMin = DEFAULT_SETTINGS.roomTtlMin) {
  const cutoff = net.now() - Math.max(MIN_TTL_MIN, Number(ttlMin) || DEFAULT_SETTINGS.roomTtlMin) * 60000;
  let stale = null;
  try {
    stale = await net.queryOnce('roomIndex', { endAtValue: cutoff, limit: 25 });
  } catch (err) {
    console.warn('room sweep', err);
    return 0;
  }
  let removed = 0;
  for (const code of Object.keys(stale || {})) {
    try {
      await net.update('', { [`rooms/${code}`]: null, [`roomIndex/${code}`]: null, [`lobbies/${code}`]: null });
      removed++;
    } catch (err) {
      console.warn('room sweep', code, err);
    }
  }
  return removed;
}

export function watchLobbies(net, cb) {
  return net.subscribe('lobbies', (val) => {
    const now = net.now();
    const list = Object.entries(val || {})
      .map(([code, l]) => ({ code, ...l }))
      .filter((l) => l.seated < l.total && now - (l.updatedAt || 0) < 3 * 3600 * 1000)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    cb(list);
  });
}

export class Room {
  constructor(net, code, onChange) {
    this.net = net;
    this.code = code;
    this.onChange = onChange || (() => {});
    this.meta = null;
    this.players = {};
    this.state = null;
    this.hand = [];
    this.handDealt = [];
    this.history = [];
    this.chat = [];
    this.settings = withDefaults(null);
    this.connected = true;
    this.host = null;
    this.unsubs = [];
    this.closed = false;
  }

  get uid() { return this.net.uid; }
  get base() { return `rooms/${this.code}`; }
  get mySeat() { return this.state ? this.state.seats.indexOf(this.uid) : -1; }
  get isHost() { return !!this.meta && this.meta.hostUid === this.uid; }
  get hostOffline() {
    const h = this.meta && this.players[this.meta.hostUid];
    return !!h && h.online === false;
  }
  isOnline(uid) { return !!(this.players[uid] && this.players[uid].online); }

  emit(kind = 'state') { if (!this.closed) this.onChange(kind); }

  async join(name) {
    const meta = await this.net.get(`${this.base}/meta`);
    if (!meta) throw new Error(`There is no room with code ${this.code}.`);
    this.name = name;
    this.joinedAt = this.net.now();
    const me = `${this.base}/players/${this.uid}`;
    await this.net.set(me, { name, joinedAt: this.joinedAt, online: true });

    const sub = (path, fn) => this.unsubs.push(this.net.subscribe(path, fn));
    this.unsubs.push(this.net.onConnection((ok) => {
      this.connected = ok;
      if (ok) {
        this.net.onDisconnectSet(`${me}/online`, false);
        this.net.set(`${me}/online`, true);
        this.heartbeat();
      }
      this.emit();
    }));
    // Tell the room index we're still here, so the room isn't cleaned up.
    this.heartbeat();
    this.beat = setInterval(() => this.heartbeat(), HEARTBEAT_MS);
    sub(`${this.base}/meta`, (m) => {
      const hadMeta = !!this.meta;
      this.meta = m;
      if (!m && hadMeta) return this.emit('closed');
      this.syncHost();
      this.emit();
    });
    sub('settings', (s) => { this.settings = withDefaults(s); this.emit(); });
    this.unsubs.push(this.net.subscribeLast(`${this.base}/chat`, 40, (val) => {
      this.chat = Object.entries(val || {}).map(([id, m]) => ({ id, ...m })).sort((a, b) => (a.id < b.id ? -1 : 1));
      this.emit('chat');
    }));
    sub(`${this.base}/players`, (p) => { this.players = p || {}; this.emit(); });
    sub(`${this.base}/public`, (p) => {
      if (!p || !p.state) this.state = null;
      else if (!this.state || p.v !== this.state.v) this.state = JSON.parse(p.state);
      this.emit();
    });
    sub(`${this.base}/history`, (h) => { this.history = h ? JSON.parse(h) : []; this.emit(); });
    sub(`${this.base}/hands/${this.uid}`, (h) => {
      this.handDealt = h && h.cards ? h.cards.split(',') : []; // in the order they were dealt
      this.hand = sortHand(this.handDealt);
      this.emit();
    });
    sub(`${this.base}/notices/${this.uid}`, (n) => {
      if (n && n.t > this.joinedAt && n.t !== this.lastNotice) {
        this.lastNotice = n.t;
        this.notice = n.text;
        this.emit('notice');
      }
    });
  }

  syncHost() {
    if (this.closed) return;
    if (this.isHost && !this.host) {
      this.host = new HostController(this);
      this.host.start().catch((err) => { console.error(err); this.notice = 'Could not start hosting: ' + err.message; this.emit('notice'); });
    } else if (!this.isHost && this.host) {
      this.host.stop();
      this.host = null;
    }
  }

  send(action) {
    return this.net.push(`${this.base}/actions`, { uid: this.uid, a: JSON.stringify(action), t: this.net.now() });
  }

  heartbeat() {
    if (this.closed) return;
    this.net.set(`roomIndex/${this.code}`, this.net.now()).catch(() => {});
  }

  // kind: 'p' quick message, 's' sticker, 'x' typed text
  sendChat({ kind, text, sticker }) {
    const msg = { u: this.uid, n: String(this.name || 'Player').slice(0, 20), k: kind, t: this.net.now() };
    if (text) msg.x = String(text).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (sticker) msg.s = String(sticker).slice(0, 40);
    return this.net.push(`${this.base}/chat`, msg);
  }

  takeOverHost() {
    return this.net.set(`${this.base}/meta/hostUid`, this.uid);
  }

  async leave() {
    const inLobby = !this.state || this.state.phase === 'lobby';
    try {
      if (inLobby && this.mySeat >= 0) await this.send({ type: 'stand' });
      if (this.isHost) {
        const others = Object.entries(this.players).filter(([u, p]) => u !== this.uid && p.online);
        others.sort(([a], [b]) => (this.state && this.state.seats.includes(b) ? 1 : 0) - (this.state && this.state.seats.includes(a) ? 1 : 0));
        if (others.length) await this.net.update(`${this.base}/meta`, { hostUid: others[0][0], hostName: others[0][1].name });
        else await this.net.remove(`lobbies/${this.code}`);
      }
      const me = `${this.base}/players/${this.uid}`;
      await this.net.onDisconnectCancel(`${me}/online`);
      if (inLobby) await this.net.remove(me);
      else await this.net.set(`${me}/online`, false);
    } finally {
      this.close();
    }
  }

  close() {
    this.closed = true;
    clearInterval(this.beat);
    if (this.host) this.host.stop();
    this.host = null;
    this.unsubs.forEach((u) => u && u());
    this.unsubs = [];
  }
}

// Runs only on the host's device. Applies every queued action to the full
// game state with the engine, then publishes the result: the public view for
// everyone, and each player's hand to that player alone.
class HostController {
  constructor(room) {
    this.room = room;
    this.net = room.net;
    this.base = room.base;
    this.queue = Promise.resolve();
    this.seen = new Set();
    this.stopped = false;
    this.unsubs = [];
    this.botMemo = new Map(); // which bots decided to challenge this round
    this.botTimer = null;
  }

  async start() {
    const secret = await this.net.get(`${this.base}/secret`);
    if (secret && secret.state) {
      this.state = JSON.parse(secret.state);
    } else {
      const m = this.room.meta || {};
      this.state = createGame({ teamSize: m.teamSize === 4 ? 4 : 3, targetScore: m.targetScore || 100 });
      await this.net.update('', this.diff(null, this.state));
    }
    if (this.stopped) return;
    this.unsubs.push(this.net.onChildAdded(`${this.base}/actions`, (key, val) => this.enqueue(key, val)));
    this.unsubs.push(this.net.onConnection((ok) => ok && this.publishListing(true)));
    this.scheduleBots();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.botTimer);
    this.unsubs.forEach((u) => u && u());
  }

  ctx() {
    const set = this.room.settings;
    return {
      isOnline: (u) => this.room.isOnline(u),
      deal: { style: set.dealStyle, shuffles: set.shuffles },
      scoring: set.scoring,
    };
  }

  // Bots play from the host's device, after a short pause so people can follow.
  scheduleBots() {
    clearTimeout(this.botTimer);
    if (this.stopped || !this.state) return;
    const waiting = botWaiting(this.state, this.botMemo);
    if (!waiting) return;
    const v = this.state.v;
    this.botTimer = setTimeout(() => {
      this.queue = this.queue.then(() => this.runBot(v)).catch((err) => console.error('bot', err));
    }, botDelay(this.state, waiting));
  }

  async runBot(v) {
    if (this.stopped || !this.state || this.state.v !== v) return;
    const s = this.state;
    for (const key of this.botMemo.keys()) if (!key.startsWith(`${s.round}:`)) this.botMemo.delete(key);
    const move = nextBotMove(s, this.botMemo);
    if (!move) return this.scheduleBots();
    const result = applyAction(s, { uid: move.uid, isHost: false }, move.action, this.ctx());
    if (result.error) {
      console.warn('bot move refused', move.action, result.error);
      return;
    }
    const updates = this.diff(s, result.state);
    this.state = result.state;
    await this.net.update('', updates);
    this.publishListing(false);
    this.scheduleBots();
  }

  enqueue(key, val) {
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.queue = this.queue.then(() => this.process(key, val)).catch((err) => console.error('host', err));
  }

  async process(key, val) {
    if (this.stopped || !val) return;
    let action = null;
    try { action = JSON.parse(val.a); } catch { /* ignore */ }
    const actor = { uid: val.uid, isHost: val.uid === this.net.uid };
    const result = action
      ? applyAction(this.state, actor, action, this.ctx())
      : { state: this.state, error: 'That move could not be read.' };
    const updates = { [`${this.base}/actions/${key}`]: null };
    if (result.error) {
      updates[`${this.base}/notices/${val.uid}`] = { text: result.error, t: this.net.now() };
    } else {
      Object.assign(updates, this.diff(this.state, result.state));
      this.state = result.state;
    }
    await this.net.update('', updates);
    if (!result.error) {
      this.publishListing(false);
      this.scheduleBots();
    }
  }

  diff(prev, next) {
    const b = this.base;
    const u = {
      [`${b}/public`]: { v: next.v, state: JSON.stringify(publicView(next)) },
      [`${b}/secret`]: { v: next.v, state: JSON.stringify(next) },
    };
    const history = JSON.stringify(next.history);
    if (!prev || JSON.stringify(prev.history) !== history) u[`${b}/history`] = history;
    const hands = (s) => {
      const m = {};
      if (s) s.seats.forEach((uid, i) => { if (uid && !isBot(uid) && s.hands[i] && s.hands[i].length) m[uid] = s.hands[i].join(','); });
      return m;
    };
    const before = hands(prev);
    const after = hands(next);
    for (const uid of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[uid] !== after[uid] || !prev) u[`${b}/hands/${uid}`] = after[uid] ? { v: next.v, cards: after[uid] } : null;
    }
    return u;
  }

  // Public rooms appear in everyone's "Open games" list while seats are free.
  publishListing(force) {
    const meta = this.room.meta;
    if (!meta || !meta.isPublic || this.stopped) return;
    const s = this.state;
    const path = `lobbies/${this.room.code}`;
    const listing = s.phase === 'lobby'
      ? { hostUid: this.net.uid, hostName: this.room.name || 'Host', seated: s.seats.filter(Boolean).length, total: s.seats.length, targetScore: s.settings.targetScore }
      : null;
    const key = JSON.stringify(listing);
    if (!force && key === this.lastListing) return;
    this.lastListing = key;
    if (!listing) return this.net.remove(path).catch(() => {});
    this.net.onDisconnectSet(path, null).catch(() => {});
    return this.net.set(path, { ...listing, updatedAt: this.net.now() }).catch((e) => console.warn('listing', e));
  }
}
