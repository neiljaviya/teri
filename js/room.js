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

import { createGame, applyAction, publicView } from './engine.js';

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
    this.history = [];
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
      }
      this.emit();
    }));
    sub(`${this.base}/meta`, (m) => { this.meta = m; this.syncHost(); this.emit(); });
    sub(`${this.base}/players`, (p) => { this.players = p || {}; this.emit(); });
    sub(`${this.base}/public`, (p) => {
      if (!p || !p.state) this.state = null;
      else if (!this.state || p.v !== this.state.v) this.state = JSON.parse(p.state);
      this.emit();
    });
    sub(`${this.base}/history`, (h) => { this.history = h ? JSON.parse(h) : []; this.emit(); });
    sub(`${this.base}/hands/${this.uid}`, (h) => {
      this.hand = h && h.cards ? h.cards.split(',') : [];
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
  }

  stop() {
    this.stopped = true;
    this.unsubs.forEach((u) => u && u());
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
      ? applyAction(this.state, actor, action, { isOnline: (u) => this.room.isOnline(u) })
      : { state: this.state, error: 'That move could not be read.' };
    const updates = { [`${this.base}/actions/${key}`]: null };
    if (result.error) {
      updates[`${this.base}/notices/${val.uid}`] = { text: result.error, t: this.net.now() };
    } else {
      Object.assign(updates, this.diff(this.state, result.state));
      this.state = result.state;
    }
    await this.net.update('', updates);
    if (!result.error) this.publishListing(false);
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
      if (s) s.seats.forEach((uid, i) => { if (uid && s.hands[i] && s.hands[i].length) m[uid] = s.hands[i].join(','); });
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
