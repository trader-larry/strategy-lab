// Watchlist sidebar: on every tab, like the Options Dashboard's. Your own lists (saved in settings.watchlists)
// plus tastytrade's public lists (Hourly Top Equities, IVR, default, A.I. Stocks, 52-week highs, fast movers). Click a symbol to load it into the tab you're on.
// Drag the sidebar's right edge to resize it (double-click resets); « hides it (Ctrl+B).
import * as data from './data.js';

export const PUBLIC_LISTS = ['Tasty Hourly Top Equities', 'tasty IVR', 'tasty default', 'A.I. Stocks', '52 Week Near High', 'tasty Fast Movers'];
export const publicId = (name) => 'tt:' + name;
export const isPublicId = (id) => typeof id === 'string' && id.startsWith('tt:');

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const parseSymbols = (t) => String(t || '').split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
const W_DEFAULT = 280, W_MIN = 220;
let prefW = W_DEFAULT;    // width you chose (last drag, or the default); reopening restores it
const FILTER_DEFAULT = { liq: 2, vol: 1000000, px: 5, mc: 2 };

let ctx = null;          // { state, save, onPick, toast, newId, onListsChanged }
let rows = [];           // quote rows of the list on screen
let rowsFor = null;      // list id the rows belong to
let picked = null;       // symbol last clicked (highlighted)
let sort = JSON.parse(localStorage.getItem('sl-sb-sort') || 'null') || { key: null, dir: 1 };
let timer = null, busy = false, gen = 0;

const settings = () => ctx.state.settings;
const ownLists = () => settings().watchlists;
const current = () => settings().sidebarList || ownLists()[0]?.id;
const filter = () => ({ ...FILTER_DEFAULT, ...(settings().wlFilter || {}) });

// The symbols of a tastytrade public list after the sidebar's filter (for the Scanner)
export async function publicSymbols(name) {
  const l = await data.publicWatchlist(name);
  const q = await data.watchlistQuotes(l.symbols);
  return applyFilter(q.rows).map((r) => r.symbol);
}
function applyFilter(list) {
  const f = filter();
  // symbols with no number for a field are kept rather than hidden
  return list.filter((r) => (r.liquidity == null || r.liquidity >= f.liq) && (r.volume == null || r.volume >= f.vol)
    && (r.last == null || r.last >= f.px) && (r.marketCap == null || r.marketCap >= f.mc * 1e9));
}

export function initSidebar(c) {
  ctx = c;
  // the header's height, for the sticky sidebar
  const setTop = () => document.documentElement.style.setProperty('--top-h', $('#top').offsetHeight + 'px');
  setTop(); window.addEventListener('resize', setTop);

  // width + collapsed state, remembered in this browser
  prefW = +localStorage.getItem('sl-sb-width') || W_DEFAULT;
  applyWidth(prefW);
  setCollapsed(localStorage.getItem('sl-sb-collapsed') === '1');
  $('#sb-close').onclick = () => setCollapsed(true);
  $('#sb-open').onclick = () => setCollapsed(false);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); setCollapsed(!$('#sidebar').classList.contains('collapsed')); }
  });
  initResize();

  $('#sb-list').onchange = (e) => { settings().sidebarList = e.target.value; ctx.save('settings'); picked = null; render(); refresh(); };
  $('#sb-new').onclick = () => openName('new');
  $('#sb-rename').onclick = () => openName('rename');
  $('#sb-name-ok').onclick = commitName;
  $('#sb-name').onkeydown = (e) => { if (e.key === 'Enter') commitName(); if (e.key === 'Escape') $('#sb-name-row').classList.add('hidden'); };
  $('#sb-add-ok').onclick = addSymbols;
  $('#sb-add').onkeydown = (e) => { if (e.key === 'Enter') addSymbols(); };
  $('#sb-del').onclick = deleteList;
  $('#sb-filt').onclick = () => {
    const row = $('#sb-filter'); row.classList.toggle('hidden');
    const f = filter(); $('#sb-f-liq').value = f.liq; $('#sb-f-vol').value = f.vol; $('#sb-f-px').value = f.px; $('#sb-f-mc').value = f.mc;
  };
  for (const id of ['#sb-f-liq', '#sb-f-vol', '#sb-f-px', '#sb-f-mc']) $(id).onchange = setFilter;
  $('.sb-table thead').onclick = (e) => {
    const th = e.target.closest('th'); if (!th) return;
    const k = th.dataset.k;
    sort = sort.key === k ? { key: k, dir: -sort.dir } : { key: k, dir: k === 'symbol' ? 1 : -1 };
    localStorage.setItem('sl-sb-sort', JSON.stringify(sort)); renderRows();
  };
  render(); refresh();
  // keep prices fresh while the window is on screen
  timer = setInterval(() => { if (!document.hidden && !$('#sidebar').classList.contains('collapsed')) refresh(true); }, 60000);
}

