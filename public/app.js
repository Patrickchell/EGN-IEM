(() => {
'use strict';

// ---- tiny helpers ---------------------------------------------------------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
const NS = 'http://www.w3.org/2000/svg';
function svg(d, size = 22, sw = 1.7) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', sw);
  s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.append(p);
  return s;
}
const GEAR = 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z';
const CHEV = 'M6 9l6 6 6-6';

// ---- state ---------------------------------------------------------------
const S = {
  ws: null, wsOk: false, status: { connected: false, box: null },
  hello: null, cat: new Map(), mixNames: {},
  mix: null, view: 'picker', layout: null, gains: {},
  edit: false, sel: new Set(), sheet: null, cfg: null,
  pin: ls.get('egn-iem-pin') || '',
};
const $app = document.getElementById('app');
let strips = [];          // live strip objects for patching
let dragging = null;

const uid = (() => { let n = 0; return () => `n${Date.now().toString(36)}${(n++).toString(36)}`; })();
const unityIdx = () => S.hello?.unityIdx ?? 98;
const maxIdx = () => S.hello?.ceilIdx ?? 117;
const gainOf = (ch) => S.gains[ch] || { idx: 0, mute: false };
const chName = (ch) => S.cat.get(ch)?.name || `Ch ${ch - 31}`;
const chTag = (ch) => S.cat.get(ch)?.tag || `Ch ${ch - 31}`;
const mixLabel = (n) => S.mixNames[n] || '';
function dbText(idx) {
  if (!idx) return '-∞';
  const d = S.hello?.taper?.[idx];
  if (d == null) return '-∞';
  return (d > 0 ? '+' : '') + d.toFixed(1);
}

// ---- websocket -------------------------------------------------------------
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  S.ws = ws;
  ws.onopen = () => { S.wsOk = true; if (S.mix) sub(); renderBar(); };
  ws.onclose = () => { S.wsOk = false; renderBar(); setTimeout(connect, 1500); };
  ws.onmessage = (e) => { try { onMsg(JSON.parse(e.data)); } catch {} };
}
const tx = (o) => S.ws && S.ws.readyState === 1 && S.ws.send(JSON.stringify(o));
const sub = () => tx({ t: 'sub', mix: S.mix });

function onMsg(m) {
  switch (m.t) {
    case 'hello': S.hello = m; S.cfg = m.config; break;
    case 'status': S.status = m; renderBar(); return;
    case 'catalogue':
      S.cat = new Map(m.list.map((c) => [c.ch, c]));
      if (S.view === 'mix') renderBody(); return;
    case 'mixNames':
      S.mixNames = m.names; renderBar();
      if (S.view === 'picker') render(); return;
    case 'config': S.cfg = m.config; if (S.hello) S.hello.ceilIdx = m.ceilIdx; return;
    case 'gains': if (m.mix === S.mix) { S.gains = m.gains; patchAll(); } return;
    case 'gain':
      if (m.mix !== S.mix) return;
      S.gains[m.ch] = { idx: m.idx, mute: m.mute };
      patchAll(); return;
    case 'layout':
      if (m.mix !== S.mix) return;
      if (JSON.stringify(m.layout) === JSON.stringify(S.layout)) return;
      S.layout = m.layout; S.sel.clear(); render(); return;
  }
}

// ---- navigation ------------------------------------------------------------
function pickMix(n) {
  S.mix = n; S.view = 'mix'; S.layout = null; S.gains = {}; S.edit = false; S.sel.clear();
  ls.set('egn-iem-mix', String(n));
  history.replaceState(null, '', `#${n}`);
  sub(); render();
}
function initialMix() {
  const fromHash = Number(location.hash.slice(1));
  if (fromHash >= 1 && fromHash <= 10) return fromHash;
  const saved = Number(ls.get('egn-iem-mix'));
  return saved >= 1 && saved <= 10 ? saved : null;
}
window.addEventListener('hashchange', () => { const n = Number(location.hash.slice(1)); if (n >= 1 && n <= 10 && n !== S.mix) pickMix(n); });

// ---- render ----------------------------------------------------------------
function render() {
  $app.replaceChildren();
  if (S.view === 'picker') { $app.append(pickerView()); }
  else { $app.append(h('div', { id: 'bar', class: 'bar' }), h('div', { id: 'body', style: 'flex:1;min-height:0;display:flex;flex-direction:column' })); renderBar(); renderBody(); }
  if (S.sheet) $app.append(S.sheet);
}

