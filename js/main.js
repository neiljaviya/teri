// Every import carries the release number so a device never mixes old and new files.
import { createLocalNet } from './net/local.js?v=7';
import { Room, createRoom, watchLobbies, normalizeCode, sweepRooms, withDefaults } from './room.js?v=9';
import { BUILTIN_PRESETS } from './admin.js?v=9';
import { cachedFull, loadFull } from './stickers.js?v=7';
import {
  SUITS, SUIT_SYMBOL as SYM, SUIT_NAME, suitOf, rankOf, teamOf, legalCards, cardLabel,
  MIN_BID, MAX_BID, TARGET_SUM, RACE_TARGET, TEAM_NAMES, CHALLENGE_MULTIPLIER,
  BUNCHES, BOT_LEVELS, BOT_LEVEL_NAME, isBot, leadingTeam, nextFirstSeat,
} from './engine.js?v=8';

// ------------------------------------------------------------------ helpers

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RANK_WORD = { A: 'Ace', K: 'King', Q: 'Queen', J: 'Jack', 10: 'Ten', 9: 'Nine', 8: 'Eight' };
const cardName = (c) => `${RANK_WORD[rankOf(c)]} of ${SUIT_NAME[suitOf(c)]}`;
const teamCls = (t) => (t === 0 ? 'team-a' : 'team-b');
const sym = (s) => `<span class="ss-${s}">${SYM[s]}</span>`;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const HOLD_MS = 1500;
const SAY_MS = 4200;
const CHAT_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.6c-.5.4-1.3.1-1.3-.6V16A2.5 2.5 0 0 1 4 13.5z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>';
const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const BOT_ICON = '<svg class="bot-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.6v2.9" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><circle cx="12" cy="2.8" r="1.4" fill="currentColor"/><rect x="4.6" y="6.6" width="14.8" height="12" rx="4.2" fill="none" stroke="currentColor" stroke-width="1.9"/><circle cx="9.4" cy="12.4" r="1.7" fill="currentColor"/><circle cx="14.6" cy="12.4" r="1.7" fill="currentColor"/><path d="M2.4 10.8v3.4M21.6 10.8v3.4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';
const LEVEL_BLURB = {
  easy: 'Plays loosely and rarely bids',
  medium: 'Leads short suits, pulls trumps',
  hard: 'Counts cards, reads its partner',
  extreme: 'Hard, plus thinks deals through',
};

export const THEMES = [
  { id: 'ajrakh', name: 'Ajrakh', blurb: 'Indigo block print' },
  { id: 'skeuo', name: 'Skeuomorphism', blurb: 'Glossy and tactile' },
  { id: 'glass', name: 'Liquid Glass', blurb: 'Frosted glass' },
  { id: 'spatial', name: 'Spatial', blurb: 'Floating windows' },
  { id: 'neo', name: 'Neomorphism', blurb: 'Soft and pressed' },
  { id: 'clay', name: 'Claymorphism', blurb: 'Puffy and playful' },
];
const themeIds = THEMES.map((t) => t.id);
const storedTheme = localStorage.getItem('teri-theme');

const ui = {
  net: null,
  room: null,
  botLevel: BOT_LEVELS.includes(localStorage.getItem('teri-bot-level')) ? localStorage.getItem('teri-bot-level') : 'medium',
  seatMenu: -1,
  screen: 'boot',
  name: localStorage.getItem('teri-name') || '',
  joinCode: '',
  teamSize: 3,
  isPublic: false,
  busy: false,
  lobbies: [],
  lobbyUnsub: null,
  selected: null,
  pending: false,
  pendingV: -1,
  bidN: MIN_BID,
  bidMin: 0,
  bidSuit: null,
  bidBump: false,
  trumpPick: null,
  sheet: null,
  confirm: null,
  hold: null,
  holdTimer: 0,
  shownTrick: null,
  lastLogId: null,
  resultShown: '',
  wasMyTurn: false,
  flyFrom: null,
  handRound: null,
  dockKind: '',
  centerKind: '',
  theme: themeIds.includes(storedTheme) ? storedTheme : 'ajrakh',
  settings: withDefaults(null),
  presets: [],
  stickers: [],
  chatData: false,
  chatTab: 'quick',
  chatReady: false,
  chatSeen: new Set(),
  unread: 0,
  lastSend: 0,
  fourColor: localStorage.getItem('teri-4c') === '1',
};

// Re-render a region only when its markup actually changes; returns true if it did.
let cache = new WeakMap();
const resetCache = () => { cache = new WeakMap(); };
function setHTML(el, html) {
  if (!el || cache.get(el) === html) return false;
  cache.set(el, html);
  el.innerHTML = html;
  return true;
}

function cardHTML(card, { tag = 'div', cls = '', attrs = '' } = {}) {
  const s = suitOf(card);
  const r = rankOf(card);
  return `<${tag} class="card suit-${s} ${cls}" ${attrs}><span class="idx"><b>${r}</b><i>${SYM[s]}</i></span><span class="pip">${SYM[s]}</span></${tag}>`;
}