function setCollapsed(on) {
  $('#sidebar').classList.toggle('collapsed', on);
  document.body.classList.toggle('sb-collapsed', on);
  localStorage.setItem('sl-sb-collapsed', on ? '1' : '');
  if (!on) applyWidth(prefW);
  if (!on && rowsFor !== current()) refresh();
  window.dispatchEvent(new Event('resize'));   // charts re-fit
}
function applyWidth(w) {
  const max = Math.max(W_MIN, Math.round(window.innerWidth * 0.6));
  w = Math.max(W_MIN, Math.min(max, Math.round(w)));
  $('#sidebar').style.setProperty('--sb-w', w + 'px');
  return w;
}
function initResize() {
  const h = $('#sb-resizer'); let x0 = 0, w0 = 0, on = false;
  h.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    on = true; x0 = e.clientX; w0 = $('#sidebar').getBoundingClientRect().width;
    h.classList.add('dragging'); document.body.classList.add('sb-dragging'); e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => { if (on) applyWidth(w0 + e.clientX - x0); });
  window.addEventListener('mouseup', () => {
    if (!on) return; on = false;
    h.classList.remove('dragging'); document.body.classList.remove('sb-dragging');
    prefW = Math.round($('#sidebar').getBoundingClientRect().width);
    localStorage.setItem('sl-sb-width', prefW);
    window.dispatchEvent(new Event('resize'));
  });
  h.ondblclick = () => { prefW = W_DEFAULT; applyWidth(W_DEFAULT); localStorage.setItem('sl-sb-width', W_DEFAULT); window.dispatchEvent(new Event('resize')); };
  // Re-fit your chosen width to the window. Never measure the sidebar here: while collapsed it is only the
  // narrow rail, and measuring it then is what made it reopen at the minimum width.
  window.addEventListener('resize', () => applyWidth(prefW));
}

// Lists dropdown and buttons (call again when lists change elsewhere)
export function render() {
  if (!ctx) return;
  const cur = current();
  const valid = ownLists().some((w) => w.id === cur) || PUBLIC_LISTS.some((n) => publicId(n) === cur);
  if (!valid) settings().sidebarList = ownLists()[0]?.id;
  const id = current(), pub = isPublicId(id);
  $('#sb-list').innerHTML = `<optgroup label="Your lists">${ownLists().map((w) => `<option value="${esc(w.id)}">${esc(w.name)} (${w.symbols.length})</option>`).join('')}</optgroup>`
    + `<optgroup label="tastytrade">${PUBLIC_LISTS.map((n) => `<option value="${esc(publicId(n))}">${esc(n)}</option>`).join('')}</optgroup>`;
  $('#sb-list').value = id;
  $('#sb-add-row').classList.toggle('hidden', pub);
  $('#sb-rename').classList.toggle('hidden', pub);
  $('#sb-del').classList.toggle('hidden', pub || ownLists().length <= 1);
  $('#sb-filt').classList.toggle('hidden', !pub);
  if (!pub) $('#sb-filter').classList.add('hidden');
  const f = filter();
  $('#sb-filt').classList.toggle('on', pub && (f.liq > 0 || f.vol > 0 || f.px > 0 || f.mc > 0));
  if (rowsFor === id) renderRows();
}

// Fetch quotes for the list on screen. quiet = timed refresh (keeps the table as it is until new numbers arrive)
export async function refresh(quiet = false) {
  if (!ctx || busy && quiet) return;
  const id = current(), g = ++gen; busy = true;
  if (!quiet && rowsFor !== id) { rows = []; rowsFor = id; renderRows(); msg('Loading…'); }
  try {
    let symbols;
    if (isPublicId(id)) symbols = (await data.publicWatchlist(id.slice(3))).symbols;
    else symbols = ownLists().find((w) => w.id === id)?.symbols || [];
    const q = symbols.length ? await data.watchlistQuotes(symbols) : { rows: [] };
    if (g !== gen) return;
    rows = q.rows; rowsFor = id; renderRows(q.source);
  } catch (e) {
    if (g !== gen) return;
    if (!quiet) { rows = []; rowsFor = id; renderRows(); msg(e.message, true); }
  } finally { if (g === gen) busy = false; }
}

function shownRows() {
  let list = isPublicId(rowsFor) ? applyFilter(rows) : [...rows];
  if (sort.key) {
    const k = sort.key;
    list = [...list].sort((a, b) => {
      const x = a[k], y = b[k];
      if (x == null) return 1; if (y == null) return -1;
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sort.dir;
    });
  }
  return list;
}