function connDot() {
  if (!S.wsOk) return ['bad', 'Offline'];
  if (!S.status.connected) return ['warn', 'No mixer'];
  return ['ok', S.status.box || 'Qu'];
}

function renderBar() {
  const bar = document.getElementById('bar');
  if (!bar || S.view !== 'mix') return;
  const pill = h('button', { class: 'pill', 'aria-label': 'Choose mix', onclick: () => { S.view = 'picker'; S.edit = false; render(); } },
    h('span', {}, `Mix ${S.mix}`), h('span', { class: 'nm' }, mixLabel(S.mix)), svg(CHEV, 12, 1.8));
  bar.replaceChildren(pill);
  if (S.edit) {
    bar.append(h('div', { class: 'grow' }), h('div', { class: 'sel-count' }, `${S.sel.size} selected`),
      h('button', { class: 'btn primary', onclick: () => { S.edit = false; S.sel.clear(); render(); } }, 'Done'));
  } else {
    const [cls, txt] = connDot();
    bar.append(h('div', { class: 'conn' }, h('span', { class: `dot ${cls}` }), txt), h('div', { class: 'grow' }),
      h('button', { class: 'btn', onclick: () => { S.edit = true; S.sel.clear(); render(); } }, 'Edit'),
      h('button', { class: 'icon', 'aria-label': 'Settings', onclick: openSettings }, svg(GEAR)));
  }
}

function pickerView() {
  const grid = h('div', { class: 'grid' });
  for (let n = 1; n <= 10; n++) {
    const mono = n <= 4, right = (n - 5) % 2 === 1, pair = 5 + Math.floor((n - 5) / 2) * 2;
    const nm = mixLabel(n);
    grid.append(h('button', { class: `card${n === S.mix ? ' cur' : ''}`, onclick: () => pickMix(n) },
      h('span', { class: 'top' }, h('span', { class: 'num' }, n), h('span', { class: 'chip' }, mono ? 'mono bus' : right ? 'R out' : 'L out')),
      h('span', { class: `cn${nm ? '' : ' none'}` }, nm || 'Not named yet'),
      h('span', { class: 'wh' }, mono ? `Mix ${n} output` : `Bus ${pair}-${pair + 1}, ${right ? 'right' : 'left'} output`)));
  }
  return h('div', { class: 'picker' },
    h('div', {}, h('div', { class: 'kick' }, 'EGN IEM'), h('h1', {}, 'Which mix are you on?'),
      h('p', {}, 'Every mix is a true mono mix of its own. Your choice is remembered on this phone.')),
    grid, h('div', { class: 'hint' }, 'Bookmark this page, or add it to your home screen, and it opens straight to your mix.'));
}

function renderBody() {
  const body = document.getElementById('body');
  if (!body) return;
  body.replaceChildren(); strips = [];
  if (!S.layout) { body.append(h('div', { class: 'loading' }, S.wsOk ? 'Loading…' : 'Connecting…')); return; }
  const L = S.layout;
  const items = L.items.filter((i) => S.edit || !i.hidden);
  const meItem = items.find((i) => i.id === L.me);
  const rest = items.filter((i) => i !== meItem);
  const mixEl = h('div', { class: `mix${meItem ? ' has-me' : ''}${S.edit ? ' edit' : ''}` });
  if (meItem) mixEl.append(buildStrip(meItem, true));
  const sc = h('div', { class: 'scroller' }, rest.map((i) => buildStrip(i, false)));
  mixEl.append(sc);
  if (!S.edit) mixEl.append(h('div', { class: 'fade' }));
  body.append(mixEl);
  if (S.edit) body.append(toolbar());
  patchAll();
}

// ---- strips ----------------------------------------------------------------
function itemLabel(it) { return it.label || chName(it.members[0]); }
function itemTag(it, me) {
  if (me && !S.edit) return 'me';
  return it.members.length > 1 ? `linked ×${it.members.length}` : chTag(it.members[0]);
}

