// The admin panel (open the site with ?admin). Only the admin email can sign
// in here; the database rules enforce the same thing on every write.

import { DEFAULT_SETTINGS, withDefaults, sweepRooms } from './room.js?v=6';

export const BUILTIN_PRESETS = ['Kem cho!', 'Saras!', 'Chalo, jaldi!', 'Nice one!', 'Well played', 'Oops', 'Good luck', 'Thank you', 'One more round?'];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function ago(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} hr ago` : `${Math.round(h / 24)} days ago`;
}

function authMessage(err) {
  const code = (err && err.code) || '';
  if (/invalid-credential|wrong-password|user-not-found|invalid-email/.test(code)) return 'Wrong email or password.';
  if (/operation-not-allowed|admin-restricted/.test(code)) return 'Email sign-in is switched off. In Firebase, open Authentication › Sign-in method and enable Email/Password.';
  if (/too-many-requests/.test(code)) return 'Too many attempts. Wait a few minutes and try again.';
  if (/network/.test(code)) return 'No connection. Check your internet.';
  if (/PERMISSION_DENIED|permission/i.test(String(err && (err.code || err.message)))) return 'The database refused that. Publish the latest database.rules.json in Firebase › Realtime Database › Rules.';
  return (err && err.message) || String(err);
}

// Shrink a picture to a small sticker stored as text in the database.
// Small GIFs are kept as they are so they stay animated.
function fileToSticker(file) {
  return new Promise((resolve, reject) => {
    if (file.type === 'image/gif' && file.size <= 150 * 1024) {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new Error('Could not read that file.'));
      return fr.readAsDataURL(file);
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      for (const max of [192, 144, 112]) {
        const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        let data = c.toDataURL('image/webp', 0.86);
        if (!data.startsWith('data:image/webp')) data = c.toDataURL('image/png');
        if (data.length <= 380000) return resolve(data);
      }
      reject(new Error('That picture is too detailed to use as a sticker.'));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a picture this browser can read.')); };
    img.src = url;
  });
}

export async function mountAdmin(app, { config, adminEmail, playerNet, toast }) {
  const st = {
    net: null,
    user: null,
    settings: withDefaults(null),
    presets: [],
    stickers: [],
    rooms: [],
    roomInfo: {},
    busy: false,
    unsubs: [],
  };
  const isAdmin = () => !!st.user && (st.net.mode === 'local' || st.user.email === adminEmail.toLowerCase());

  app.innerHTML = `<main class="home admin" data-screen="admin">
    <header class="admin-head">
      <h1>Teri admin</h1>
      <a class="link" href="./">Back to the game</a>
    </header>
    <section id="adm-who"></section>
    <div id="adm-body"></div>
  </main>`;
  const $ = (sel) => app.querySelector(sel);

  if (config) {
    const { createAdminNet } = await import('./net/firebase.js?v=6');
    try {
      st.net = await createAdminNet(config);
    } catch (err) {
      $('#adm-who').innerHTML = `<div class="panel"><p>${esc(authMessage(err))}</p></div>`;
      return;
    }
  } else {
    const { createLocalAdminNet } = await import('./net/local.js?v=6');
    st.net = createLocalAdminNet(playerNet);
  }
  const net = st.net;

  // ---------------------------------------------------------------- rendering

  function renderWho() {
    const who = $('#adm-who');
    if (!st.user) {
      who.innerHTML = `<form class="panel" id="adm-signin">
        <h2>Sign in</h2>
        <p class="fine" style="margin:0 0 12px">Only ${esc(adminEmail)} can use the admin panel.</p>
        <label class="field">Email<input id="adm-email" type="email" autocomplete="username" value="${esc(adminEmail)}"></label>
        <label class="field" style="margin-top:12px">Password<input id="adm-pass" type="password" autocomplete="current-password"></label>
        <div class="actions" style="margin-top:16px">
          <button type="button" class="btn" data-act="adm-reset">Forgot password</button>
          <button type="submit" class="btn primary">Sign in</button>
        </div>
      </form>`;
      return;
    }
    const local = net.mode === 'local';
    who.innerHTML = `<div class="panel adm-whobar">
      <p>${local ? 'Test mode: these settings only affect this browser.' : `Signed in as <b>${esc(st.user.email)}</b>${isAdmin() ? '' : ', which is not the admin account.'}`}</p>
      ${local ? '' : '<button class="btn small" data-act="adm-signout">Sign out</button>'}
    </div>`;
  }

  function renderBody() {
    const body = $('#adm-body');
    if (!isAdmin()) { body.innerHTML = ''; return; }
    if (!body.firstChild) {
      body.innerHTML = `
      <section class="panel" id="adm-deal"></section>
      <section class="panel">
        <h2>Chat</h2>
        <div id="adm-chatset"></div>
        <h3>Quick messages</h3>
        <p class="fine" style="margin:0 0 10px">Players tap these to show a bubble over their seat. Up to 40 characters.</p>
        <div id="adm-presets"></div>
        <form class="join-row" id="adm-add-preset" style="margin-top:12px">
          <input id="adm-preset-text" maxlength="40" placeholder="New quick message" autocomplete="off">
          <button class="btn" type="submit">Add</button>
        </form>
      </section>
      <section class="panel">
        <h2>Stickers</h2>
        <p class="fine" style="margin:0 0 10px">Pictures players can send during a game. They're shrunk to a small size; GIFs under 150 KB keep their animation.</p>
        <div id="adm-stickers" class="adm-stickers"></div>
        <label class="btn wide" style="margin-top:12px">Add stickers<input id="adm-sticker-file" type="file" accept="image/*" multiple hidden></label>
      </section>
      <section class="panel" id="adm-rooms"></section>`;
    }
    renderDeal();
    renderChatSettings();
    renderPresets();
    renderStickers();
    renderRooms();
  }

  function renderDeal() {
    const s = st.settings;
    $('#adm-deal').innerHTML = `<h2>Dealing</h2>
      <div class="seg" role="radiogroup" aria-label="Dealing style">
        <button role="radio" aria-checked="${s.dealStyle === 'random'}" class="${s.dealStyle === 'random' ? 'on' : ''}" data-act="adm-deal" data-style="random">Shuffled<small>One card at a time</small></button>
        <button role="radio" aria-checked="${s.dealStyle === 'real'}" class="${s.dealStyle === 'real' ? 'on' : ''}" data-act="adm-deal" data-style="real">Real-life<small>Bunches of 9, 8, 8</small></button>
      </div>
      ${s.dealStyle === 'real' ? `
      <div class="adm-row">
        <span>Hand shuffles between rounds<small>Fewer shuffles leave more same-suit clumps from last round's tricks.</small></span>
        <div class="stepper"><button data-act="adm-shuffles" data-d="-1" ${s.shuffles <= 1 ? 'disabled' : ''} aria-label="Fewer shuffles">−</button><output>${s.shuffles}</output><button data-act="adm-shuffles" data-d="1" ${s.shuffles >= 7 ? 'disabled' : ''} aria-label="More shuffles">+</button></div>
      </div>
      <p class="fine">Each trick is swept up by one player per team in no particular order. At the end of a round both teams' piles and any unplayed hands are picked up in random order, given ${s.shuffles} riffle shuffle${s.shuffles === 1 ? '' : 's'} and a cut, then dealt 9, 8, 8. The first round of every game uses a freshly shuffled pack.</p>`
      : '<p class="fine">Every round uses a perfectly shuffled pack, dealt one card at a time.</p>'}
      <p class="fine">Changes apply from the next deal in every room.</p>`;
  }

  function renderChatSettings() {
    const on = st.settings.allowCustomText;
    $('#adm-chatset').innerHTML = `<div class="menu-list"><button data-act="adm-custom" role="switch" aria-checked="${on}">Let players type their own messages <span class="switch ${on ? 'on' : ''}"></span></button></div>`;
  }

  function renderPresets() {
    const list = st.presets;
    $('#adm-presets').innerHTML = list.length
      ? `<ul class="adm-chips">${list.map((p) => `<li><span>${esc(p.text)}</span><button data-act="adm-del-preset" data-id="${esc(p.id)}" aria-label="Delete ${esc(p.text)}">×</button></li>`).join('')}</ul>`
      : `<p class="empty">Players currently see the built-in set: ${BUILTIN_PRESETS.map(esc).join(', ')}.</p>
         <button class="btn small" data-act="adm-builtin">Copy the built-in set here to edit</button>`;
  }

  function renderStickers() {
    const list = st.stickers;
    $('#adm-stickers').innerHTML = list.length
      ? list.map((s) => `<figure><img src="${s.data}" alt="${esc(s.name || 'Sticker')}"><button data-act="adm-del-sticker" data-id="${esc(s.id)}" aria-label="Delete sticker">×</button></figure>`).join('')
      : '<p class="empty">No stickers yet.</p>';
  }

  function renderRooms() {
    const now = net.now();
    const ttl = st.settings.roomTtlMin;
    const rows = st.rooms.map(({ code, last }) => {
      const info = st.roomInfo[code];
      const online = info ? Object.values(info.players || {}).filter((p) => p.online).length : 0;
      const host = info && info.meta ? info.meta.hostName : '';
      return `<li><span><b>${esc(code)}</b>${host ? ` ${esc(host)}'s room` : ''}<small>${online} online, last active ${ago(now - last)}</small></span><button class="btn small ghost" data-act="adm-close" data-code="${esc(code)}">Close</button></li>`;
    }).join('');
    $('#adm-rooms').innerHTML = `<h2>Rooms</h2>
      <div class="adm-row"><span>Close a room when nobody has been connected for<small>Players who close the app without leaving count as gone.</small></span>
        <select id="adm-ttl">${[15, 30, 60, 120, 240, 720].map((m) => `<option value="${m}" ${m === ttl ? 'selected' : ''}>${m < 60 ? `${m} min` : `${m / 60} hr`}</option>`).join('')}</select></div>
      ${st.rooms.length ? `<ul class="adm-rooms">${rows}</ul>` : '<p class="empty">No open rooms.</p>'}
      <div class="actions" style="margin-top:14px">
        <button class="btn" data-act="adm-sweep">Close inactive rooms now</button>
        <button class="btn" data-act="adm-legacy">Remove rooms from before expiry</button>
      </div>`;
  }

  // ---------------------------------------------------------------- data

  function watchData() {
    st.unsubs.forEach((u) => u && u());
    st.unsubs = [];
    if (!isAdmin()) return;
    const sub = (path, fn) => st.unsubs.push(net.subscribe(path, fn, (err) => toast(authMessage(err), 'error')));
    sub('settings', (s) => { st.settings = withDefaults(s); if ($('#adm-deal')) { renderDeal(); renderChatSettings(); renderRooms(); } });
    sub('chatPresets', (v) => {
      st.presets = Object.entries(v || {}).map(([id, p]) => ({ id, ...p })).sort((a, b) => (a.order || 0) - (b.order || 0));
      if ($('#adm-presets')) renderPresets();
    });
    sub('stickers', (v) => {
      st.stickers = Object.entries(v || {}).map(([id, s]) => ({ id, ...s })).sort((a, b) => (a.order || 0) - (b.order || 0));
      if ($('#adm-stickers')) renderStickers();
    });
    sub('roomIndex', async (v) => {
      st.rooms = Object.entries(v || {}).map(([code, last]) => ({ code, last })).sort((a, b) => b.last - a.last);
      await Promise.all(st.rooms.map(async ({ code }) => {
        try {
          const [meta, players] = await Promise.all([net.get(`rooms/${code}/meta`), net.get(`rooms/${code}/players`)]);
          st.roomInfo[code] = { meta, players };
        } catch { /* ignore */ }
      }));
      if ($('#adm-rooms')) renderRooms();
    });
  }

  async function save(path, value, done = 'Saved') {
    try {
      if (value === null) await net.remove(path);
      else if (typeof value === 'object' && !Array.isArray(value)) await net.update(path, value);
      else await net.set(path, value);
      if (done) toast(done);
    } catch (err) {
      toast(authMessage(err), 'error');
    }
  }

  // ---------------------------------------------------------------- events

  app.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (e.target.id === 'adm-signin') {
      if (st.busy) return;
      st.busy = true;
      try {
        await net.signIn($('#adm-email').value.trim(), $('#adm-pass').value);
      } catch (err) {
        toast(authMessage(err), 'error');
      } finally {
        st.busy = false;
      }
    }
    if (e.target.id === 'adm-add-preset') {
      const input = $('#adm-preset-text');
      const text = input.value.replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!text) return;
      input.value = '';
      await save(`chatPresets/${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, { text, order: net.now() }, 'Added');
    }
  });

  app.addEventListener('change', async (e) => {
    if (e.target.id === 'adm-ttl') await save('settings', { roomTtlMin: Number(e.target.value) });
    if (e.target.id === 'adm-sticker-file') {
      const files = [...e.target.files];
      e.target.value = '';
      for (const [i, file] of files.entries()) {
        try {
          const data = await fileToSticker(file);
          const name = file.name.replace(/\.[^.]+$/, '').slice(0, 30);
          await save(`stickers/${Date.now().toString(36)}${i}${Math.random().toString(36).slice(2, 5)}`, { data, name, order: net.now() + i }, null);
        } catch (err) {
          toast(`${file.name}: ${authMessage(err)}`, 'error');
        }
      }
      if (files.length) toast(files.length === 1 ? 'Sticker added' : `${files.length} stickers added`);
    }
  });

  app.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act^="adm-"]');
    if (!t || t.disabled) return;
    const s = st.settings;
    switch (t.dataset.act) {
      case 'adm-reset': {
        const email = $('#adm-email').value.trim();
        try { await net.resetPassword(email); toast(`Password reset email sent to ${email}`); } catch (err) { toast(authMessage(err), 'error'); }
        break;
      }
      case 'adm-signout': await net.signOut(); break;
      case 'adm-deal': await save('settings', { dealStyle: t.dataset.style }); break;
      case 'adm-shuffles': await save('settings', { shuffles: Math.min(7, Math.max(1, s.shuffles + Number(t.dataset.d))) }); break;
      case 'adm-custom': await save('settings', { allowCustomText: !s.allowCustomText }); break;
      case 'adm-del-preset': await save(`chatPresets/${t.dataset.id}`, null, 'Deleted'); break;
      case 'adm-del-sticker': await save(`stickers/${t.dataset.id}`, null, 'Deleted'); break;
      case 'adm-builtin': {
        const base = net.now();
        const updates = {};
        BUILTIN_PRESETS.forEach((text, i) => { updates[`chatPresets/b${base.toString(36)}${i}`] = { text, order: base + i }; });
        try { await net.update('', updates); toast('Added the built-in set'); } catch (err) { toast(authMessage(err), 'error'); }
        break;
      }
      case 'adm-close': {
        const code = t.dataset.code;
        try { await net.update('', { [`rooms/${code}`]: null, [`roomIndex/${code}`]: null, [`lobbies/${code}`]: null }); toast(`Closed room ${code}`); } catch (err) { toast(authMessage(err), 'error'); }
        break;
      }
      case 'adm-sweep': {
        const n = await sweepRooms(net, s.roomTtlMin);
        toast(n ? `Closed ${n} inactive room${n === 1 ? '' : 's'}` : 'No inactive rooms to close');
        break;
      }
      case 'adm-legacy': {
        try {
          const [rooms, index] = await Promise.all([net.get('rooms'), net.get('roomIndex')]);
          const old = Object.keys(rooms || {}).filter((c) => !(index && index[c]));
          if (!old.length) { toast('No old rooms found'); break; }
          const updates = {};
          old.forEach((c) => { updates[`rooms/${c}`] = null; updates[`lobbies/${c}`] = null; });
          await net.update('', updates);
          toast(`Removed ${old.length} old room${old.length === 1 ? '' : 's'}`);
        } catch (err) {
          toast(authMessage(err), 'error');
        }
        break;
      }
    }
  });

  net.onUser((user) => {
    st.user = user;
    renderWho();
    renderBody();
    watchData();
  });
}

export { DEFAULT_SETTINGS };
