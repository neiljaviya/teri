// Online mode: Firebase Realtime Database + Firebase Authentication.
// The SDK is vendored in /vendor so the site has no other runtime dependencies.

let sdk;
const loadSdk = () => (sdk ||= import('../../vendor/firebase.js?v=6'));

// The same small interface as local.js, on top of one Firebase app.
function wrap(fb, db, getUid) {
  let offset = 0;
  const ref = (path) => (path ? fb.ref(db, path) : fb.ref(db));
  const warn = (path, onError) => (err) => (onError ? onError(err) : console.warn(path, err));
  fb.onValue(ref('.info/serverTimeOffset'), (snap) => { offset = Number(snap.val()) || 0; });
  return {
    mode: 'online',
    get uid() { return getUid(); },
    now: () => Date.now() + offset,
    get: async (path) => (await fb.get(ref(path))).val(),
    set: (path, value) => fb.set(ref(path), value),
    update: (path, obj) => fb.update(ref(path), obj),
    push: async (path, value) => {
      const r = fb.push(ref(path), value);
      await r;
      return r.key;
    },
    remove: (path) => fb.remove(ref(path)),
    subscribe: (path, cb, onError) => fb.onValue(ref(path), (snap) => cb(snap.val()), warn(path, onError)),
    // The newest `n` children by key (push keys sort by time).
    subscribeLast: (path, n, cb, onError) =>
      fb.onValue(fb.query(ref(path), fb.orderByKey(), fb.limitToLast(n)), (snap) => cb(snap.val()), warn(path, onError)),
    // Children whose value is at most `endAtValue`, smallest first.
    queryOnce: async (path, { endAtValue, limit = 25 }) =>
      (await fb.get(fb.query(ref(path), fb.orderByValue(), fb.endAt(endAtValue), fb.limitToFirst(limit)))).val(),
    onChildAdded: (path, cb, onError) =>
      fb.onChildAdded(ref(path), (snap) => cb(snap.key, snap.val()), warn(path, onError)),
    onConnection: (cb) => fb.onValue(ref('.info/connected'), (snap) => cb(snap.val() === true)),
    onDisconnectSet: (path, value) => (value === null ? fb.onDisconnect(ref(path)).remove() : fb.onDisconnect(ref(path)).set(value)),
    onDisconnectCancel: (path) => fb.onDisconnect(ref(path)).cancel(),
  };
}

// Players: an anonymous identity per browser, so nobody needs an account.
export async function createFirebaseNet(config) {
  const fb = await loadSdk();
  const app = fb.initializeApp(config);
  const auth = fb.getAuth(app);
  if (auth.authStateReady) await auth.authStateReady();
  const user = auth.currentUser || (await fb.signInAnonymously(auth)).user;
  return wrap(fb, fb.getDatabase(app), () => user.uid);
}

// The admin panel signs in with email and password on a separate Firebase app,
// so signing in as admin never changes your player identity in a game.
export async function createAdminNet(config) {
  const fb = await loadSdk();
  const app = fb.initializeApp(config, 'teri-admin');
  const auth = fb.getAuth(app);
  if (auth.authStateReady) await auth.authStateReady();
  const net = wrap(fb, fb.getDatabase(app), () => (auth.currentUser ? auth.currentUser.uid : null));
  const toUser = (u) => (u ? { uid: u.uid, email: (u.email || '').toLowerCase() } : null);
  net.user = () => toUser(auth.currentUser);
  net.onUser = (cb) => fb.onAuthStateChanged(auth, (u) => cb(toUser(u)));
  net.signIn = (email, password) => fb.signInWithEmailAndPassword(auth, email, password);
  net.signOut = () => fb.signOut(auth);
  net.resetPassword = (email) => fb.sendPasswordResetEmail(auth, email);
  return net;
}