function buildStrip(it, me) {
  const root = h('div', { class: `strip${me ? ' me' : ''}` });
  const o = { it, root, me };
  root.append(h('div', { class: 'tag' }, itemTag(it, me)), h('div', { class: 'name' }, itemLabel(it)));
  if (S.edit) {
    const badge = h('div', { class: 'badge' });
    const rail = h('div', { class: 'fader' }, h('div', { class: 'rail' }), (o.thumb = h('div', { class: 'thumb' })));
    root.append(rail, badge);
    o.badge = badge;
    root.addEventListener('click', () => { S.sel.has(it.id) ? S.sel.delete(it.id) : S.sel.add(it.id); patchAll(); renderBar(); updateToolbar(); });
  } else {
    o.fill = h('div', { class: 'fill' });
    o.thumb = h('div', { class: 'thumb' });
    o.unity = h('div', { class: 'unity' });
    o.fader = h('div', { class: 'fader', role: 'slider', 'aria-label': `${itemLabel(it)} level`, 'aria-valuemin': 0, 'aria-valuemax': 127, tabindex: 0 },
      h('div', { class: 'rail' }, o.fill), o.unity, o.thumb);
    o.db = h('div', { class: 'db' });
    o.mute = h('button', { class: 'mbtn', 'aria-label': `Mute ${itemLabel(it)}`, 'aria-pressed': 'false', onclick: () => toggleMute(o) }, 'M');
    root.append(o.fader, o.db, o.mute);
    wireFader(o);
  }
  strips.push(o);
  return root;
}

const posCss = (p) => `calc(18px + (100% - 36px) * ${p})`;
function patchStrip(o) {
  const it = o.it;
  if (S.edit) {
    const g = gainOf(it.members[0]);
    o.thumb.style.bottom = posCss(g.idx / 127);
    o.root.classList.toggle('selected', S.sel.has(it.id));
    o.root.classList.toggle('hidden-item', !!it.hidden);
    o.badge.textContent = it.hidden ? 'hidden' : S.sel.has(it.id) ? 'selected' : S.layout.me === it.id ? 'ME' : '';
    return;
  }
  const g = gainOf(it.members[0]);
  const muted = it.members.every((ch) => gainOf(ch).mute);
  const p = g.idx / 127;
  o.thumb.style.bottom = posCss(p);
  o.fill.style.height = `${p * 100}%`;
  o.unity.style.bottom = posCss(unityIdx() / 127);
  o.db.textContent = dbText(g.idx);
  o.root.classList.toggle('muted', muted);
  o.mute.setAttribute('aria-pressed', muted ? 'true' : 'false');
  o.fader.setAttribute('aria-valuenow', g.idx);
  o.fader.setAttribute('aria-valuetext', `${dbText(g.idx)} dB`);
}
function patchAll() { for (const o of strips) if (o !== dragging) patchStrip(o); if (dragging) patchStrip(dragging); }

const lastSent = new Map();
function sendLevel(o, idx, force) {
  const key = o.it.id, now = performance.now(), prev = lastSent.get(key) || { t: 0 };
  const go = () => { prev.timer = null; prev.t = performance.now(); lastSent.set(key, prev); tx({ t: 'set', mix: S.mix, chs: o.it.members, idx: prev.idx }); };
  prev.idx = idx; lastSent.set(key, prev);
  if (force || now - prev.t >= 30) { clearTimeout(prev.timer); go(); }
  else if (!prev.timer) prev.timer = setTimeout(go, 30 - (now - prev.t));
}
function setLocal(o, idx) { for (const ch of o.it.members) S.gains[ch] = { ...gainOf(ch), idx }; patchStrip(o); }

function wireFader(o) {
  const f = o.fader;
  let lastUp = 0, lastUpY = 0;
  const idxFromEvent = (e) => {
    const r = f.getBoundingClientRect(), span = r.height - 36;
    const p = 1 - (e.clientY - r.top - 18) / span;
    return Math.max(0, Math.min(maxIdx(), Math.round(Math.max(0, Math.min(1, p)) * 127)));
  };
  f.addEventListener('pointerdown', (e) => {
    f.setPointerCapture(e.pointerId); dragging = o;
    const now = performance.now();
    if (now - lastUp < 320 && Math.abs(e.clientY - lastUpY) < 30) { setLocal(o, unityIdx()); sendLevel(o, unityIdx(), true); lastUp = 0; return; }
    const i = idxFromEvent(e); setLocal(o, i); sendLevel(o, i);
  });
  f.addEventListener('pointermove', (e) => { if (dragging !== o) return; const i = idxFromEvent(e); setLocal(o, i); sendLevel(o, i); });
  const end = (e) => {
    if (dragging !== o) return;
    dragging = null; lastUp = performance.now(); lastUpY = e.clientY;
    sendLevel(o, gainOf(o.it.members[0]).idx, true);
  };
  f.addEventListener('pointerup', end); f.addEventListener('pointercancel', end);
  f.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 8 : 1; let i = gainOf(o.it.members[0]).idx;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') i += step; else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') i -= step; else return;
    e.preventDefault(); i = Math.max(0, Math.min(maxIdx(), i)); setLocal(o, i); sendLevel(o, i, true);
  });
}
function toggleMute(o) {
  const mute = !o.it.members.every((ch) => gainOf(ch).mute);
  for (const ch of o.it.members) S.gains[ch] = { ...gainOf(ch), mute };
  patchStrip(o);
  tx({ t: 'set', mix: S.mix, chs: o.it.members, mute });
}