// Numbers count up or down to their new value instead of jumping.
const numPrev = new Map();
const num = (key, val, from) => `<b data-num="${key}" data-val="${val}"${from !== undefined ? ` data-from="${from}"` : ''}>${val}</b>`;
function tweenNumbers(root) {
  if (!root) return;
  root.querySelectorAll('[data-num]').forEach((el) => {
    const key = el.dataset.num;
    const to = Number(el.dataset.val);
    const from = numPrev.has(key) ? numPrev.get(key) : el.dataset.from !== undefined ? Number(el.dataset.from) : to;
    numPrev.set(key, to);
    if (from === to || reduced()) { el.textContent = to; return; }
    const t0 = performance.now();
    const dur = 750;
    el.textContent = from;
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      el.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3)));
      if (p < 1 && el.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function enter(el, from = { opacity: 0, transform: 'translateY(10px) scale(0.98)' }, dur = 320) {
  if (!el || reduced()) return;
  el.animate([from, { opacity: 1, transform: 'none' }], { duration: dur, easing: EASE });
}

// Swap screens with a cross-fade where the browser supports view transitions.
function swap(fn) {
  if (!document.startViewTransition || reduced() || document.visibilityState !== 'visible') return fn();
  const vt = document.startViewTransition(fn);
  // A transition can be cut short (rotating the device, say); the page still updates.
  vt.ready.catch(() => {});
  vt.finished.catch(() => {});
}

function toast(text, kind = 'info') {
  if (!text) return;
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = text;
  box.appendChild(el);
  setTimeout(() => el.classList.add('out'), 3600);
  setTimeout(() => el.remove(), 4000);
  while (box.children.length > 3) box.firstChild.remove();
}

function inviteLink(code) {
  return `${location.origin}${location.pathname}?room=${code}`;
}

async function shareInvite(code) {
  const url = inviteLink(code);
  const text = `Join my Teri game. Room code ${code}`;
  if (navigator.share) {
    try { await navigator.share({ title: 'Teri', text, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Invite link copied');
  } catch {
    toast(`Room code ${code}`);
  }
}

// ------------------------------------------------------------------ table styles

function applyTheme(id) {
  ui.theme = id;
  localStorage.setItem('teri-theme', id);
  document.documentElement.dataset.theme = id;
  const meta = $('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(document.documentElement).getPropertyValue('--bg-color').trim();
}

// The new style spreads out in a circle from the tile you tapped.
function setTheme(id, origin) {
  if (!themeIds.includes(id) || id === ui.theme) return;
  const doIt = () => { applyTheme(id); render(); };
  if (!document.startViewTransition || reduced()) return doIt();
  const r = origin ? origin.getBoundingClientRect() : null;
  const x = r ? r.left + r.width / 2 : innerWidth / 2;
  const y = r ? r.top + r.height / 2 : innerHeight / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const root = document.documentElement;
  root.classList.add('vt-style');
  const vt = document.startViewTransition(doIt);
  vt.ready.then(() => {
    root.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { duration: 700, easing: 'cubic-bezier(0.3, 0.7, 0.2, 1)', pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => {});
  vt.finished.catch(() => {}).finally(() => root.classList.remove('vt-style'));
}

function styleTiles() {
  return THEMES.map((t) => `<button class="tt" data-act="theme" data-id="${t.id}" aria-pressed="${ui.theme === t.id}" aria-label="${t.name} table style">
      <span class="tt-inner" data-theme="${t.id}">
        <span class="tt-scene"><span class="tt-table"></span>${cardHTML('AS', { tag: 'span', cls: 'c1' })}${cardHTML('KH', { tag: 'span', cls: 'c2' })}<span class="tt-dot team-a"></span><span class="tt-dot team-b"></span></span>
        <span class="tt-name">${t.name}<small>${t.blurb}</small></span>
      </span></button>`).join('');
}

// ------------------------------------------------------------------ boot

// The Firebase settings are fetched fresh on every load, so a change to
// js/config.js reaches every device straight away instead of after the cache expires.
async function loadConfig() {
  try {
    const mod = await import(`./config.js?t=${Date.now()}`);
    return { config: mod.firebaseConfig || null, adminEmail: String(mod.adminEmail || '') };
  } catch (err) {
    if (err instanceof SyntaxError) throw new Error(`js/config.js has a typo: ${err.message}`);
    return { config: null, adminEmail: '' }; // no config.js at all: local test mode
  }
}

async function boot() {
  applyTheme(ui.theme);
  document.body.classList.toggle('four-color', ui.fourColor);
  let loaded;
  try {
    loaded = await loadConfig();
    if (loaded.config) {
      const { createFirebaseNet } = await import('./net/firebase.js?v=6');
      ui.net = await createFirebaseNet(loaded.config);
      ui.project = loaded.config.projectId || '';
    } else {
      ui.net = createLocalNet();
    }
  } catch (err) {
    console.error(err);
    ui.screen = 'error';
    ui.error = friendlyError(err);
    return render();
  }
  const params = new URLSearchParams(location.search);
  if (params.has('admin')) {
    ui.screen = 'admin';
    const { mountAdmin } = await import('./admin.js?v=9');
    return mountAdmin($('#app'), { config: loaded.config, adminEmail: loaded.adminEmail || 'test mode', playerNet: ui.net, toast });
  }
  // Admin settings, and a sweep of rooms everyone has walked away from.
  let swept = false;
  const sweep = () => { if (!swept) { swept = true; sweepRooms(ui.net, ui.settings.roomTtlMin); } };
  ui.net.subscribe('settings', (s) => { ui.settings = withDefaults(s); sweep(); render(); }, () => sweep());
  setTimeout(sweep, 5000);
  const code = normalizeCode(params.get('room'));
  ui.joinCode = code;
  goHome();
  if (code && ui.name) joinRoom(code);
}

function friendlyError(err) {
  const msg = String((err && (err.code || err.message)) || err);
  if (/operation-not-allowed|admin-restricted/.test(msg)) return 'Sign-in is switched off. In the Firebase console, open Authentication › Sign-in method and enable Anonymous.';
  if (/PERMISSION_DENIED|permission/i.test(msg)) return 'The database refused the request. Publish the rules from database.rules.json in Firebase › Realtime Database › Rules.';
  if (/api-key|invalid-api-key/.test(msg)) return 'The Firebase settings in js/config.js are not valid. Copy them again from Project settings › Your apps.';
  if (/network/i.test(msg)) return 'No connection. Check your internet and reload.';
  return msg;
}

function goHome() {
  if (ui.room) ui.room.close();
  ui.room = null;
  ui.sheet = null;
  history.replaceState(null, '', location.pathname);
  if (!ui.lobbyUnsub) ui.lobbyUnsub = watchLobbies(ui.net, (list) => { ui.lobbies = list; if (ui.screen === 'home') renderOpenGames(); });
  const first = ui.screen === 'boot';
  const go = () => { ui.screen = 'home'; render(); };
  if (first) go(); else swap(go);
}

function saveName() {
  const input = $('#name');
  if (input) ui.name = input.value.replace(/\s+/g, ' ').trim().slice(0, 20);
  localStorage.setItem('teri-name', ui.name);
  if (!ui.name) {
    toast('Enter your name first', 'error');
    input && input.focus();
    return false;
  }
  return true;
}

async function joinRoom(code) {
  code = normalizeCode(code);
  if (code.length !== 5) return toast('Room codes have 5 letters', 'error');
  if (ui.busy) return;
  ui.busy = true;
  render();
  const room = new Room(ui.net, code, (kind) => onRoomChange(kind));
  try {
    await room.join(ui.name);
    Object.assign(ui, {
      room, shownTrick: null, lastLogId: null, resultShown: '', hold: null, selected: null,
      chatReady: false, chatSeen: new Set(), unread: 0,
      pending: false, handRound: null, dockKind: '', centerKind: '', flyFrom: null,
    });
    numPrev.clear();
    history.replaceState(null, '', `?room=${code}`);
    localStorage.setItem('teri-last-room', code);
    ui.busy = false;
    ensureChatData();
    swap(() => { ui.screen = 'room'; resetCache(); render(); });
  } catch (err) {
    room.close();
    ui.busy = false;
    toast(/no room/.test(err.message) ? missingRoomText(code) : friendlyError(err), 'error');
    render();
  }
}

function missingRoomText(code) {
  return ui.net.mode === 'local'
    ? `Room ${code} isn't on this device. This copy of Teri is in test mode, so it only sees rooms made in other tabs here.`
    : `There is no room ${code}. Check the code with whoever made it, and ask them to reload the page.`;
}

function modeNote() {
  return ui.net.mode === 'local'
    ? 'Test mode: rooms only work between tabs on this device. Add your Firebase settings to js/config.js to play online.'
    : `Online through Firebase project ${esc(ui.project || 'unknown')}.`;
}

// Quick messages and stickers come from the admin panel; loaded once per visit.
function ensureChatData() {
  if (ui.chatData) return;
  ui.chatData = true;
  ui.net.subscribe('chatPresets', (v) => {
    ui.presets = Object.values(v || {}).sort((a, b) => (a.order || 0) - (b.order || 0)).map((p) => p.text);
    render();
  }, () => {});
  ui.net.subscribe('stickers', (v) => {
    ui.stickers = Object.entries(v || {}).map(([id, s]) => ({ id, ...s })).sort((a, b) => (a.order || 0) - (b.order || 0));
    render();
  }, () => {});
}

async function createAndJoin() {
  if (!saveName() || ui.busy) return;
  ui.busy = true;
  render();
  let code;
  try {
    code = await createRoom(ui.net, { name: ui.name, teamSize: ui.teamSize, isPublic: ui.isPublic });
  } catch (err) {
    ui.busy = false;
    render();
    return toast(friendlyError(err), 'error');
  }
  ui.busy = false;
  await joinRoom(code);
  if (ui.room) ui.room.send({ type: 'sit', seat: 0, name: ui.name });
}

// ------------------------------------------------------------------ room events

function onRoomChange(kind) {
  const room = ui.room;
  if (!room) return;
  if (kind === 'closed') {
    toast(`Room ${room.code} has closed.`);
    return goHome();
  }
  if (kind === 'notice') {
    toast(room.notice, 'error');
    releasePending();
  }
  if (kind === 'chat') {
    // The first batch is history: show only messages that arrive from now on.
    const fresh = room.chat.filter((m) => !ui.chatSeen.has(m.id));
    fresh.forEach((m) => ui.chatSeen.add(m.id));
    if (ui.chatReady) {
      for (const m of fresh) {
        if (m.u !== room.uid && ui.sheet !== 'chat') ui.unread++;
      }
      render();
      fresh.forEach((m) => fxSay(m));
      return;
    }
    ui.chatReady = true;
  }
  const st = room.state;
  const fx = [];
  if (st) {
    if (ui.pending && st.v !== ui.pendingV) ui.pending = false;

    // Hold a finished trick on the table for a moment so everyone sees who won it.
    const trickKey = st.lastTrick ? `${st.round}:${st.lastTrick.no}` : `${st.round}:0`;
    if (ui.shownTrick === null) ui.shownTrick = trickKey;
    else if (trickKey !== ui.shownTrick) {
      ui.shownTrick = trickKey;
      if (st.lastTrick) {
        ui.hold = { ...st.lastTrick, round: st.round };
        const t = teamOf(ui.hold.winner);
        const to = st.dealStyle === 'real' && st.collectors && st.collectors[t] >= 0 ? st.collectors[t] : ui.hold.winner;
        fx.push(() => fxTrickWon(to));
        clearTimeout(ui.holdTimer);
        ui.holdTimer = setTimeout(() => { ui.hold = null; render(); }, HOLD_MS);
      } else ui.hold = null;
    }

    // Announce the important moments.
    const newest = st.log.length ? st.log[st.log.length - 1].id : 0;
    if (ui.lastLogId === null) ui.lastLogId = newest;
    for (const entry of st.log) {
      if (entry.id <= ui.lastLogId) continue;
      if (['challenge', 'spectator', 'game'].includes(entry.kind)) toast(entry.text, entry.kind);
      if (entry.kind === 'challenge') fx.push(fxChallenge);
    }
    ui.lastLogId = newest;

    if (st.phase === 'lobby') ui.resultShown = '';

    const myTurn = st.turn === room.mySeat && room.mySeat >= 0 && ['bidding', 'chooseTrump', 'playing'].includes(st.phase);
    if (myTurn && !ui.wasMyTurn && navigator.vibrate) navigator.vibrate(25);
    ui.wasMyTurn = myTurn;
    document.title = myTurn ? 'Your turn – Teri' : 'Teri';
  }
  render();
  fx.forEach((f) => f());
}

function fxTrickWon(seat) {
  const el = $(`#seats .seat[data-seat="${seat}"]`);
  if (!el || reduced()) return;
  const plus = document.createElement('span');
  plus.className = 'plus';
  plus.textContent = '+1';
  el.appendChild(plus);
  plus.addEventListener('animationend', () => plus.remove(), { once: true });
}

function chatContent(m, { small = false } = {}) {
  if (m.k === 's') {
    const s = ui.stickers.find((x) => x.id === m.s);
    if (!s) return '<span class="dim">(sticker)</span>';
    const full = s.data || cachedFull(s.id);
    if (!full) requestSticker(s.id);
    return `<img src="${full || s.thumb}" data-sticker="${esc(s.id)}" alt="${esc(s.name || 'Sticker')}"${small ? ' class="mini-sticker"' : ''}>`;
  }
  return esc(m.x || '');
}

// Full stickers (often animated) load only when someone sends one.
function requestSticker(id) {
  loadFull(ui.net, id).then((data) => {
    if (data) document.querySelectorAll(`img[data-sticker="${id}"]`).forEach((img) => { img.src = data; });
  });
}

function fxSay(m) {
  const room = ui.room;
  const st = room && room.state;
  if (!st) return;
  const seat = st.seats.indexOf(m.u);
  const el = seat >= 0 && $(`#seats .seat[data-seat="${seat}"]`);
  if (!el) {
    toast(m.k === 's' ? `${m.n} sent a sticker` : `${m.n}: ${m.x}`);
    return;
  }
  el.querySelectorAll('.say').forEach((x) => x.remove());
  // Keep bubbles on screen: below seats near the top, tucked in at the sides.
  const x = parseFloat(el.style.left) || 50;
  const y = parseFloat(el.style.top) || 50;
  const say = document.createElement('div');
  say.className = `say${m.k === 's' ? ' sticker' : ''}${y < 35 ? ' below' : ''}${x > 72 ? ' edge-r' : x < 28 ? ' edge-l' : ''}`;
  say.innerHTML = chatContent(m);
  say.setAttribute('role', 'status');
  el.appendChild(say);
  setTimeout(() => say.classList.add('out'), SAY_MS);
  setTimeout(() => say.remove(), SAY_MS + 400);
}

function sendChat(payload) {
  const room = ui.room;
  if (!room) return;
  const now = Date.now();
  if (now - ui.lastSend < 1200) return toast('Slow down a little', 'error');
  ui.lastSend = now;
  room.sendChat(payload).catch((err) => toast(friendlyError(err), 'error'));
}

function fxChallenge() {
  const table = $('#table');
  if (!table) return;
  const stamp = document.createElement('div');
  stamp.className = 'stamp';
  stamp.textContent = `×${CHALLENGE_MULTIPLIER}`;
  table.appendChild(stamp);
  stamp.addEventListener('animationend', () => stamp.remove(), { once: true });
  table.classList.remove('shake');
  void table.offsetWidth;
  table.classList.add('shake');
  setTimeout(() => table.classList.remove('shake'), 500);
}

// ------------------------------------------------------------------ actions

function releasePending() {
  ui.pending = false;
  document.querySelectorAll('#hand .card.out').forEach((el) => el.classList.remove('out'));
  ui.flyFrom = null;
}

async function send(action) {
  const room = ui.room;
  if (!room || ui.pending) return false;
  ui.pending = true;
  ui.pendingV = room.state ? room.state.v : -1;
  render();
  try {
    await room.send(action);
  } catch (err) {
    releasePending();
    toast(friendlyError(err), 'error');
    render();
    return false;
  }
  const v = ui.pendingV;
  setTimeout(() => { if (ui.pending && ui.pendingV === v) { releasePending(); render(); } }, 6000);
  return true;
}

// Lobby actions don't block the UI.
function sendFree(action) {
  ui.room && ui.room.send(action).catch((err) => toast(friendlyError(err), 'error'));
}

function playCard(card, el) {
  if (!canPlayNow()) return;
  ui.selected = null;
  if (el) {
    ui.flyFrom = { card, rect: el.getBoundingClientRect(), t: Date.now() };
    el.classList.remove('selected');
    el.classList.add('out');
  }
  send({ type: 'play', card });
}

function openSheet(name) {
  $('#sheet-root').classList.remove('closing');
  ui.sheet = name;
  render();
}

function closeSheet() {
  const root = $('#sheet-root');
  if (!ui.sheet) return;
  if (reduced() || root.classList.contains('closing')) { ui.sheet = null; ui.confirm = null; return render(); }
  root.classList.add('closing');
  setTimeout(() => {
    root.classList.remove('closing');
    ui.sheet = null;
    ui.confirm = null;
    render();
  }, 210);
}

function onClick(e) {
  const t = e.target.closest('[data-act]');
  if (!t || t.disabled) return;
  const act = t.dataset.act;
  const room = ui.room;
  const st = room && room.state;
  switch (act) {
    case 'create': return createAndJoin();
    case 'join': if (saveName()) joinRoom($('#code') ? $('#code').value : t.dataset.code); return;
    case 'join-open': if (saveName()) joinRoom(t.dataset.code); return;
    case 'team-size': ui.teamSize = Number(t.dataset.size); return render();
    case 'theme': return setTheme(t.dataset.id, t);
    case 'rules': return openSheet('rules');
    case 'menu': return openSheet('menu');
    case 'chat': ui.unread = 0; return openSheet('chat');
    case 'chat-tab': ui.chatTab = t.dataset.tab; return render();
    case 'say': closeSheet(); return sendChat({ kind: 'p', text: t.dataset.text });
    case 'sticker': requestSticker(t.dataset.id); closeSheet(); return sendChat({ kind: 's', sticker: t.dataset.id });
    case 'styles': return openSheet('styles');
    case 'scores': return openSheet('scores');
    case 'last-trick': return openSheet('last');
    case 'result': return openSheet('result');
    case 'close-sheet': return closeSheet();
    case 'share': return shareInvite(room.code);
    case 'four-color':
      ui.fourColor = !ui.fourColor;
      localStorage.setItem('teri-4c', ui.fourColor ? '1' : '0');
      document.body.classList.toggle('four-color', ui.fourColor);
      return render();
    case 'leave':
      ui.confirm = { text: st && !['lobby', 'gameOver'].includes(st.phase) ? 'Leave this game? Your seat stays yours: open the invite link again to come back.' : 'Leave this room?', act: 'leave-yes', label: 'Leave room' };
      return openSheet('confirm');
    case 'leave-yes': {
      ui.sheet = null;
      const r = room;
      ui.room = null;
      r.leave().catch(() => {});
      return goHome();
    }
    case 'end-game':
      ui.confirm = { text: 'End this game for everyone and go back to the lobby? Scores will be cleared.', act: 'end-yes', label: 'End game' };
      return openSheet('confirm');
    case 'end-yes': ui.sheet = null; return sendFree({ type: 'toLobby' });
    case 'take-host': return room.takeOverHost().catch((err) => toast(friendlyError(err), 'error'));
    case 'sit': if (ui.sheet === 'seat') ui.sheet = null; return sendFree({ type: 'sit', seat: Number(t.dataset.seat), name: ui.name });
    case 'stand': return sendFree({ type: 'stand' });
    case 'kick': if (ui.sheet === 'seat') ui.sheet = null; return sendFree({ type: 'kick', seat: Number(t.dataset.seat) });
    case 'seat-menu': ui.seatMenu = Number(t.dataset.seat); return openSheet('seat');
    case 'bots': return openSheet('bots');
    case 'bot-level':
      ui.botLevel = t.dataset.level;
      localStorage.setItem('teri-bot-level', ui.botLevel);
      return render();
    case 'add-bot':
      ui.sheet = null;
      ui.botLevel = t.dataset.level;
      localStorage.setItem('teri-bot-level', ui.botLevel);
      return sendFree({ type: 'addBot', seat: Number(t.dataset.seat), level: t.dataset.level });
    case 'set-bot': ui.sheet = null; return sendFree({ type: 'setBot', seat: Number(t.dataset.seat), level: t.dataset.level });
    case 'fill-bots':
      ui.sheet = null;
      st.seats.forEach((u, i) => { if (!u) sendFree({ type: 'addBot', seat: i, level: ui.botLevel }); });
      return render();
    case 'remove-bots':
      ui.sheet = null;
      st.seats.forEach((u, i) => { if (isBot(u)) sendFree({ type: 'kick', seat: i }); });
      return render();
    case 'claim': return sendFree({ type: 'claimSeat', seat: Number(t.dataset.seat), name: ui.name });
    case 'set-size': return sendFree({ type: 'settings', teamSize: Number(t.dataset.size) });
    case 'shuffle': return sendFree({ type: 'shuffleSeats' });
    case 'start': ui.sheet = null; return sendFree({ type: 'start' });
    case 'next': ui.sheet = null; return send({ type: 'next' });
    case 'to-lobby': ui.sheet = null; return sendFree({ type: 'toLobby' });
    case 'bid-down': ui.bidN = Math.max(ui.bidMin, ui.bidN - 1); ui.bidBump = true; return render();
    case 'bid-up': ui.bidN = Math.min(MAX_BID, ui.bidN + 1); ui.bidBump = true; return render();
    case 'bid-suit': ui.bidSuit = t.dataset.suit; return render();
    case 'bid': return send({ type: 'bid', n: ui.bidN, suit: ui.bidSuit });
    case 'pass': return send({ type: 'pass' });
    case 'trump-pick': ui.trumpPick = t.dataset.suit; return render();
    case 'choose-trump': return send({ type: 'chooseTrump', suit: ui.trumpPick });
    case 'challenge': return send({ type: 'challenge' });
    case 'card': {
      const card = t.dataset.card;
      if (!canPlayNow()) return;
      if (ui.selected === card) return playCard(card, t);
      ui.selected = card;
      return render();
    }
    case 'play-selected': {
      const el = $(`#hand .card.selected`);
      return ui.selected && playCard(ui.selected, el);
    }
  }
}

document.addEventListener('submit', (e) => {
  if (e.target.id !== 'chat-form') return;
  e.preventDefault();
  const input = $('#chat-text');
  const text = input.value.replace(/\s+/g, ' ').trim();
  if (!text) return;
  input.value = '';
  closeSheet();
  sendChat({ kind: 'x', text });
});

function onInput(e) {
  if (e.target.id === 'name') ui.name = e.target.value;
  if (e.target.id === 'code') {
    const v = normalizeCode(e.target.value);
    if (v !== e.target.value) e.target.value = v;
    ui.joinCode = v;
  }
}

function onChange(e) {
  const room = ui.room;
  if (e.target.id === 'public') ui.isPublic = e.target.checked;
  if (e.target.id === 'target-score') sendFree({ type: 'settings', targetScore: Number(e.target.value) });
  if (e.target.id === 'public-room' && room) {
    const on = e.target.checked;
    room.net.update(`${room.base}/meta`, { isPublic: on })
      .then(() => (on ? room.host && room.host.publishListing(true) : room.net.remove(`lobbies/${room.code}`)))
      .catch((err) => toast(friendlyError(err), 'error'));
  }
}

function onKey(e) {
  if (e.key === 'Enter' && e.target.id === 'code') { if (saveName()) joinRoom(e.target.value); }
  if (e.key === 'Escape' && ui.sheet) closeSheet();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"][data-act]')) { e.preventDefault(); e.target.click(); }
}

function canPlayNow() {
  const room = ui.room;
  const st = room && room.state;
  return !!st && st.phase === 'playing' && st.turn === room.mySeat && !ui.pending && !ui.hold && !st.spectators.includes(room.mySeat);
}

// ------------------------------------------------------------------ rendering

function render() {
  const app = $('#app');
  if (ui.screen === 'boot' || ui.screen === 'admin') return;
  if (ui.screen === 'error') return renderError(app);
  if (ui.screen === 'home') renderHome(app);
  else renderRoom(app);
  renderSheet();
}

function renderError(app) {
  setHTML(app, `<main class="home"><section class="panel">
    <h2>Teri could not start</h2>
    <p>${esc(ui.error)}</p>
    <button class="btn primary" onclick="location.reload()">Try again</button>
  </section></main>`);
}

const FAN = ['AS', 'KD', 'QC', 'JH', '10S'];

function renderHome(app) {
  if (!$('.home[data-screen="home"]', app)) {
    cache.delete(app);
    app.innerHTML = `
    <main class="home" data-screen="home">
      <header class="hero">
        <div class="fan" aria-hidden="true">${FAN.map((c, i) => cardHTML(c, { attrs: `style="--i:${i - 2}"` })).join('')}</div>
        <h1>Teri</h1>
        <p class="tag">The Gujarati team card game. Two teams of three or four, 25 tricks a round, and the first team to 100 loses.</p>
        ${ui.net.mode === 'local' ? '<p class="mode-pill">Test mode: this device only</p>' : ''}
      </header>

      <section class="panel">
        <label class="field">Your name
          <input id="name" maxlength="20" autocomplete="nickname" placeholder="What should friends call you?" value="${esc(ui.name)}">
        </label>

        <div class="block">
          <h2>Start a game</h2>
          <div class="seg" role="radiogroup" aria-label="Team size" id="size-seg"></div>
          <label class="check"><input type="checkbox" id="public" ${ui.isPublic ? 'checked' : ''}> List it in open games so anyone can join</label>
          <button class="btn primary wide" data-act="create" id="create-btn">Create room</button>
        </div>

        <div class="block">
          <h2>Join friends</h2>
          <div class="join-row">
            <input id="code" maxlength="5" inputmode="text" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="Room code" value="${esc(ui.joinCode)}" aria-label="Room code">
            <button class="btn" data-act="join" id="join-btn">Join</button>
          </div>
        </div>
      </section>

      <section class="panel">
        <h2>Table style</h2>
        <p class="fine" style="margin:0 0 6px">Only changes how the game looks on your device.</p>
        <div class="style-row" id="style-row" role="group" aria-label="Table style"></div>
      </section>

      <section class="panel open" id="open-games"></section>

      <footer class="home-foot">
        <button class="link" data-act="rules">How to play</button>
        <p class="mode">${modeNote()}</p>
        <a class="link admin-link" href="?admin">Admin</a>
      </footer>
    </main>`;
    renderOpenGames();
  }
  setHTML($('#size-seg'), [3, 4].map((n) => `<button role="radio" aria-checked="${ui.teamSize === n}" class="${ui.teamSize === n ? 'on' : ''}" data-act="team-size" data-size="${n}">${n} vs ${n}<small>${n * 2} players</small></button>`).join(''));
  setHTML($('#style-row'), styleTiles());
  for (const id of ['create-btn', 'join-btn']) { const b = $('#' + id); if (b) b.disabled = ui.busy; }
}

function renderOpenGames() {
  const box = $('#open-games');
  if (!box) return;
  const list = ui.lobbies;
  setHTML(box, `<h2>Open games</h2>${list.length
    ? `<ul class="games">${list.map((l) => `<li><button data-act="join-open" data-code="${esc(l.code)}">
        <span class="g-host">${esc(l.hostName)}'s room</span>
        <span class="g-seats">${l.seated} of ${l.total} seated</span>
        <span class="g-join">Join</span></button></li>`).join('')}</ul>`
    : '<p class="empty">No open games right now. Create one and tick “List it in open games”.</p>'}`);
}

function renderRoom(app) {
  const room = ui.room;
  const st = room && room.state;
  if (!st) {
    setHTML(app, `<div class="loading">Opening room ${esc(room ? room.code : '')}…</div>`);
    return;
  }
  if (!$('.game', app)) {
    resetCache();
    ui.handRound = null;
    app.innerHTML = `
    <div class="game">
      <header class="topbar" id="topbar"></header>
      <div class="banner" id="banner"></div>
      <div class="status" id="status"></div>
      <section class="table-wrap"><div class="table" id="table">
        <div class="watermark" id="wm"></div>
        <div class="center" id="center"></div>
        <div class="trick" id="trick"></div>
        <div class="seats" id="seats"></div>
      </div></section>
      <section class="dock" id="dock"></section>
      <section class="hand" id="hand" aria-label="Your cards"></section>
    </div>`;
  }
  const me = room.mySeat;
  const n = st.seats.length;
  const bottom = me >= 0 ? me : 0;
  // Seats sit on the table's rim. When a style tilts the table back in 3D,
  // the same perspective is applied to the seats so they stay on the edge.
  const tableEl = $('#table');
  const cs = getComputedStyle(tableEl);
  const tilt = (parseFloat(cs.getPropertyValue('--tilt')) || 0) * (Math.PI / 180);
  const persp = parseFloat(cs.getPropertyValue('--persp')) || 900;
  const TW = tableEl.clientWidth || 1;
  const TH = tableEl.clientHeight || 1;
  const pos = (i, r = 1) => {
    const k = (i - bottom + n) % n;
    const a = Math.PI / 2 + (k * 2 * Math.PI) / n;
    const x = 41 * r * Math.cos(a);
    const y = 39 * r * Math.sin(a);
    if (!tilt) return { x: 50 + x, y: 50 + y, s: 1 };
    const py = (y / 100) * TH;
    const s = persp / (persp - py * Math.sin(tilt));
    return { x: 50 + x * s, y: 50 + ((py * Math.cos(tilt) * s) / TH) * 100, s };
  };

  renderTopbar(room, st);
  renderBanner(room, st);
  renderStatus(room, st);
  renderSeats(room, st, pos);
  renderCenter(room, st);
  renderTrick(room, st, pos);
  renderDock(room, st);
  renderHand(room, st);

  // Open the round summary once the final trick has been shown.
  const key = `${st.round}:${st.phase}`;
  if ((st.phase === 'roundOver' || st.phase === 'gameOver') && !ui.hold && ui.resultShown !== key) {
    ui.resultShown = key;
    ui.sheet = 'result';
  }
}

function renderTopbar(room, st) {
  const ts = st.settings.targetScore;
  const mine = room.mySeat >= 0 ? teamOf(room.mySeat) : -1;
  const chip = (t) => `<button class="score ${teamCls(t)}${mine === t ? ' mine' : ''}" data-act="scores" aria-label="${TEAM_NAMES[t]}${mine === t ? ', your team,' : ''} has ${st.scores[t]} of ${ts} points">
      <span class="s-name">${mine === t ? 'Your team' : TEAM_NAMES[t]}</span><span class="s-pts">${num(`score${t}`, st.scores[t])}/${ts}</span></button>`;
  if (setHTML($('#topbar'), `
    <button class="code" data-act="share" aria-label="Share room code ${room.code}"><small>Room</small>${room.code}</button>
    <div class="scores">${chip(0)}${chip(1)}</div>
    <button class="chat-btn" data-act="chat" aria-label="Chat${ui.unread ? `, ${ui.unread} new` : ''}">${CHAT_ICON}${ui.unread ? `<span class="badge">${ui.unread > 9 ? '9+' : ui.unread}</span>` : ''}</button>
    <button class="menu-btn" data-act="menu" aria-label="Menu"><span></span><span></span><span></span></button>`)) tweenNumbers($('#topbar'));
}

function renderBanner(room, st) {
  let html = '';
  if (!room.connected) html = '<div class="warn">Connection lost. Reconnecting…</div>';
  else if (room.hostOffline && !room.isHost) html = `<div class="warn">The host has gone offline. <button class="btn small" data-act="take-host">Take over as host</button></div>`;
  setHTML($('#banner'), html);
}

function renderStatus(room, st) {
  let html = '';
  if (st.phase === 'lobby') {
    const seated = st.seats.filter(Boolean).length;
    html = `<p class="phase">Lobby: ${seated} of ${st.seats.length} seats taken</p>`;
  } else if (st.phase === 'bidding' || st.phase === 'chooseTrump') {
    html = `<p class="phase">Round ${st.round}: bidding</p>`;
  } else {
    const tally = (t) => {
      const need = st.targets[t];
      const got = st.tricksWon[t];
      const pct = Math.min(100, Math.round((got / need) * 100));
      return `<div class="tally ${teamCls(t)}"><span class="t-name">${TEAM_NAMES[t]}</span><span class="t-num">${num(`tw${t}-${st.round}`, got)} of ${need}</span><span class="bar"><i style="width:${pct}%"></i></span></div>`;
    };
    html = `<div class="trump suit-${st.trump}" aria-label="Trump is ${SUIT_NAME[st.trump]}"><span class="sym">${SYM[st.trump]}</span><span>Trump</span></div>
      ${tally(0)}${tally(1)}
      ${st.challenge ? `<div class="x4" title="Challenged">×${CHALLENGE_MULTIPLIER}</div>` : ''}`;
  }
  const box = $('#status');
  // Keep the bars' elements so their width animates.
  if (box.dataset.kind === `play-${st.round}` && st.phase !== 'lobby' && st.phase !== 'bidding' && st.phase !== 'chooseTrump' && box.querySelector('.tally')) {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    [0, 1].forEach((t) => {
      const cur = box.querySelectorAll('.tally')[t];
      const next = tmp.querySelectorAll('.tally')[t];
      if (cur && next) {
        cur.querySelector('.bar i').style.width = next.querySelector('.bar i').style.width;
        const b = cur.querySelector('[data-num]');
        const nb = next.querySelector('[data-num]');
        if (b.dataset.val !== nb.dataset.val) { b.dataset.val = nb.dataset.val; tweenNumbers(cur); }
      }
    });
    if (!!box.querySelector('.x4') !== !!st.challenge) { setHTML(box, html); tweenNumbers(box); }
    return;
  }
  box.dataset.kind = ['lobby', 'bidding', 'chooseTrump'].includes(st.phase) ? st.phase : `play-${st.round}`;
  if (setHTML(box, html)) { tweenNumbers(box); enter(box.firstElementChild, { opacity: 0, transform: 'translateY(-6px)' }); }
}

function lastBidOf(st, seat) {
  for (let i = st.bids.length - 1; i >= 0; i--) if (st.bids[i].seat === seat) return st.bids[i];
  return null;
}

// Seats are long-lived elements: only the parts that change are redrawn, and
// they glide to new places when you sit down.
function renderSeats(room, st, pos) {
  const box = $('#seats');
  const n = st.seats.length;
  if (box.childElementCount !== n) {
    box.innerHTML = st.seats.map((_, i) => `<div class="seat" data-seat="${i}"><span class="bubbles"></span><span class="avatar"></span><span class="label"></span><span class="kick-slot"></span></div>`).join('');
  }
  const lobby = st.phase === 'lobby';
  const hold = ui.hold;
  st.seats.forEach((uid, i) => {
    const el = box.children[i];
    const p = pos(i);
    el.style.left = `${p.x}%`;
    el.style.top = `${p.y}%`;
    el.style.setProperty('--ds', p.s.toFixed(3));
    const team = teamCls(teamOf(i));
    const bot = isBot(uid);
    // The host taps an empty seat to sit or add a bot, and a bot to change its level.
    const menu = room.isHost && ((lobby && !uid) || bot);
    const clickable = menu || (lobby && !uid);
    if (clickable) {
      el.dataset.act = menu ? 'seat-menu' : 'sit';
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
      el.setAttribute('aria-label', bot
        ? `${st.names[i]}, ${BOT_LEVEL_NAME[st.bots[uid]] || 'Medium'} bot. Change level${lobby ? ' or remove' : ''}`
        : menu ? `Seat ${i + 1}, ${TEAM_NAMES[teamOf(i)]}: sit here or add a bot` : `Sit in seat ${i + 1}, ${TEAM_NAMES[teamOf(i)]}`);
    } else if (el.dataset.act) {
      delete el.dataset.act;
      el.removeAttribute('role');
      el.removeAttribute('tabindex');
      el.removeAttribute('aria-label');
    }
    const [bubbles, avatar, label, kickSlot] = el.children;
    if (!uid) {
      el.className = `seat empty ${team}`;
      setHTML(bubbles, '');
      setHTML(avatar, `<span>${lobby ? '+' : '?'}</span>`);
      setHTML(label, lobby ? `<span class="nm">${room.isHost ? 'Sit or bot' : 'Sit here'}</span>` : '');
      setHTML(kickSlot, '');
      return;
    }
    const name = st.names[i] || 'Player';
    const online = bot || room.isOnline(uid);
    const isTurn = !hold && st.turn === i && ['bidding', 'chooseTrump', 'playing'].includes(st.phase);
    const spect = !lobby && st.spectators.includes(i);
    el.className = `seat ${team}${uid === room.uid ? ' me' : ''}${bot ? ' bot' : ''}${isTurn ? ' turn' : ''}${online ? '' : ' offline'}${spect ? ' spect' : ''}${hold && hold.winner === i ? ' won' : ''}`;

    let bubble = '';
    if (st.phase === 'bidding' || st.phase === 'chooseTrump') {
      const b = lastBidOf(st, i);
      if (b) bubble = b.pass ? '<span class="bubble pass">Pass</span>' : `<span class="bubble bid suit-${b.suit}">${b.n}<span class="s">${SYM[b.suit]}</span></span>`;
    } else if (!lobby && st.trumpSeat === i && st.trump) {
      bubble = `<span class="bubble bid suit-${st.trump}">${st.highBid ? st.highBid.n : ''}<span class="s">${SYM[st.trump]}</span></span>`;
    }
    if (!lobby && st.challenge && st.challenge.seat === i) bubble += `<span class="bubble x4">×${CHALLENGE_MULTIPLIER}</span>`;
    setHTML(bubbles, bubble);

    const count = !lobby && st.handCounts ? `<span class="cnt" aria-label="${st.handCounts[i]} cards">${st.handCounts[i]}</span>` : '';
    const t = teamOf(i);
    const pile = !lobby && st.dealStyle === 'real' && st.collectors && st.collectors[t] === i && st.tricksWon[t] > 0
      ? `<span class="pile" aria-label="${TEAM_NAMES[t]} has ${st.tricksWon[t]} tricks">${st.tricksWon[t]}</span>` : '';
    setHTML(avatar, `${bot ? BOT_ICON : esc(name.slice(0, 1).toUpperCase())}${count}${pile}`);

    const tags = [];
    if (bot) tags.push(BOT_LEVEL_NAME[st.bots[uid]] || 'Medium');
    if (lobby && room.meta && room.meta.hostUid === uid) tags.push('host');
    if (!online) tags.push('offline');
    if (spect) tags.push('watching');
    setHTML(label, `<span class="nm">${uid === room.uid ? 'You' : esc(name)}</span>${tags.length ? `<span class="tag">${tags.join(', ')}</span>` : ''}`);
    setHTML(kickSlot, lobby && room.isHost && uid !== room.uid ? `<button class="kick" data-act="kick" data-seat="${i}" aria-label="Remove ${esc(name)}">×</button>` : '');
  });
}

function renderCenter(room, st) {
  let html = '';
  let wm = '';
  let kind = st.phase;
  if (st.phase === 'lobby') {
    html = `<div class="lobby-center"><p>Room code</p><button class="big-code" data-act="share">${room.code}</button><p class="hint">Tap to share the invite link</p>${ui.net.mode === 'local' ? '<p class="mode-pill">Test mode: this device only</p>' : ''}</div>`;
  } else if (st.phase === 'bidding') {
    const hb = st.highBid;
    kind = hb ? `bid-${hb.n}` : 'bid-none';
    html = hb
      ? `<div class="bid-center"><p>Highest bid</p><b>${hb.n}${sym(hb.suit)}</b><p>${esc(st.names[hb.seat])}, ${TEAM_NAMES[teamOf(hb.seat)]}</p></div>`
      : `<div class="bid-center"><p>No bids yet</p><b class="dim">${MIN_BID}+</b><p>${esc(st.names[st.firstSeat])} got the first card</p>${st.dealStyle === 'real' ? `<p class="deal-note">Dealt ${BUNCHES.join(', ')}${st.fresh ? ' from a fresh pack' : ` after ${st.shuffles} shuffle${st.shuffles === 1 ? '' : 's'}`}</p>` : ''}</div>`;
  } else if (st.phase === 'chooseTrump') {
    html = `<div class="bid-center"><p>Nobody bid</p><b class="dim">${RACE_TARGET}</b><p>${esc(st.names[st.firstSeat])} picks trump</p></div>`;
  } else if (st.trump) {
    wm = `<span>${SYM[st.trump]}</span>`;
  }
  const changed = setHTML($('#center'), html);
  setHTML($('#wm'), wm);
  if (changed && kind !== ui.centerKind && html) enter($('#center').firstElementChild, { opacity: 0, transform: 'scale(0.85)' }, 380);
  ui.centerKind = kind;
}

// The trick area is diffed by hand so cards already on the table don't re-animate.
function renderTrick(room, st, pos) {
  const box = $('#trick');
  const table = $('#table');
  const W = table.clientWidth;
  const H = table.clientHeight;
  let plays = [];
  let prefix = '';
  let winner = -1;
  if (ui.hold) {
    plays = ui.hold.plays;
    prefix = `${ui.hold.round}-${ui.hold.no}`;
    winner = ui.hold.winner;
  } else if (st.phase === 'playing') {
    plays = st.trick;
    prefix = `${st.round}-${st.trickNo + 1}`;
  }
  const want = new Map(plays.map((p, i) => [`${prefix}-${i}`, p]));
  let leaving = 0;
  for (const el of [...box.children]) {
    if (want.has(el.dataset.key) || el.classList.contains('leaving')) continue;
    // Sweep finished cards toward whoever won them.
    let w = Number(el.dataset.winner);
    if (w >= 0 && st.dealStyle === 'real' && st.collectors && st.collectors[teamOf(w)] >= 0) w = st.collectors[teamOf(w)];
    if (w >= 0) {
      const wp = pos(w);
      el.style.setProperty('--tx', `${((wp.x - Number(el.dataset.x)) / 100) * W}px`);
      el.style.setProperty('--ty', `${((wp.y - Number(el.dataset.y)) / 100) * H}px`);
    }
    el.style.setProperty('--i', leaving++);
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 800);
  }
  let z = 1;
  for (const [key, p] of want) {
    let el = box.querySelector(`[data-key="${key}"]`);
    const tp = pos(p.seat, 0.5);
    if (!el) {
      const holder = document.createElement('div');
      holder.innerHTML = cardHTML(p.card, { cls: 'played enter', attrs: `data-key="${key}" aria-label="${esc(st.names[p.seat])} played ${cardName(p.card)}"` });
      el = holder.firstChild;
      el.style.left = `${tp.x}%`;
      el.style.top = `${tp.y}%`;
      el.dataset.x = tp.x;
      el.dataset.y = tp.y;
      el.style.setProperty('--rot', `${((p.seat * 37 + p.card.length * 11) % 15) - 7}deg`);
      const ff = ui.flyFrom;
      if (p.seat === room.mySeat && ff && ff.card === p.card && Date.now() - ff.t < 6000) {
        // My own card flies from where it sat in my hand.
        const tr = table.getBoundingClientRect();
        const tx = tr.left + (tr.width * tp.x) / 100;
        const ty = tr.top + (tr.height * tp.y) / 100;
        el.style.setProperty('--fx', `${ff.rect.left + ff.rect.width / 2 - tx}px`);
        el.style.setProperty('--fy', `${ff.rect.top + ff.rect.height / 2 - ty}px`);
        box.appendChild(el);
        el.style.setProperty('--fs', (ff.rect.width / Math.max(1, el.offsetWidth)).toFixed(3));
        ui.flyFrom = null;
      } else {
        const sp = pos(p.seat);
        el.style.setProperty('--fx', `${((sp.x - tp.x) / 100) * W}px`);
        el.style.setProperty('--fy', `${((sp.y - tp.y) / 100) * H}px`);
        box.appendChild(el);
      }
    }
    el.style.zIndex = z++;
    el.dataset.winner = winner;
    el.classList.toggle('winner', winner === p.seat);
    el.classList.toggle('lead', plays.length > 0 && plays[0] === p && winner < 0);
  }
}

function dealText(s) {
  return s.dealStyle === 'real'
    ? `Real-life deal: bunches of ${BUNCHES.join(', ')}, with ${s.shuffles} hand shuffle${s.shuffles === 1 ? '' : 's'} between rounds.`
    : 'Cards are shuffled and dealt one at a time.';
}

function scoringText(s) {
  return s.scoring === 'total' ? 'Scoring: one shared total, where points a team takes cancel the other team\'s first.' : '';
}

function suitCounts(hand) {
  const c = { S: 0, D: 0, C: 0, H: 0 };
  hand.forEach((x) => { c[suitOf(x)]++; });
  return c;
}

function renderDock(room, st) {
  const me = room.mySeat;
  const isMyTurn = me >= 0 && st.turn === me;
  const turnName = st.turn >= 0 ? esc(st.names[st.turn]) : '';
  let html = '';
  let kind = st.phase;

  if (st.phase === 'lobby') {
    const full = st.seats.every(Boolean);
    const seated = st.seats.filter(Boolean).length;
    kind = room.isHost ? 'lobby-host' : 'lobby';
    if (room.isHost) {
      html = `<div class="lobby-panel">
        <div class="row">
          <div class="seg compact" role="radiogroup" aria-label="Team size">${[3, 4].map((k) => `<button role="radio" aria-checked="${st.settings.teamSize === k}" class="${st.settings.teamSize === k ? 'on' : ''}" data-act="set-size" data-size="${k}">${k} vs ${k}</button>`).join('')}</div>
          <label class="sel">Losing score <select id="target-score">${[50, 100, 150, 200].map((v) => `<option ${v === st.settings.targetScore ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        </div>
        <div class="row">
          <label class="check"><input type="checkbox" id="public-room" ${room.meta && room.meta.isPublic ? 'checked' : ''}> Open games list</label>
          <div class="row-btns">
            <button class="btn small ghost" data-act="bots">${BOT_ICON}Bots</button>
            <button class="btn small ghost" data-act="shuffle" ${seated < 2 ? 'disabled' : ''}>Shuffle seats</button>
          </div>
        </div>
        <p class="hint deal-hint">${`${dealText(room.settings)} ${scoringText(room.settings)}`.trim()}</p>
        <button class="btn primary wide" data-act="start" ${full ? '' : 'disabled'}>${full ? 'Deal the cards' : `Waiting for ${st.seats.length - seated} more player${st.seats.length - seated === 1 ? '' : 's'}`}</button>
      </div>`;
    } else {
      html = `<div class="prompt"><p>${me >= 0 ? 'Waiting for the host to deal.' : 'Tap an empty seat to sit down.'} Seats alternate teams: ${TEAM_NAMES[0]} and ${TEAM_NAMES[1]}. ${dealText(room.settings)} ${scoringText(room.settings)}</p>${me >= 0 ? '<button class="btn small ghost" data-act="stand">Stand up</button>' : ''}</div>`;
    }
  } else if (me < 0) {
    kind = 'watch';
    const open = st.seats.map((u, i) => ({ u, i })).filter(({ u }) => u && (isBot(u) || !room.isOnline(u)));
    const bots = open.some(({ u }) => isBot(u));
    html = `<div class="prompt"><p>You're watching this game.${open.length ? ` ${bots ? 'Take over from a bot' : 'These players are offline. Take a seat'}${bots && open.length > open.filter(({ u }) => isBot(u)).length ? ' or an offline player' : ''} to play:` : ''}</p>
      ${open.map(({ u, i }) => `<button class="btn small" data-act="claim" data-seat="${i}">${isBot(u) ? `Replace ${esc(st.names[i])}` : `Play as ${esc(st.names[i])}`}</button>`).join('')}</div>`;
  } else if (st.phase === 'bidding') {
    if (isMyTurn) {
      kind = 'bid-me';
      const min = st.highBid ? st.highBid.n + 1 : MIN_BID;
      if (ui.bidMin !== min) { ui.bidMin = min; ui.bidN = min; }
      ui.bidN = Math.min(Math.max(ui.bidN, min), MAX_BID);
      const counts = suitCounts(room.hand);
      if (!ui.bidSuit) ui.bidSuit = SUITS.reduce((best, s) => (counts[s] > counts[best] ? s : best), 'S');
      const canBid = min <= MAX_BID;
      html = `<div class="bid-panel">
        <div class="bid-top">
          <p>${st.highBid ? `Beat ${st.highBid.n}${sym(st.highBid.suit)} or pass.` : 'Open the bidding at 14 or more, or pass.'}</p>
          <div class="stepper" aria-label="Number of tricks">
            <button data-act="bid-down" ${ui.bidN <= min ? 'disabled' : ''} aria-label="Lower bid">−</button>
            <output class="${ui.bidBump ? 'bump' : ''}">${ui.bidN}</output>
            <button data-act="bid-up" ${ui.bidN >= MAX_BID ? 'disabled' : ''} aria-label="Raise bid">+</button>
          </div>
        </div>
        <div class="suits" role="radiogroup" aria-label="Trump suit">${SUITS.map((s) => `<button role="radio" aria-checked="${ui.bidSuit === s}" class="suit-btn suit-${s} ${ui.bidSuit === s ? 'on' : ''}" data-act="bid-suit" data-suit="${s}" aria-label="${SUIT_NAME[s]}, you hold ${counts[s]}"><span>${SYM[s]}</span><small>${counts[s]} held</small></button>`).join('')}</div>
        <p class="hint">If you win at ${ui.bidN}, the other team needs ${TARGET_SUM - ui.bidN}.</p>
        <div class="actions">
          <button class="btn" data-act="pass" ${ui.pending ? 'disabled' : ''}>Pass</button>
          <button class="btn primary" data-act="bid" ${!canBid || ui.pending ? 'disabled' : ''}>Bid ${ui.bidN} ${SYM[ui.bidSuit]}</button>
        </div>
      </div>`;
      ui.bidBump = false;
    } else {
      kind = 'bid-wait';
      html = `<div class="prompt"><p>Waiting for ${turnName} to bid. Plan your bid from the cards below.</p></div>`;
    }
  } else if (st.phase === 'chooseTrump') {
    if (isMyTurn) {
      kind = 'trump-me';
      const counts = suitCounts(room.hand);
      if (!ui.trumpPick) ui.trumpPick = SUITS.reduce((best, s) => (counts[s] > counts[best] ? s : best), 'S');
      html = `<div class="bid-panel">
        <p>Nobody bid, so you pick trump. First team to ${RACE_TARGET} tricks wins the round.</p>
        <div class="suits" role="radiogroup" aria-label="Trump suit">${SUITS.map((s) => `<button role="radio" aria-checked="${ui.trumpPick === s}" class="suit-btn suit-${s} ${ui.trumpPick === s ? 'on' : ''}" data-act="trump-pick" data-suit="${s}"><span>${SYM[s]}</span><small>${counts[s]} held</small></button>`).join('')}</div>
        <div class="actions"><button class="btn primary wide" data-act="choose-trump" ${ui.pending ? 'disabled' : ''}>Make ${SUIT_NAME[ui.trumpPick]} trump</button></div>
      </div>`;
    } else {
      kind = 'trump-wait';
      html = `<div class="prompt"><p>Nobody bid. Waiting for ${turnName} to pick trump.</p></div>`;
    }
  } else if (st.phase === 'playing') {
    const myTeam = teamOf(me);
    const parts = [];
    const canChallenge = st.challengeOpen && myTeam !== st.declarerTeam;
    kind = canChallenge ? 'play-challenge' : 'play';
    if (canChallenge) {
      parts.push(`<button class="btn challenge wide" data-act="challenge" ${ui.pending ? 'disabled' : ''}>Challenge: points ×${CHALLENGE_MULTIPLIER}</button>`);
    }
    let line;
    if (st.spectators.includes(me)) line = 'You have no trumps left, so you watch the rest of this round.';
    else if (ui.hold) line = `${esc(st.names[ui.hold.winner])} takes the trick.`;
    else if (isMyTurn) {
      if (!st.trick.length) line = st.trickNo === 0 ? 'You lead the first trick.' : 'Your lead.';
      else if (room.hand.some((c) => suitOf(c) === st.leadSuit)) line = `Your turn. Follow ${sym(st.leadSuit)} ${SUIT_NAME[st.leadSuit]}.`;
      else line = `Your turn. No ${SUIT_NAME[st.leadSuit]} left: trump it or throw any card.`;
      if (canChallenge) line += ' Playing a card closes the challenge.';
    } else {
      line = `${turnName}'s turn.`;
      if (st.challengeOpen && myTeam === st.declarerTeam) line += ' The other team can challenge now.';
    }
    parts.push(`<div class="prompt"><p>${line}</p>${ui.selected && canPlayNow() ? `<button class="btn primary" data-act="play-selected">Play ${cardLabel(ui.selected)}</button>` : ''}</div>`);
    html = parts.join('');
  } else {
    kind = 'over';
    const r = st.result;
    const over = st.phase === 'gameOver';
    html = `<div class="prompt"><p>${r ? esc(resultHeadline(st, r)) : ''}</p><button class="btn small" data-act="result">${over ? 'Final scores' : 'Round summary'}</button></div>`;
  }
  const dock = $('#dock');
  if (setHTML(dock, html) && kind !== ui.dockKind) [...dock.children].forEach((c, i) => setTimeout(() => enter(c, { opacity: 0, transform: 'translateY(14px)' }, 340), i * 50));
  ui.dockKind = kind;
}

// The hand is reconciled card by card: new cards deal in, played cards fly
// off, and the rest slide together (FLIP) instead of jumping.
function renderHand(room, st) {
  const box = $('#hand');
  const hand = room.hand;
  const showHand = hand.length && st.phase !== 'lobby';
  box.classList.toggle('none', !showHand && !(room.mySeat >= 0 && st.phase === 'playing'));
  if (!box.querySelector('.rows')) {
    box.innerHTML = `<p class="empty" hidden>No cards left.</p><div class="rows">${SUITS.map((s) => `<div class="suit-row suit-${s}" data-suit="${s}"><span class="row-label ss-${s}" aria-hidden="true"></span><div class="row-cards"></div></div>`).join('')}</div>`;
  }
  const rowsEl = box.querySelector('.rows');
  const emptyEl = box.querySelector('.empty');
  emptyEl.hidden = !!showHand || !(room.mySeat >= 0 && st.phase === 'playing');
  rowsEl.hidden = !showHand;
  if (!showHand) {
    rowsEl.querySelectorAll('.card').forEach((el) => el.remove());
    ui.handRound = null;
    return;
  }

  const dealing = ui.handRound !== st.round;
  if (dealing) {
    rowsEl.querySelectorAll('.card').forEach((el) => el.remove());
    ui.handRound = st.round;
  }
  const myTurn = canPlayNow();
  const playing = st.phase === 'playing';
  const legal = new Set(playing && myTurn ? legalCards(hand, st.trick.length ? st.leadSuit : null) : hand);
  rowsEl.classList.toggle('active', myTurn);

  const first = new Map();
  if (!dealing && !reduced() && !rowsEl.classList.contains('deal')) rowsEl.querySelectorAll('.card').forEach((el) => { if (!el.classList.contains('out')) first.set(el, el.getBoundingClientRect()); });

  let dealIndex = 0;
  const added = [];
  // When dealing, each card arrives in the order it was dealt: in three
  // waves for a real-life deal (9, then 8, then 8), or one at a time.
  const delays = new Map();
  let maxDelay = 0;
  if (dealing) {
    const starts = [0, BUNCHES[0], BUNCHES[0] + BUNCHES[1]];
    room.handDealt.forEach((c, i) => {
      let ms = i * 18;
      if (st.dealStyle === 'real') {
        const b = i < starts[1] ? 0 : i < starts[2] ? 1 : 2;
        ms = b * 560 + (i - starts[b]) * 26;
      }
      if (!delays.has(c)) delays.set(c, []);
      delays.get(c).push(ms);
    });
  }
  SUITS.forEach((s) => {
    const rowEl = rowsEl.querySelector(`.suit-row[data-suit="${s}"]`);
    const cards = hand.filter((c) => suitOf(c) === s);
    const isTrump = st.trump === s && ['playing', 'roundOver', 'gameOver'].includes(st.phase);
    rowEl.className = `suit-row suit-${s}${isTrump ? ' trump-row' : ''}${cards.length ? '' : ' void'}`;
    setHTML(rowEl.firstElementChild, `${SYM[s]}<small>${cards.length}</small>`);
    const cont = rowEl.lastElementChild;
    cont.style.gridTemplateColumns = cards.length ? `repeat(${Math.max(cards.length - 1, 0)}, minmax(0, calc(var(--cw) + 3px))) var(--cw)` : 'none';

    // Reuse existing elements per card value; cards already played (".out") go first.
    const pool = new Map();
    [...cont.children].forEach((el) => {
      const list = pool.get(el.dataset.card) || [];
      list.push(el);
      pool.set(el.dataset.card, list);
    });
    pool.forEach((list) => list.sort((a, b) => a.classList.contains('out') - b.classList.contains('out')));
    const used = new Set();
    cards.forEach((c, idx) => {
      const list = pool.get(c) || [];
      let el = list.shift();
      if (el && el.classList.contains('out') && !ui.pending) el.classList.remove('out');
      if (!el) {
        const holder = document.createElement('div');
        holder.innerHTML = cardHTML(c, { tag: 'button', attrs: `data-act="card" data-card="${c}" aria-label="${cardName(c)}"` });
        el = holder.firstChild;
        if (dealing && !reduced()) {
          const list = delays.get(c);
          const ms = list && list.length ? list.shift() : dealIndex * 18;
          maxDelay = Math.max(maxDelay, ms);
          el.style.setProperty('--delay', `${ms}ms`);
          added.push(el);
        }
      }
      dealIndex++;
      used.add(el);
      if (cont.children[idx] !== el) cont.insertBefore(el, cont.children[idx] || null);
      const ok = legal.has(c);
      el.classList.toggle('playable', myTurn && ok);
      el.classList.toggle('blocked', myTurn && !ok);
      el.disabled = myTurn && !ok;
      el.tabIndex = myTurn && ok ? 0 : -1;
    });
    [...cont.children].forEach((el) => { if (!used.has(el)) el.remove(); });
  });

  if (dealing && added.length) {
    rowsEl.classList.add('deal');
    clearTimeout(ui.dealTimer);
    ui.dealTimer = setTimeout(() => rowsEl.classList.remove('deal'), maxDelay + 700);
  }

  // Selection lift.
  let chosen = null;
  if (ui.selected) chosen = [...rowsEl.querySelectorAll(`.card[data-card="${ui.selected}"]`)].find((el) => !el.classList.contains('out')) || null;
  if (ui.selected && !chosen) ui.selected = null;
  rowsEl.querySelectorAll('.card.selected').forEach((el) => { if (el !== chosen) el.classList.remove('selected'); });
  if (chosen) chosen.classList.add('selected');

  // FLIP: slide remaining cards from where they were.
  first.forEach((r, el) => {
    if (!el.isConnected || el.classList.contains('selected')) return;
    const now = el.getBoundingClientRect();
    const dx = r.left - now.left;
    const dy = r.top - now.top;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 340, easing: EASE });
    }
  });
}

function resultHeadline(st, r) {
  if (r.bid) {
    const decl = teamOf(r.bid.seat);
    return r.winTeam === decl
      ? `${TEAM_NAMES[decl]} made ${r.bid.n}${SYM[r.bid.suit]}.`
      : `${TEAM_NAMES[r.winTeam]} stopped the bid with ${r.targets[r.winTeam]} tricks.`;
  }
  return `${TEAM_NAMES[r.winTeam]} reached ${RACE_TARGET} first.`;
}

// ------------------------------------------------------------------ sheets

function renderSheet() {
  const root = $('#sheet-root');
  const room = ui.room;
  const st = room && room.state;
  let body = '';
  switch (ui.sheet) {
    case 'rules': body = rulesHTML(); break;
    case 'styles': body = `<h2>Table style</h2><p class="fine" style="margin:0 0 14px">Only changes how the game looks on your device.</p><div class="style-grid" role="group" aria-label="Table style">${styleTiles()}</div>`; break;
    case 'menu': body = room ? menuHTML(room, st) : ''; break;
    case 'chat': body = room ? chatHTML(room) : ''; break;
    case 'scores': body = st ? scoresHTML(room, st) : ''; break;
    case 'last': body = st ? lastTrickHTML(st) : ''; break;
    case 'result': body = st && st.result ? resultHTML(room, st) : ''; break;
    case 'seat': body = st && room.isHost ? seatMenuHTML(room, st) : ''; break;
    case 'bots': body = st && room.isHost && st.phase === 'lobby' ? botsHTML(st) : ''; break;
    case 'confirm': body = ui.confirm ? `<p class="confirm-text">${esc(ui.confirm.text)}</p><div class="actions"><button class="btn" data-act="close-sheet">Cancel</button><button class="btn danger" data-act="${ui.confirm.act}">${esc(ui.confirm.label)}</button></div>` : ''; break;
  }
  if (!body) {
    if (ui.sheet && !['rules', 'styles'].includes(ui.sheet)) ui.sheet = null;
    return setHTML(root, '');
  }
  const html = `<div class="sheet-back" data-act="close-sheet"></div>
    <div class="sheet" role="dialog" aria-modal="true" data-sheet="${ui.sheet}" data-tab="${ui.sheet === 'chat' ? ui.chatTab : ''}">
      <button class="sheet-close" data-act="close-sheet" aria-label="Close">×</button>
      ${body}
    </div>`;
  if (cache.get(root) === html) return;
  const existing = root.querySelector('.sheet');
  if (ui.sheet === 'chat' && existing && existing.dataset.sheet === 'chat' && existing.dataset.tab === ui.chatTab && room) {
    setHTML(existing.querySelector('.chat-log'), chatLogHTML(room));
    if (ui.chatTab !== 'write') {
      const tmp = document.createElement('div');
      tmp.innerHTML = html;
      setHTML(existing.querySelector('.chat-body'), tmp.querySelector('.chat-body').innerHTML);
    }
    cache.set(root, html);
    return;
  }
  if (existing && existing.dataset.sheet === ui.sheet && !root.classList.contains('closing')) {
    // Same sheet, new content: update the inside without replaying the entrance.
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    existing.innerHTML = tmp.querySelector('.sheet').innerHTML;
    [...existing.children].forEach((c) => { c.style.animation = 'none'; });
    cache.set(root, html);
  } else setHTML(root, html);
  tweenNumbers(root);
}

function levelButtons(act, current, seat) {
  return `<div class="seg levels" role="radiogroup" aria-label="Bot level">${BOT_LEVELS.map((lv) => `<button role="radio" aria-checked="${lv === current}" class="${lv === current ? 'on' : ''}" data-act="${act}" data-level="${lv}"${seat >= 0 ? ` data-seat="${seat}"` : ''}>${BOT_LEVEL_NAME[lv]}<small>${LEVEL_BLURB[lv]}</small></button>`).join('')}</div>`;
}

function seatMenuHTML(room, st) {
  const i = ui.seatMenu;
  if (i < 0 || i >= st.seats.length) return '';
  const uid = st.seats[i];
  const lobby = st.phase === 'lobby';
  const team = TEAM_NAMES[teamOf(i)];
  if (!uid) {
    if (!lobby) return '';
    return `<h2>Seat ${i + 1}, ${team}</h2>
      ${room.mySeat !== i ? `<div class="actions"><button class="btn wide" data-act="sit" data-seat="${i}">Sit here yourself</button></div>` : ''}
      <h3>Or add a bot</h3>${levelButtons('add-bot', '', i)}`;
  }
  if (!isBot(uid)) return '';
  return `<h2>${esc(st.names[i])}, ${team}</h2>
    <p class="fine" style="margin:0 0 12px">Choose how well this bot plays.${lobby ? '' : ' A new level takes effect from its next move.'}</p>
    ${levelButtons('set-bot', st.bots[uid], i)}
    ${lobby ? `<div class="actions"><button class="btn danger wide" data-act="kick" data-seat="${i}">Remove bot</button></div>` : ''}`;
}

function botsHTML(st) {
  const empty = st.seats.filter((u) => !u).length;
  const bots = st.seats.filter(isBot).length;
  return `<h2>Bots</h2>
    <p class="fine" style="margin:0 0 12px">Bots fill seats when you're short of players. They see only their own cards, and they play from your device, so keep Teri open during the game.</p>
    ${levelButtons('bot-level', ui.botLevel, -1)}
    <div class="actions">
      ${bots ? `<button class="btn" data-act="remove-bots">Remove ${bots === 1 ? 'the bot' : `all ${bots} bots`}</button>` : ''}
      <button class="btn primary${bots ? '' : ' wide'}" data-act="fill-bots" ${empty ? '' : 'disabled'}>${empty ? `Fill ${empty} empty seat${empty === 1 ? '' : 's'}` : 'No empty seats'}</button>
    </div>
    <p class="fine">To add a single bot, tap an empty seat on the table. Tap a bot to change its level.</p>`;
}

function chatLogHTML(room) {
  const recent = room.chat.slice(-12);
  if (!recent.length) return '<p class="empty">No messages yet.</p>';
  const st = room.state;
  return recent.map((m) => {
    const seat = st ? st.seats.indexOf(m.u) : -1;
    return `<li><b class="${seat >= 0 ? teamCls(teamOf(seat)) : ''}">${m.u === room.uid ? 'You' : esc(m.n)}</b> ${chatContent(m, { small: true })}</li>`;
  }).join('');
}

function chatHTML(room) {
  const allow = room.settings.allowCustomText;
  if (!allow && ui.chatTab === 'write') ui.chatTab = 'quick';
  const tabs = [['quick', 'Quick'], ['stickers', 'Stickers'], ...(allow ? [['write', 'Write']] : [])];
  const presets = ui.presets.length ? ui.presets : BUILTIN_PRESETS;
  let body = '';
  if (ui.chatTab === 'quick') {
    body = `<div class="say-chips">${presets.map((p) => `<button class="chip" data-act="say" data-text="${esc(p)}">${esc(p)}</button>`).join('')}</div>`;
  } else if (ui.chatTab === 'stickers') {
    body = ui.stickers.length
      ? `<div class="sticker-grid">${ui.stickers.map((s) => `<button data-act="sticker" data-id="${esc(s.id)}" aria-label="Send ${esc(s.name || 'sticker')}"><img src="${s.thumb || s.data}" alt="">${s.anim ? '<span class="anim-dot" aria-hidden="true"></span>' : ''}</button>`).join('')}</div>`
      : '<p class="empty">No stickers yet. The admin can add some.</p>';
  } else {
    body = `<form class="join-row chat-form" id="chat-form"><input id="chat-text" maxlength="80" placeholder="Say something" autocomplete="off" enterkeyhint="send" aria-label="Message"><button class="btn primary" type="submit">Send</button></form>`;
  }
  return `<h2>Chat</h2>
    <div class="seg tabs" role="tablist">${tabs.map(([id, label]) => `<button role="tab" aria-selected="${ui.chatTab === id}" class="${ui.chatTab === id ? 'on' : ''}" data-act="chat-tab" data-tab="${id}">${label}</button>`).join('')}</div>
    <div class="chat-body">${body}</div>
    <h3>Recent</h3>
    <ul class="chat-log">${chatLogHTML(room)}</ul>`;
}

function menuHTML(room, st) {
  const inGame = st && st.phase !== 'lobby';
  const style = THEMES.find((t) => t.id === ui.theme);
  return `<h2>Room ${room.code}</h2>
    <div class="menu-list">
      <button data-act="share">Share invite link</button>
      <button data-act="styles">Table style <span class="current">${style.name}</span></button>
      <button data-act="rules">How to play</button>
      ${inGame ? '<button data-act="scores">Scores by round</button>' : ''}
      ${inGame && st.lastTrick ? '<button data-act="last-trick">Last trick</button>' : ''}
      <button data-act="four-color" role="switch" aria-checked="${ui.fourColor}">Four-colour suits <span class="switch ${ui.fourColor ? 'on' : ''}"></span></button>
      ${room.isHost && inGame ? '<button data-act="end-game">End game for everyone</button>' : ''}
      <button data-act="leave" class="danger-text">Leave room</button>
    </div>
    <p class="fine">${room.isHost ? 'You are the host: the game runs through your device, so keep this screen open.' : `Host: ${esc((room.meta && room.meta.hostName) || 'unknown')}.`}</p><p class="fine">${modeNote()}</p>`;
}

function scoresHTML(room, st) {
  const hist = room.history || [];
  const ts = st.settings.targetScore;
  const bars = [0, 1].map((t) => `<div class="score-line ${teamCls(t)}"><span>${TEAM_NAMES[t]}</span><span class="bar"><i style="width:${Math.min(100, (st.scores[t] / ts) * 100)}%"></i></span><b>${st.scores[t]}</b></div>`).join('');
  const rows = hist.map((r) => `<tr>
      <td>${r.round}</td>
      <td>${r.bid ? `${r.bid.n}${sym(r.bid.suit)} ${TEAM_NAMES[teamOf(r.bid.seat)].slice(-1)}` : `13${sym(r.trump)}`}</td>
      <td>${r.tricksWon[0]}–${r.tricksWon[1]}</td>
      <td class="${teamCls(r.loseTeam)}">+${r.points} ${TEAM_NAMES[r.loseTeam].slice(-1)}${r.mult > 1 ? ' ×4' : ''}</td>
      <td>${r.scores[0]}–${r.scores[1]}</td>
    </tr>`).join('');
  const how = st.scoring === 'total'
    ? `One shared total: the points a team takes first cancel the other team's points, and the total sits with one team at a time. Whoever reaches ${ts} loses.`
    : `First team to ${ts} points loses.`;
  return `<h2>Scores</h2><p class="fine">${how}</p>${bars}
    ${hist.length ? `<table class="hist"><thead><tr><th>Round</th><th>Bid</th><th>Tricks A–B</th><th>Points</th><th>Score</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="empty">No rounds finished yet.</p>'}`;
}

function lastTrickHTML(st) {
  const lt = st.lastTrick;
  if (!lt) return '<h2>Last trick</h2><p class="empty">No tricks played yet this round.</p>';
  return `<h2>Trick ${lt.no}</h2><ul class="trick-list">${lt.plays.map((p) => `<li class="${p.seat === lt.winner ? 'won' : ''}">${cardHTML(p.card, { cls: 'mini' })}<span class="${teamCls(teamOf(p.seat))}">${esc(st.names[p.seat])}</span>${p.seat === lt.winner ? '<em>won</em>' : ''}</li>`).join('')}</ul>`;
}

function resultHTML(room, st) {
  const r = st.result;
  const over = st.phase === 'gameOver';
  const lose = r.loseTeam;
  const ts = st.settings.targetScore;
  const hostName = esc((room.meta && room.meta.hostName) || 'the host');
  const line = (t) => `<div class="res-team ${teamCls(t)}${t === r.winTeam ? ' win' : ''}">
      <span class="t-name">${TEAM_NAMES[t]}</span>
      <span>${r.tricksWon[t]} of ${r.targets[t]} tricks</span>
      <b>${t === lose ? `+${r.points}` : '+0'}</b></div>`;
  const challenge = r.mult > 1 ? `<p class="fine">${esc(st.names[r.challengeSeat])} challenged, so points were ×${r.mult}: ${r.targets[lose]} × ${r.mult} = ${r.points}.</p>` : '';
  const prev = r.prevScores || [0, 1].map((t) => (t === lose ? st.scores[t] - r.points : st.scores[t]));
  const bars = `<div>${[0, 1].map((t) => `<div class="score-line ${teamCls(t)}"><span>${TEAM_NAMES[t]}</span><span class="bar"><i style="width:${Math.min(100, (st.scores[t] / ts) * 100)}%"></i></span>${num(`res${t}-${r.round}`, st.scores[t], prev[t])}</div>`).join('')}</div>`;
  let total = '';
  if (r.scoring === 'total' && prev[r.winTeam] > 0) {
    const cancel = Math.min(r.points, prev[r.winTeam]);
    const holder = st.scores[0] > 0 ? 0 : st.scores[1] > 0 ? 1 : -1;
    total = `<p class="fine">Those ${r.points} cancel ${cancel} of ${TEAM_NAMES[r.winTeam]}'s ${prev[r.winTeam]}. ${holder < 0 ? 'The total is back to 0.' : `${TEAM_NAMES[holder]} now holds ${st.scores[holder]}.`}</p>`;
  }
  let next = '';
  if (!over && r.round === st.round) {
    const seat = nextFirstSeat(st.firstSeat, st.seats.length, st.scores);
    const lead = leadingTeam(st.scores);
    next = `<p class="fine">Next round, ${esc(st.names[seat])} gets the first card${lead >= 0 ? ` because ${TEAM_NAMES[lead]} is ahead` : ' because the scores are level'}.</p>`;
  }
  const actions = room.isHost
    ? over
      ? '<div class="actions"><button class="btn" data-act="to-lobby">Back to lobby</button><button class="btn primary" data-act="start">Play again</button></div>'
      : '<div class="actions"><button class="btn primary wide" data-act="next">Deal next round</button></div>'
    : `<p class="fine">Waiting for ${hostName} to ${over ? 'start a new game' : 'deal the next round'}.</p>`;
  return `<h2>${over ? `${TEAM_NAMES[r.winTeam]} wins the game` : `Round ${r.round}`}</h2>
    <p class="headline">${esc(resultHeadline(st, r))} ${TEAM_NAMES[lose]} takes ${r.points} point${r.points === 1 ? '' : 's'}.</p>
    <div>${line(0)}${line(1)}</div>${challenge}
    <h3>Total</h3>${bars}${total}
    ${over ? `<p class="fine">${TEAM_NAMES[lose]} reached ${ts}.</p>` : next}
    ${actions}`;
}

function rulesHTML() {
  return `<h2>How to play Teri</h2>
  <div class="rules">
    <h3>Teams and cards</h3>
    <p>Six or eight players sit in a circle, alternating between ${TEAM_NAMES[0]} and ${TEAM_NAMES[1]}. The pack uses only 8s up to Aces from one deck per player, trimmed so everyone gets 25 cards: with six players there are six of each A, K, Q, J and 10 per suit, five 9s, and two or three 8s.</p>
    <h3>Bidding</h3>
    <p>In the first round a random player gets the first card. After that it goes to the next player of the team that's ahead (the team with fewer points), counting round the table from last round's first player. If the scores are level, it moves one seat on.</p>
    <p>The player after the one who got the first card bids first. A bid is a number of tricks your team will win, plus the trump suit you want. Bids start at ${MIN_BID} and each new bid must be higher. You can pass and still bid later. Bidding ends once everyone else passes after the last bid.</p>
    <p>The bidding team must win its bid. The other team must win ${TARGET_SUM} minus the bid: against 15 they need 11.</p>
    <p>If nobody bids, the player who got the first card picks trump and the first team to win ${RACE_TARGET} tricks takes the round.</p>
    <h3>Playing</h3>
    <p>The winning bidder leads the first trick. Follow the suit that was led if you can. If you can't, you may play a trump or any other card. The highest trump wins the trick; if no trump was played, the highest card of the led suit wins. When identical cards are played, the later one wins. The winner leads the next trick.</p>
    <p>The round ends as soon as one team reaches its target. The other team adds its own target to its score.</p>
    <h3>Challenge</h3>
    <p>After the first card of the round is played, and before the second card, the team that did not set trump can challenge. Whoever loses the round then takes four times their target.</p>
    <h3>Sitting out</h3>
    <p>If any player is left holding only trumps, players with no trumps at all can't win another trick, so they watch the rest of the round.</p>
    <h3>Winning</h3>
    <p>Points are bad. The first team to reach 100 loses the game.</p>
    <p>Some tables use one shared total instead. It sits with one team at a time: if Team A holds 50 and Team B takes 40, Team A is left with 10. If the total reaches 100 while a team holds it, that team loses. The host's admin picks which way a room scores.</p>
  </div>`;
}

// ------------------------------------------------------------------ start

document.addEventListener('click', onClick);
document.addEventListener('input', onInput);
document.addEventListener('change', onChange);
document.addEventListener('keydown', onKey);
window.addEventListener('resize', () => ui.room && render());
window.__teri = ui; // handy for debugging in the browser console
window.__teriStyle = (id) => setTheme(id);
boot();
