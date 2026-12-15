// Online mode: Firebase Realtime Database + anonymous sign-in.
// The SDK is vendored in /vendor so the site has no other runtime dependencies.

export async function createFirebaseNet(config) {
  const fb = await import('../../vendor/firebase.js');
  const app = fb.initializeApp(config);
  const auth = fb.getAuth(app);
  const db = fb.getDatabase(app);

  if (auth.authStateReady) await auth.authStateReady();
  const user = auth.currentUser || (await fb.signInAnonymously(auth)).user;

  let offset = 0;
  const ref = (path) => (path ? fb.ref(db, path) : fb.ref(db));
  fb.onValue(ref('.info/serverTimeOffset'), (snap) => { offset = Number(snap.val()) || 0; });

  return {
    mode: 'online',
    uid: user.uid,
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
    subscribe: (path, cb, onError) =>
      fb.onValue(ref(path), (snap) => cb(snap.val()), (err) => (onError ? onError(err) : console.warn(path, err))),
    onChildAdded: (path, cb, onError) =>
      fb.onChildAdded(ref(path), (snap) => cb(snap.key, snap.val()), (err) => (onError ? onError(err) : console.warn(path, err))),
    onConnection: (cb) => fb.onValue(ref('.info/connected'), (snap) => cb(snap.val() === true)),
    onDisconnectSet: (path, value) => (value === null ? fb.onDisconnect(ref(path)).remove() : fb.onDisconnect(ref(path)).set(value)),
    onDisconnectCancel: (path) => fb.onDisconnect(ref(path)).cancel(),
  };
}