// ---- edit toolbar & layout ops -----------------------------------------------
let tb = {};
function toolbar() {
  const b = (label, cls, fn) => h('button', { class: `btn ${cls || ''}`, onclick: fn }, label);
  tb = {
    earlier: b('◀ Earlier', '', () => move(-1)), later: b('Later ▶', '', () => move(1)), me: b('★ Me', 'me', setMe),
    link: b('Link', 'link', link), unlink: b('Unlink', '', unlink), rename: b('Rename', '', rename), hide: b('Hide', '', hide),
  };
  const el = h('div', { class: 'toolbar' },
    h('div', { class: 'row' }, tb.earlier, tb.later, tb.me), h('div', { class: 'row' }, tb.link, tb.unlink, tb.rename, tb.hide));
  queueMicrotask(updateToolbar);
  return el;
}
function updateToolbar() {
  if (!tb.me) return;
  const sel = selected(), n = sel.length;
  tb.earlier.disabled = tb.later.disabled = n === 0;
  tb.me.disabled = n !== 1;
  tb.link.disabled = n < 2;
  tb.unlink.disabled = !sel.some((i) => i.members.length > 1);
  tb.rename.disabled = n > 1;
  tb.rename.textContent = n === 0 ? 'Name mix' : 'Rename';
  tb.hide.disabled = n === 0;
  tb.hide.textContent = n && sel.every((i) => i.hidden) ? 'Show' : 'Hide';
}
const selected = () => (S.layout ? S.layout.items.filter((i) => S.sel.has(i.id)) : []);
let saveT;
function commit() {
  clearTimeout(saveT);
  saveT = setTimeout(() => fetch(`/api/layout/${S.mix}`, { method: 'PUT', body: JSON.stringify(S.layout) }).catch(() => {}), 300);
  renderBody(); renderBar();
}
function move(dir) {
  const a = S.layout.items, isSel = (i) => S.sel.has(i.id);
  if (dir < 0) { for (let i = 1; i < a.length; i++) if (isSel(a[i]) && !isSel(a[i - 1])) [a[i - 1], a[i]] = [a[i], a[i - 1]]; }
  else for (let i = a.length - 2; i >= 0; i--) if (isSel(a[i]) && !isSel(a[i + 1])) [a[i + 1], a[i]] = [a[i], a[i + 1]];
  commit();
}
function setMe() { const [it] = selected(); S.layout.me = S.layout.me === it.id ? null : it.id; if (it.hidden) it.hidden = false; commit(); }
function link() {
  const sel = selected(), first = sel[0];
  const merged = { id: uid(), label: first.label, hidden: false, members: sel.flatMap((i) => i.members) };
  const meWas = sel.some((i) => i.id === S.layout.me);
  const idx = S.layout.items.indexOf(first);
  S.layout.items = S.layout.items.filter((i) => !S.sel.has(i.id));
  S.layout.items.splice(Math.min(idx, S.layout.items.length), 0, merged);
  if (meWas) S.layout.me = merged.id;
  S.sel = new Set([merged.id]); commit();
}
function unlink() {
  const out = []; const next = new Set();
  for (const i of S.layout.items) {
    if (!S.sel.has(i.id) || i.members.length < 2) { out.push(i); continue; }
    i.members.forEach((m, k) => {
      const s = { id: uid(), label: '', hidden: i.hidden, members: [m] };
      out.push(s); next.add(s.id);
      if (k === 0 && S.layout.me === i.id) S.layout.me = s.id;
    });
  }
  S.layout.items = out; S.sel = next; commit();
}
async function rename() {
  const [it] = selected();
  if (it) { const v = await askText('Rename channel', it.label || chName(it.members[0]), 24); if (v == null) return; it.label = v === chName(it.members[0]) ? '' : v; }
  else { const v = await askText(`Name for Mix ${S.mix}`, S.layout.name, 24); if (v == null) return; S.layout.name = v; }
  commit();
}
function hide() {
  const sel = selected(), unhide = sel.every((i) => i.hidden);
  for (const i of sel) if (S.layout.me !== i.id) i.hidden = !unhide;
  commit();
}