function renderRows(source) {
  const own = rowsFor && !isPublicId(rowsFor);
  const list = shownRows();
  const n2 = (v) => (v == null ? '—' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const n1 = (v) => (v == null ? '—' : v.toFixed(1));
  // the hourly list ranks by 30-day IV in the dashboard; show IVX everywhere for one meaning
  $('#sb-rows').innerHTML = list.map((r) => {
    const c = r.changePct, cls = c == null ? '' : c > 0 ? 'up' : c < 0 ? 'down' : '';
    const tip = `${r.symbol}: ${ctx.pickHint()}` + (r.iv30 != null ? `\nIV30 ${r.iv30.toFixed(1)}%` : '') + (r.liquidity != null ? ` · liquidity ${'★'.repeat(r.liquidity)}` : '')
      + (r.volume != null ? ` · vol ${Math.round(r.volume).toLocaleString()}` : '');
    return `<tr data-s="${esc(r.symbol)}" class="${r.symbol === picked ? 'on' : ''}" title="${esc(tip)}"><td class="sb-sym">${esc(r.symbol)}${own ? `<span class="sb-x" title="Remove from this list">×</span>` : ''}</td>`
      + `<td class="num">${n2(r.last)}</td><td class="num ${cls}">${c == null ? '—' : (c > 0 ? '+' : '') + c.toFixed(2) + '%'}</td>`
      + `<td class="num">${n1(r.ivr)}</td><td class="num">${n1(r.ivx)}</td></tr>`;
  }).join('');
  for (const tr of $('#sb-rows').children) {
    tr.onclick = (e) => {
      const sym = tr.dataset.s;
      if (e.target.classList.contains('sb-x')) return removeSymbol(sym);
      picked = sym;
      for (const x of $('#sb-rows').children) x.classList.toggle('on', x === tr);
      ctx.onPick(sym, e.ctrlKey || e.metaKey || e.shiftKey);
    };
  }
  document.querySelectorAll('.sb-table th').forEach((th) => {
    const on = th.dataset.k === sort.key;
    th.classList.toggle('sorted', on); th.dataset.dir = on ? (sort.dir > 0 ? '▲' : '▼') : '';
  });
  const shown = list.length;
  if (!rowsFor) return;
  if (!rows.length) msg(own ? 'Add a symbol above to get started.' : 'This list is empty right now.');
  else if (!shown) msg('Every symbol is hidden by the filter. Click the funnel to loosen it.');
  else msg('');
  $('#sb-foot').textContent = (shown < rows.length ? `${shown} of ${rows.length} symbols (filtered)` : `${rows.length} symbols`)
    + (source === 'yahoo' ? ' · Yahoo prices (no IV without a tastytrade login)' : '') + ` · ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}
function msg(text, err) { const m = $('#sb-msg'); m.textContent = text; m.className = 'muted small' + (err ? ' err' : ''); m.style.display = text ? 'block' : 'none'; }

function setFilter() {
  settings().wlFilter = { liq: +$('#sb-f-liq').value || 0, vol: Math.max(0, +$('#sb-f-vol').value || 0), px: Math.max(0, +$('#sb-f-px').value || 0), mc: Math.max(0, +$('#sb-f-mc').value || 0) };
  ctx.save('settings'); render(); renderRows();
}

let nameMode = 'new';
function openName(mode) {
  nameMode = mode;
  const row = $('#sb-name-row'); row.classList.remove('hidden');
  const w = ownLists().find((x) => x.id === current());
  $('#sb-name').value = mode === 'rename' ? w?.name || '' : '';
  $('#sb-name').placeholder = mode === 'rename' ? 'New name' : 'New list name';
  $('#sb-name').focus(); $('#sb-name').select();
}
function commitName() {
  const name = $('#sb-name').value.trim(); if (!name) return;
  if (nameMode === 'rename') { const w = ownLists().find((x) => x.id === current()); if (w) w.name = name; }
  else { const w = { id: ctx.newId('w'), name, symbols: [] }; ownLists().push(w); settings().sidebarList = w.id; }
  $('#sb-name-row').classList.add('hidden');
  ctx.save('settings'); ctx.onListsChanged(); render(); refresh();
  if (nameMode === 'new') $('#sb-add').focus();
}
function addSymbols() {
  const w = ownLists().find((x) => x.id === current()); if (!w) return;
  const add = parseSymbols($('#sb-add').value).filter((s) => !w.symbols.includes(s));
  $('#sb-add').value = '';
  if (!add.length) return;
  w.symbols.push(...add); ctx.save('settings'); ctx.onListsChanged(); render(); refresh();
}
function removeSymbol(sym) {
  const w = ownLists().find((x) => x.id === current()); if (!w) return;
  w.symbols = w.symbols.filter((s) => s !== sym); rows = rows.filter((r) => r.symbol !== sym);
  ctx.save('settings'); ctx.onListsChanged(); render(); renderRows();
}
function deleteList(e) {
  const b = e.currentTarget, w = ownLists().find((x) => x.id === current());
  if (!w || ownLists().length <= 1) return;
  if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Delete?'; setTimeout(() => { delete b.dataset.armed; b.textContent = '🗑'; }, 3000); return; }
  delete b.dataset.armed; b.textContent = '🗑';
  settings().watchlists = ownLists().filter((x) => x !== w);
  settings().sidebarList = ownLists()[0].id;
  ctx.save('settings'); ctx.onListsChanged(); ctx.toast(`Deleted "${w.name}"`); render(); refresh();
}
