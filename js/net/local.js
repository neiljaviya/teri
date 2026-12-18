// "Local test mode": a tiny stand-in for the Firebase Realtime Database that
// lives in this browser's localStorage. Every browser tab is a separate player,
// so you can try a full game on one computer before setting up Firebase.

const PREFIX = 'teri-db:';
const COLLECTIONS = ['players', 'hands', 'actions', 'notices', 'chat'];
const TOP_COLLECTIONS = ['lobbies', 'chatPresets', 'stickers', 'stickerData', 'roomIndex'];

// Data is stored in "documents" so separate tabs rarely write the same key.
function docDepth(segs) {
  if (TOP_COLLECTIONS.includes(segs[0])) return 2;
  if (segs[0] === 'rooms') return COLLECTIONS.includes(segs[2]) ? 4 : 3;
  return 1;
}
const split = (p) => String(p || '').split('/').filter(Boolean);
const join = (...parts) => parts.filter(Boolean).join('/');

function loadDoc(key) {
  const raw = localStorage.getItem(PREFIX + key);
  return raw == null ? null : JSON.parse(raw);
}

function getIn(obj, segs) {
  let cur = obj;
  for (const s of segs) {
    if (cur == null || typeof cur !== 'object') return null;
    cur = cur[s];
  }
  return cur === undefined ? null : cur;
}

function setIn(obj, segs, value) {
  if (!segs.length) return value;
  const base = obj && typeof obj === 'object' ? { ...obj } : {};
  const child = setIn(base[segs[0]], segs.slice(1), value);
  if (child == null || (typeof child === 'object' && !Object.keys(child).length)) delete base[segs[0]];
  else base[segs[0]] = child;
  return Object.keys(base).length ? base : null;
}

let pushCounter = 0;
function pushId() {
  pushCounter = (pushCounter + 1) % 1296;
  return Date.now().toString(36).padStart(9, '0') + pushCounter.toString(36).padStart(2, '0') + Math.random().toString(36).slice(2, 6);
}

export function createLocalNet() {
  let uid = sessionStorage.getItem('teri-local-uid');
  if (!uid) {
    uid = 'local-' + Math.random().toString(36).slice(2, 10);
    sessionStorage.setItem('teri-local-uid', uid);
  }

  const subs = new Set();
  const disconnectWrites = new Map();

  function read(path) {
    const segs = split(path);
    const d = docDepth(segs);
    if (segs.length >= d) return getIn(loadDoc(segs.slice(0, d).join('/')), segs.slice(d));
    // Above document level: assemble from every document underneath.
    const prefix = PREFIX + (segs.length ? segs.join('/') + '/' : '');
    let out = null;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k.startsWith(prefix)) continue;
      out = setIn(out, k.slice(prefix.length).split('/'), JSON.parse(localStorage.getItem(k)));
    }
    return out;
  }

  function write(path, value, changed) {
    const segs = split(path);
    const d = docDepth(segs);
    if (segs.length >= d) {
      const key = segs.slice(0, d).join('/');
      const doc = setIn(loadDoc(key), segs.slice(d), value == null ? null : JSON.parse(JSON.stringify(value)));
      if (doc == null) localStorage.removeItem(PREFIX + key);
      else localStorage.setItem(PREFIX + key, JSON.stringify(doc));
      changed.add(key);
      return;
    }
    const prefix = PREFIX + segs.join('/') + '/';
    const doomed = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(prefix)) doomed.push(k);
    }
    doomed.forEach((k) => { localStorage.removeItem(k); changed.add(k.slice(PREFIX.length)); });
    if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) write(join(path, k), v, changed);
  }

  function notify(changedKeys) {
    for (const sub of subs) {
      const hit = [...changedKeys].some((k) => k === sub.path || k.startsWith(sub.path + '/') || sub.path.startsWith(k + '/') || !sub.path);
      if (hit) setTimeout(() => sub.check(), 0);
    }
  }

  function commit(fn) {
    const changed = new Set();
    fn(changed);
    notify(changed);
    return Promise.resolve();
  }

  window.addEventListener('storage', (e) => {
    if (e.key === null) return notify(new Set(['']));
    if (e.key.startsWith(PREFIX)) notify(new Set([e.key.slice(PREFIX.length)]));
  });
  window.addEventListener('pagehide', () => {
    commit((changed) => disconnectWrites.forEach((v, p) => write(p, v, changed)));
  });

  return {
    mode: 'local',
    uid,
    now: () => Date.now(),
    get: async (path) => read(path),
    set: (path, value) => commit((c) => write(path, value, c)),
    update: (path, obj) => commit((c) => Object.entries(obj).forEach(([k, v]) => write(join(path, k), v, c))),
    push: async (path, value) => {
      const key = pushId();
      await commit((c) => write(join(path, key), value, c));
      return key;
    },
    remove: (path) => commit((c) => write(path, null, c)),
    subscribe(path, cb) {
      let last;
      const sub = {
        path: split(path).join('/'),
        check() {
          if (!subs.has(sub)) return;
          const val = read(path);
          const json = JSON.stringify(val);
          if (json !== last) { last = json; cb(val); }
        },
      };
      subs.add(sub);
      setTimeout(() => sub.check(), 0);
      return () => subs.delete(sub);
    },
    subscribeLast(path, n, cb) {
      return this.subscribe(path, (val) => {
        if (!val) return cb(null);
        const keys = Object.keys(val).sort().slice(-n);
        cb(Object.fromEntries(keys.map((k) => [k, val[k]])));
      });
    },
    queryOnce: async (path, { endAtValue, limit = 25 }) => {
      const val = read(path) || {};
      const hits = Object.entries(val).filter(([, v]) => typeof v === 'number' && v <= endAtValue).sort((a, b) => a[1] - b[1]).slice(0, limit);
      return hits.length ? Object.fromEntries(hits) : null;
    },
    onChildAdded(path, cb) {
      const seen = new Set();
      const sub = {
        path: split(path).join('/'),
        check() {
          if (!subs.has(sub)) return;
          const val = read(path) || {};
          for (const key of Object.keys(val).sort()) {
            if (seen.has(key)) continue;
            seen.add(key);
            cb(key, val[key]);
          }
        },
      };
      subs.add(sub);
      setTimeout(() => sub.check(), 0);
      return () => subs.delete(sub);
    },
    onConnection(cb) {
      setTimeout(() => cb(true), 0);
      return () => {};
    },
    onDisconnectSet(path, value) {
      disconnectWrites.set(path, value);
      return Promise.resolve();
    },
    onDisconnectCancel(path) {
      disconnectWrites.delete(path);
      return Promise.resolve();
    },
  };
}

// In test mode the admin panel needs no sign-in: it edits this browser's data.
export function createLocalAdminNet(net) {
  const user = { uid: net.uid, email: 'test mode' };
  return Object.assign(Object.create(net), {
    user: () => user,
    onUser: (cb) => { setTimeout(() => cb(user), 0); return () => {}; },
    signIn: async () => {},
    signOut: async () => {},
    resetPassword: async () => {},
  });
}