// ---- sheets ------------------------------------------------------------------
function closeSheet() { S.sheet = null; document.querySelector('.scrim')?.remove(); }
function openSheet(content) {
  closeSheet();
  S.sheet = h('div', { class: 'scrim', onclick: (e) => { if (e.target === e.currentTarget) closeSheet(); } }, h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' }, content));
  $app.append(S.sheet);
  S.sheet.querySelector('input')?.focus();
}
function askText(title, value, max) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'text', maxlength: max, value: value || '', 'aria-label': title });
    const done = (v) => { closeSheet(); resolve(v); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(input.value.trim()); });
    openSheet([h('h2', {}, title), input,
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => done(input.value.trim()) }, 'Save'))]);
    input.select();
  });
}

async function openSettings() {
  let cfg = S.cfg;
  try { cfg = await (await fetch('/api/config')).json(); S.cfg = cfg; } catch {}
  if (!cfg) return;
  const msg = h('div', { class: 'msg', role: 'status' });
  const host = h('input', { type: 'text', inputmode: 'decimal', value: cfg.host || '', placeholder: '192.168.1.50', autocapitalize: 'off', 'aria-label': 'Mixer IP' });
  const ceil = h('input', { type: 'number', step: '0.5', min: '-10', max: '10', value: cfg.ceilingDb });
  const loss = h('input', { type: 'number', step: '0.1', min: '0', max: '6', value: cfg.centreLossDb });
  const pin = h('input', { type: 'password', value: S.pin, autocomplete: 'off', placeholder: 'Admin PIN' });
  const headers = () => ({ 'content-type': 'application/json', 'x-admin-pin': pin.value });
  const show = (t, err) => { msg.textContent = t; msg.className = `msg ${err ? 'err' : 'ok'}`; };
  const save = async () => {
    S.pin = pin.value; ls.set('egn-iem-pin', S.pin);
    const r = await fetch('/api/config', { method: 'PUT', headers: headers(),
      body: JSON.stringify({ host: host.value.trim(), ceilingDb: Number(ceil.value), centreLossDb: Number(loss.value) }) });
    r.ok ? show('Saved') : show(r.status === 403 ? 'Wrong or missing PIN' : 'Could not save', true);
  };
  const init = async () => {
    if (!confirm('Set the 7 mix bus master faders to 0 dB? Do this once, with the band silent.')) return;
    S.pin = pin.value; ls.set('egn-iem-pin', S.pin);
    const r = await fetch('/api/admin/init-buses', { method: 'POST', headers: headers() });
    r.ok ? show('Bus masters set to 0 dB') : show(r.status === 403 ? 'Wrong or missing PIN' : 'Mixer not connected', true);
  };
  const field = (label, input, help) => h('label', {}, label, input, help && h('span', { class: 'help' }, help));
  openSheet([h('h2', {}, 'Settings'),
    field('Mixer IP address', host, `Qu TCP port ${cfg.port}. Status: ${connDot()[1]}.`),
    field('Fader ceiling (dB)', ceil, 'Highest level any listener can reach.'),
    field('Pan-law loss at centre (dB)', loss, 'Calibrate on the desk: 3.0 is constant power. See the README.'),
    cfg.pinRequired ? field('Admin PIN', pin) : null, msg,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: save }, 'Save')),
    h('div', { class: 'row' }, h('button', { class: 'btn danger', onclick: init }, 'Set bus masters to 0 dB')),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: closeSheet }, 'Close'))]);
}

// ---- boot ----------------------------------------------------------------------
S.mix = initialMix();
S.view = S.mix ? 'mix' : 'picker';
render();
connect();
if (S.mix) history.replaceState(null, '', `#${S.mix}`);
})();
