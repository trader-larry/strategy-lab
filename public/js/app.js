// Strategy Lab UI: Quick Ideas, Scanner, Strategies, Idea Tracker, Settings.
import * as data from './data.js';
import { TEMPLATES, QUICK, RANGE_MODE, newStrategy, defaultStrategies, defaultBuyWrite, defaultOptimizedBuyWrite, defaultShortPut, defaultConversion, defaultPfcs, BUY_WRITE_RULES, legsText, isLocked, shownBreakevens, priceText, deltaRange } from './strategies.js';
import { expiryTime } from './math.js';
import { openChart, setTrackHandler } from './chart.js';
import { initCalc } from './calc.js';
import { initNotes, render as renderNotes } from './notes.js';
import { initSidebar, render as renderSidebar, refresh as refreshSidebar, PUBLIC_LISTS, publicId, isPublicId, publicSymbols } from './sidebar.js';
import { initOverview, showOverview, loadSymbol as loadOverview, refreshIdeas as refreshOverviewIdeas } from './overview.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// P&L colour: green above $0, red below, plain when it shows as $0 (or no value)
const pnlCls = (v, d = 0) => (v == null || +v.toFixed(d) === 0 ? '' : v > 0 ? 'up' : 'down');
const money = (v, d = 0) => { if (v == null) return '—'; const r = +v.toFixed(d); return (r < 0 ? '-' : '') + '$' + Math.abs(r).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }); };
const pct = (v, d = 0) => (v == null || !isFinite(v) ? '—' : (v * 100).toFixed(d) + '%');
const px = (v) => (v == null || !isFinite(v) ? '—' : v.toFixed(2));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d) => { const [y, m, dd] = d.split('-').map(Number); return `${MON[m - 1]} ${dd}` + (y !== new Date().getFullYear() ? ` '${String(y).slice(2)}` : ''); };
const SRC_TEXT = { live: 'live bid/ask', theo: 'some legs theoretical', partial: 'some legs modeled', model: 'model price', manual: 'prices typed into the calculator' };

function toast(msg, ms = 2500) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), ms); }

// ---------- saved data ----------
const DEFAULT_SYMBOLS = ['SPY', 'QQQ', 'IWM', 'AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL', 'TSLA', 'AVGO', 'COST'];
const state = { strategies: [], ideas: [], notes: [], settings: { watchlists: [{ id: 'w1', name: 'Main', symbols: DEFAULT_SYMBOLS }], scanStrategy: 'all', scanSymbols: 'own', editList: 'w1' } };
const newId = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const lists = () => state.settings.watchlists;
const listById = (id) => lists().find((w) => w.id === id);
const parseSymbols = (t) => String(t || '').split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
// Symbols a strategy scans: its own custom symbols, or its watchlist (else the first list)
function strategySymbols(s) {
  if (s.watchlist === 'custom') return parseSymbols(s.symbols);
  return (listById(s.watchlist) || lists()[0])?.symbols || [];
}
const saveTimers = {};
async function load(name) { const r = await fetch('/api/store/' + name); return r.ok ? r.json() : null; }
function save(name, now = false) {
  clearTimeout(saveTimers[name]);
  const go = () => fetch('/api/store/' + name, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state[name]) })
    .then((r) => { if (!r.ok) throw new Error(r.status); }).catch((e) => toast('Could not save ' + name + ': ' + e.message));
  if (now) return go();
  saveTimers[name] = setTimeout(go, 400);
}

// ---------- tracking ideas ----------
const ideaKey = (i) => `${i.strategyId}|${i.symbol}|${i.expiry}|${legsText(i.legs)}`;
function trackIdea(it, auto = false) {
  const key = ideaKey(it);
  if (state.ideas.some((x) => x.status === 'open' && ideaKey(x) === key)) return false;
  state.ideas.push({
    id: 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), createdAt: new Date().toISOString(), auto,
    strategyId: it.strategyId, strategyName: it.strategyName, template: it.template, symbol: it.symbol, expiry: it.expiry, dteAtEntry: it.dte,
    multiplier: it.multiplier || 100,
    legs: it.legs.map((l) => ({ type: l.type, strike: l.strike, qty: l.qty, streamer: l.streamer, symbol: l.symbol, price: l.price, bid: l.bid, ask: l.ask, ...(l.delta != null ? { delta: l.delta } : {}) })),
    entry: { S: it.S, net: it.net, credit: it.credit, debit: it.debit, iv: it.iv, em: it.em, ivRank: it.ivRank, pop: it.pop, maxGain: it.maxGain, maxLoss: it.maxLoss, annual: it.annual, protection: it.protection, extrinsic: it.extrinsic,
      breakevens: it.breakevens, rr: it.rr, priceSource: it.priceSource, delta: it.delta ?? null, deltaSource: it.deltaSource ?? null },
    earnings: it.earnings, status: 'open', marks: [], result: null, notes: '',
  });
  save('ideas'); refreshOverviewIdeas();
  return true;
}

setTrackHandler((it) => trackIdea(it));
initCalc({ trackIdea: (it) => trackIdea(it) });

// ---------- status ----------
async function refreshStatus() {
  const s = await data.loadStatus().catch(() => ({ mode: 'free' }));
  const el = $('#status');
  el.className = 'pill ' + (s.mode === 'live' ? 'live' : 'free');
  el.textContent = s.mode === 'live' ? 'tastytrade data' : s.configured ? 'tastytrade login failed: free data' : 'Free data · model prices';
  el.title = s.error || (s.mode === 'live' ? 'Option chains, IV rank and bid/ask from tastytrade' : 'Add your tastytrade login under Settings for real option prices');
}

// ---------- tabs ----------
function showTab(name) {
  $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $$('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== 'tab-' + name));
  if (name === 'strategies') renderStrategies();
  if (name === 'tracker') renderTracker();
  if (name === 'overview') showOverview();
  if (name === 'scan') renderCriteria();
  if (name === 'notes') renderNotes();
  localStorage.setItem('sl-tab', name);
  window.dispatchEvent(new Event('resize'));
}
const currentTab = () => $('#tabs button.on')?.dataset.tab || 'quick';
$('#tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); };

// ---------- idea card ----------
function ideaCard(it, { title } = {}) {
  const t = TEMPLATES[it.template];
  const be = shownBreakevens(it).map((b) => b.toFixed(2)).join(' / ') || '—';
  const price = priceText(it, px), locked = isLocked(it);
  const el = document.createElement('div');
  el.className = 'idea';
  el.innerHTML = `
    <h4>${esc(title || t.name)} <span class="tag ${t.dir}">${t.dir}</span><span class="tag src ${it.priceSource}" title="${esc(SRC_TEXT[it.priceSource])}">${esc(it.priceSource)}</span></h4>
    <div class="stats">
      <div class="${it.maxLoss == null || it.maxLoss >= 0.5 ? 'loss' : ''}"><b>${it.maxLoss == null ? 'Uncapped' : Math.round(it.maxLoss).toLocaleString()}</b><span>Max Loss</span></div>
      <div class="gain"><b>${it.maxGain == null ? 'Uncapped' : Math.round(it.maxGain).toLocaleString()}</b><span>Max Gain</span></div>
      <div><b>${pct(it.pop)}</b><span>PoP</span></div>
    </div>
    <div class="foot">
      <span class="legs">${esc(legsText(it.legs))} · ${day(it.expiry)}</span>
      <span class="muted">${locked ? `${price} · profit locked at any price` : `${price} · breakeven ${be}`}</span>
      ${locked && it.rr != null ? `<span class="muted bw">Return ${pct(it.rr, 1)} (${pct(it.annual, 1)}/yr)</span>` : ''}
      ${!locked && it.protection != null ? `<span class="muted bw">${it.ifCalled != null ? 'If called' : 'Return on risk'} ${pct(it.ifCalled ?? it.rr, 1)} (${pct(it.annual, 1)}/yr) · protection ${pct(it.protection, 1)} · extrinsic ${px(it.extrinsic)}</span>` : ''}
      <button class="small track">Track idea</button>
    </div>`;
  el.onclick = (e) => { if (!e.target.closest('button')) openChart(it); };
  el.title = 'Click to see this trade on a chart';
  el.querySelector('.track').onclick = (e) => {
    const ok = trackIdea(it);
    e.target.textContent = ok ? 'Tracked ✓' : 'Already tracked'; e.target.disabled = true;
  };
  return el;
}

// ---------- Quick Ideas ----------
const quick = { symbol: null, date: null, dir: 'bullish', res: null };
async function loadQuick() {
  const sym = $('#q-symbol').value.trim().toUpperCase();
  if (!sym) return;
  $('#q-msg').textContent = `Loading ${sym}…`;
  try {
    if (sym !== quick.symbol) quick.date = null;
    const res = await data.quickIdeas(sym, quick.date, QUICK[quick.dir]);
    quick.symbol = sym; quick.date = res.expiry; quick.res = res;
    localStorage.setItem('sl-quick', sym);
    renderQuick(); $('#q-msg').textContent = '';
  } catch (e) { $('#q-msg').textContent = e.message; }
}
function renderQuick() {
  const r = quick.res; if (!r) return;
  $('#q-body').classList.remove('hidden');
  $('#q-sym').textContent = r.symbol;
  // Big number = the latest regular-session close (live during the session), change vs the session before.
  // Outside the session, the extended-hours price and its change from that close go on the line below.
  const se = r.session;
  const price = se ? se.close : r.S, ref = se ? se.prevClose : r.prevClose;
  const chg = (v, base) => { const c = v - base; return { c, cls: c >= 0 ? 'up' : 'down', txt: `${c >= 0 ? '+' : ''}${c.toFixed(2)} (${(c / base * 100).toFixed(2)}%)` }; };
  $('#q-last').textContent = price.toFixed(2);
  const ch = ref > 0 ? chg(price, ref) : null;
  $('#q-chg').className = ch?.cls || '';
  $('#q-chg').textContent = ch ? ch.txt + (se && !se.today ? ` ${day(se.date)}` : se ? ' Today' : '') : '';
  const ext = se?.ext ? chg(se.ext, se.close) : null;
  $('#q-ext').innerHTML = ext ? `${se.extLabel}: <b>${se.ext.toFixed(2)}</b> <span class="${ext.cls}">${ext.txt}</span>` : '';
  $('#q-src').textContent = `IV ${pct(r.iv, 1)} for ${day(r.expiry)}` + (r.ivRank != null ? ` · IV rank ${pct(r.ivRank)}` : '') +
    (r.chainSource === 'model' ? ' · model strikes and prices (no tastytrade login)' : '');
  const lo = r.S - r.em, hi = r.S + r.em;
  let earn = '';
  if (r.earnings?.date && r.earnings.date <= r.expiry) {
    const f = Math.max(0, Math.min(1, (expiryTime(r.earnings.date) - Date.now()) / (expiryTime(r.expiry) - Date.now())));
    earn = `<div class="earn" style="left:${(f * 100).toFixed(1)}%" title="Earnings ${esc(r.earnings.date)}${r.earnings.when ? ' ' + esc(r.earnings.when) : ''}${r.earnings.estimated ? ' (estimated)' : ''}">E</div>`;
  }
  $('#q-em').innerHTML = `<b>${day(r.expiry)} expected move</b> <span class="muted">±${r.em.toFixed(2)} (${pct(r.em / r.S, 1)})</span>
    <div class="em-bar"><div class="line"></div>
      <div class="tick" style="left:0"><b class="down">${lo.toFixed(2)}</b></div>
      <div class="tick" style="left:50%"><b>${r.S.toFixed(2)}</b></div>
      <div class="tick" style="left:100%"><b class="up">${hi.toFixed(2)}</b></div>
      <div class="dot" style="left:50%"></div>${earn}
    </div>
    <div class="muted small">Where the options market thinks ${esc(r.symbol)} will be by ${day(r.expiry)} (1 standard deviation).${r.earnings?.date ? ` Earnings ${day(r.earnings.date)}.` : ''}</div>`;
  $('#q-question').textContent = `Will ${r.symbol} move up, down, or sideways?`;
  $('#q-exp').innerHTML = r.expirations.slice(0, 40).map((e) => `<option value="${e.date}" ${e.date === r.expiry ? 'selected' : ''}>${day(e.date)} (${e.dte}d)</option>`).join('');
  $$('#q-dirs .dir').forEach((b) => b.classList.toggle('on', b.dataset.dir === quick.dir));
  const cards = $('#q-cards'); cards.innerHTML = '';
  for (const it of r.ideas) cards.append(ideaCard(it));
  if (!r.ideas.length) cards.innerHTML = '<p class="muted">Not enough strikes for these trades at this expiration.</p>';
}
$('#q-form').onsubmit = (e) => { e.preventDefault(); loadQuick(); };
$('#q-exp').onchange = (e) => { quick.date = e.target.value; loadQuick(); };
$('#q-dirs').onclick = (e) => { const b = e.target.closest('.dir'); if (!b) return; quick.dir = b.dataset.dir; $$('#q-dirs .dir').forEach((x) => x.classList.toggle('on', x === b)); loadQuick(); };

// ---------- Watchlist sidebar ----------
// lists were added, renamed or deleted in the sidebar: refresh the dropdowns that name them
function onListsChanged() {
  renderScanControls();
  if (currentTab() === 'strategies') renderStrategies();
}
// a symbol clicked in the sidebar goes to the tab on screen (tabs without a symbol box open it in Overview).
// On the Scanner, Ctrl/Shift+click also runs the scan.
const PICK_HINT = { scan: 'click to put it in the Scanner\'s one-symbol box · Ctrl+click to also run the scan', quick: 'click to load it in Quick Ideas',
  overview: 'click to view its overview', calc: 'click to load it in the calculator' };
function pickSymbol(sym, run) {
  const tab = currentTab();
  if (tab === 'scan') {
    state.settings.scanSymbols = 'one'; state.settings.scanOne = sym; save('settings');
    $('#scan-one').value = sym; renderScanControls();
    if (run) $('#scan-run').click(); else $('#scan-one').focus();
  } else if (tab === 'quick') { $('#q-symbol').value = sym; loadQuick(); }
  else if (tab === 'calc') {
    const conv = !$('#calc-conv')?.classList.contains('hidden') && $('#cv-ticker');
    const box = conv || $('#bw-ticker'), btn = conv ? $('#cv-load') : $('#bw-load');
    if (box) { box.value = sym; btn?.click(); }
  } else { showTab('overview'); loadOverview(sym); }
}

// ---------- Scanner ----------
let lastScan = null;
function renderScanControls() {
  const st = state.settings;
  $('#scan-strategy').innerHTML = `<option value="all">All enabled strategies</option>` +
    state.strategies.map((x) => `<option value="${x.id}" ${x.id === st.scanStrategy ? 'selected' : ''}>${esc(x.name)}${x.enabled ? '' : ' (off)'}</option>`).join('');
  if (!state.strategies.some((x) => x.id === st.scanStrategy)) st.scanStrategy = 'all';
  $('#scan-strategy').value = st.scanStrategy;
  $('#scan-symbols').innerHTML = `<option value="own">Each strategy's own watchlist</option><option value="one">One symbol…</option>` +
    lists().map((w) => `<option value="${w.id}">Watchlist: ${esc(w.name)} (${w.symbols.length})</option>`).join('') +
    PUBLIC_LISTS.map((n) => `<option value="${esc(publicId(n))}" title="The list as the watchlist shows it, after its filter">tastytrade: ${esc(n)}</option>`).join('');
  if (st.scanSymbols !== 'own' && st.scanSymbols !== 'one' && !listById(st.scanSymbols) && !PUBLIC_LISTS.some((n) => publicId(n) === st.scanSymbols)) st.scanSymbols = 'own';
  $('#scan-symbols').value = st.scanSymbols;
  $('#scan-one-l').classList.toggle('hidden', st.scanSymbols !== 'one');
  if (st.scanOne && !$('#scan-one').value) $('#scan-one').value = st.scanOne;
  renderCriteria();
}
$('#scan-strategy').onchange = (e) => { state.settings.scanStrategy = e.target.value; save('settings'); renderCriteria(); };
$('#scan-symbols').onchange = (e) => { state.settings.scanSymbols = e.target.value; save('settings'); renderScanControls(); if (e.target.value === 'one') $('#scan-one').focus(); };
$('#scan-one').oninput = (e) => { state.settings.scanOne = e.target.value.trim().toUpperCase(); save('settings'); };
$('#scan-one').onkeydown = (e) => { if (e.key === 'Enter') $('#scan-run').click(); };
$('#scan-fails').onchange = () => renderScan();
$('#scan-run').onclick = async () => {
  const st = state.settings;
  // A strategy picked by name runs even if it's turned off
  const strategies = st.scanStrategy === 'all' ? state.strategies.filter((x) => x.enabled) : state.strategies.filter((x) => x.id === st.scanStrategy);
  const one = parseSymbols($('#scan-one').value)[0];
  if (st.scanSymbols === 'one' && !one) { $('#scan-msg').textContent = 'Type a symbol to scan.'; return; }
  if (!strategies.length) { $('#scan-msg').textContent = 'No strategies are turned on. Turn some on in the Strategies tab, or pick one above.'; return; }
  const btn = $('#scan-run'); btn.disabled = true;
  const msg = $('#scan-msg');
  try {
    let pub = null;
    if (isPublicId(st.scanSymbols)) {
      msg.textContent = 'Loading the tastytrade list…';
      pub = await publicSymbols(st.scanSymbols.slice(3));
      if (!pub.length) throw new Error('the tastytrade list is empty after the watchlist filter');
    }
    const symbolsFor = st.scanSymbols === 'own' ? strategySymbols : st.scanSymbols === 'one' ? () => [one] : pub ? () => pub : () => listById(st.scanSymbols)?.symbols || [];
    const t0 = Date.now();
    lastScan = await data.scan(strategies, symbolsFor, (m) => { msg.textContent = m; });
    lastScan.at = new Date(); lastScan.strategies = strategies;
    let auto = 0;
    const byId = new Map(state.strategies.map((s) => [s.id, s]));
    for (const it of lastScan.ideas) if (!it.fails.length && byId.get(it.strategyId)?.autoTrack && trackIdea(it, true)) auto++;
    const pass = lastScan.ideas.filter((i) => !i.fails.length).length;
    msg.textContent = `${pass} ideas passed of ${lastScan.ideas.length} checked in ${((Date.now() - t0) / 1000).toFixed(1)}s` + (auto ? ` · ${auto} auto-tracked` : '');
    renderScan();
  } catch (e) { msg.textContent = 'Scan failed: ' + e.message; }
  btn.disabled = false;
};

// The strategy being scanned, read-only, above the results: its first rows show, "Show all criteria" opens the rest.
// With "All enabled strategies" picked, one line names the strategies that run.
function renderCriteria() {
  const box = $('#scan-criteria'); if (!box) return;
  const st = state.settings;
  box.innerHTML = '';
  if (st.scanStrategy === 'all') {
    const on = state.strategies.filter((x) => x.enabled);
    box.innerHTML = `<div class="card crit-all muted small">Scanning ${on.length} enabled strateg${on.length === 1 ? 'y' : 'ies'}: ${on.map((x) => `<b>${esc(x.name)}</b>`).join(', ') || 'none'}. Pick one strategy above to see its criteria here.</div>`;
    return;
  }
  const s = state.strategies.find((x) => x.id === st.scanStrategy); if (!s) return;
  const open = localStorage.getItem('sl-crit-open') === '1';
  const card = document.createElement('div'); card.className = 'card st ro' + (open ? '' : ' short');
  card.innerHTML = strategyCardHtml(s);
  const t = TEMPLATES[s.template];
  card.querySelector('.st-head').innerHTML = `<b>${esc(s.name)}</b><span class="tag ${t?.dir || ''}">${esc(t?.name || s.template)}</span>${s.enabled ? '' : '<span class="tag">off</span>'}
    <span class="muted small">Criteria for this scan (read-only)</span>
    <span class="acts"><button class="small ghost more-btn">${open ? 'Fewer criteria ▴' : 'Show all criteria ▾'}</button><button class="small edit-btn" title="Change these in the Strategies tab">Edit in Strategies →</button></span>`;
  // the first fieldset (expiration and strikes) is part of the first rows; later fieldsets and the full-width options are "more"
  let firstFs = true;
  for (const el of card.children) {
    if (el.tagName === 'FIELDSET') { if (firstFs) firstFs = false; else el.classList.add('more'); }
    else if (el.classList.contains('full')) el.classList.add('more');
  }
  card.querySelectorAll('input, select').forEach((el) => { el.disabled = true; });
  card.querySelector('.more-btn').onclick = () => { localStorage.setItem('sl-crit-open', open ? '' : '1'); renderCriteria(); };
  card.querySelector('.edit-btn').onclick = () => {
    collapsedSt.delete(s.id); saveCollapsed(); showTab('strategies');
    const el = document.querySelector(`#st-list .st[data-id="${CSS.escape(s.id)}"]`);
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.style.outline = '2px solid var(--accent)'; setTimeout(() => { el.style.outline = ''; }, 2000); }
  };
  box.append(card);
}
function renderScan() {
  if (!lastScan) return;
  const showFails = $('#scan-fails').checked;
  const box = $('#scan-results'); box.innerHTML = '';
  for (const s of lastScan.strategies) {
    const rows = lastScan.ideas.filter((i) => i.strategyId === s.id && (showFails || !i.fails.length))
      .sort((a, b) => (a.fails.length - b.fails.length) || (b.pop - a.pop));
    const t = TEMPLATES[s.template];
    const h = document.createElement('div'); h.className = 'group-h';
    const passN = lastScan.ideas.filter((i) => i.strategyId === s.id && !i.fails.length).length;
    h.innerHTML = `<h3 style="margin:0">${esc(s.name)}</h3><span class="tag ${t.dir}">${esc(t.name)}</span><span class="muted small">${passN} passed</span>`;
    box.append(h);
    if (!rows.length) { const p = document.createElement('p'); p.className = 'muted small'; p.textContent = 'No ideas met the filters.'; box.append(p); continue; }
    if (s.template === 'conversion') { renderConversion(box, s, rows); continue; }
    if (s.template === 'put_financed_call_spread' && s.strikeMode === 'pfcs') { renderRsb(box, s, rows); continue; }
    if (RANGE_MODE[s.template]) { renderRange(box, s, rows); continue; }
    const tbl = document.createElement('table');
    tbl.innerHTML = `<thead><tr><th>Symbol</th><th class="num">Price</th><th>Expiry</th><th>Legs</th><th class="num">Cr / Db</th><th class="num">Max loss</th><th class="num">Max gain</th>
      <th class="num">PoP</th><th class="num">R/R</th><th class="num" title="Return on the money at risk, per year">Ret/yr</th><th class="num">Breakeven</th><th class="num">IV</th><th class="num">IVR</th><th>Earnings</th><th>Data</th><th></th></tr></thead><tbody></tbody>`;
    const tb = tbl.querySelector('tbody');
    for (const it of rows) {
      const tr = document.createElement('tr'); tr._it = it; if (it.fails.length) tr.className = 'fail';
      const earnIn = it.earnings?.date && it.earnings.date <= it.expiry;
      tr.innerHTML = `<td><b>${esc(it.symbol)}</b></td><td class="num">${px(it.S)}</td><td>${day(it.expiry)} <span class="muted">${it.dte}d</span></td><td title="${it.legs.some((l) => l.delta != null) ? esc('Delta: ' + it.legs.filter((l) => l.delta != null).map((l) => `${l.strike}${l.type} ${Math.abs(l.delta).toFixed(2)}`).join(', ') + (it.deltaSource === 'model' ? ' (model)' : '')) : ''}">${esc(legsText(it.legs))}${it.delta != null ? ` <span class="muted small">Δ${Math.abs(it.delta).toFixed(2)}</span>` : ''}</td>
        <td class="num">${it.net < 0 ? px(-it.net) + ' cr' : px(it.net) + ' db'}</td><td class="num down">${it.maxLoss == null ? 'Uncapped' : money(it.maxLoss)}</td>
        <td class="num up">${it.maxGain == null ? 'Uncapped' : money(it.maxGain)}</td><td class="num"><b>${pct(it.pop)}</b></td><td class="num">${it.rr == null ? '—' : it.rr.toFixed(2)}</td><td class="num" title="${it.protection != null ? `Protection ${pct(it.protection, 1)} · extrinsic ${px(it.extrinsic)}` : ''}">${pct(it.annual, 1)}</td>
        <td class="num">${it.breakevens.map((b) => b.toFixed(2)).join(' / ')}</td><td class="num">${pct(it.iv)}</td><td class="num">${pct(it.ivRank)}</td>
        <td>${it.earnings?.date ? (earnIn ? '<b>' : '') + day(it.earnings.date) + (earnIn ? '</b>' : '') : ''}</td><td><span class="tag ${it.priceSource}" title="${esc(SRC_TEXT[it.priceSource])}">${it.priceSource}</span></td>
        <td>${it.fails.length ? `<span class="why">${esc(it.fails.join('; '))}</span>` : '<button class="small track">Track</button>'}</td>`;
      tr.classList.add('clickable'); tr.title = 'Click to see this trade on a chart';
      tr.onclick = (e) => { if (!e.target.closest('button')) openChart(it); };
      const b = tr.querySelector('.track');
      if (b) b.onclick = () => { b.textContent = trackIdea(it) ? 'Tracked ✓' : 'Already'; b.disabled = true; };
      tb.append(tr);
    }
    makeSortable(tbl, s.id, [(i) => i.symbol, (i) => i.S, (i) => i.expiry, (i) => legsText(i.legs), (i) => i.net, (i) => i.maxLoss ?? Infinity, (i) => i.maxGain ?? Infinity,
      (i) => i.pop, (i) => i.rr, (i) => i.annual, (i) => i.breakevens[0], (i) => i.iv, (i) => i.ivRank, (i) => i.earnings?.date, (i) => i.priceSource]);
    const wrap = document.createElement('div'); wrap.className = 'tbl-wrap'; wrap.append(tbl); box.append(wrap);
  }
  if (lastScan.skipped.length) {
    const d = document.createElement('details'); d.style.marginTop = '16px';
    const qw = lastScan.skipped.find((x) => x.strategy === 'Option quotes');
    if (qw) { const w = document.createElement('p'); w.className = 'small'; w.style.color = 'var(--warn)'; w.textContent = '⚠ ' + qw.why; box.prepend(w); }
    d.innerHTML = `<summary class="muted small">${lastScan.skipped.length} symbol/strategy pairs skipped</summary><ul class="small">${lastScan.skipped.map((s) => `<li>${esc(s.symbol)} · ${esc(s.strategy)}: ${esc(s.why)}</li>`).join('')}</ul>`;
    box.append(d);
  }
}

// The buy-write and short put tables: the Options Dashboard scanners' columns, best return per year first
function renderRange(box, s, rows) {
  const bw = s.template === 'buy_write';
  rows = [...rows].sort((a, b) => (a.fails.length - b.fails.length) || ((b.annual ?? -1) - (a.annual ?? -1)));
  const tbl = document.createElement('table');
  const n = (v, d = 0) => (v == null || isNaN(v) ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d }));
  const O = (i) => i.legs.find((l) => l.type !== 'S') || {};
  const away = (i) => (bw ? i.itmPct : i.otmPct) ?? (i.S - O(i).strike) / i.S;
  // the call's bid/ask spread over its extrinsic value (what the "Max spread % of extrinsic" filter checks)
  const sprExt = (i) => (i.spread == null || i.extrinsic == null ? null : i.extrinsic > 0 ? i.spread / i.extrinsic : Infinity);
  tbl.innerHTML = `<thead><tr><th>Symbol</th><th class="num">Stock</th><th class="num">Strike</th><th>Expiry</th><th class="num">DTE</th><th class="num">${bw ? '% ITM' : '% OTM'}</th>
    <th class="num" title="${bw ? 'Call' : 'Put'} price at the strategy's price mode">Premium</th><th class="num">Bid</th><th class="num">Ask</th><th class="num" title="Bid/ask spread as a share of the mid premium">Spread%</th>${bw ? '<th class="num" title="Bid/ask spread as a share of the call\'s extrinsic value (the part you keep). The Max spread % of extrinsic filter uses this.">Spr/Ext%</th>' : ''}
    <th class="num" title="${bw ? 'Return if called away, on the net cost' : 'Return on risk: premium ÷ (strike − premium), the money at risk if assigned'}">ROR%</th><th class="num" title="${bw ? 'Return if called away' : 'Return on risk'}, per year">Ann%</th>
    <th class="num" title="Downside protection: how far the stock can fall before a loss">DSP%</th><th class="num">Breakeven</th><th class="num">Delta</th>
    <th class="num">OI</th><th class="num">Vol</th><th>Earnings</th>${bw ? '<th>Depth</th>' : '<th class="num">IVR</th>'}<th>Data</th><th></th></tr></thead><tbody></tbody>`;
  const tb = tbl.querySelector('tbody');
  for (const it of rows) {
    const o = O(it), a = away(it);
    const earnIn = it.earnings?.date && it.earnings.date <= it.expiry;
    const tr = document.createElement('tr'); tr._it = it; if (it.fails.length) tr.className = 'fail';
    tr.innerHTML = `<td><b>${esc(it.symbol)}</b></td><td class="num">${px(it.S)}</td><td class="num">${n(o.strike, 2)}</td><td>${day(it.expiry)}</td><td class="num">${it.dte}</td>
      <td class="num">${pct(a, 1)}</td><td class="num">${px(o.price)}</td><td class="num">${o.bid == null ? '—' : px(o.bid)}</td><td class="num">${o.ask == null ? '—' : px(o.ask)}</td>
      <td class="num">${it.spreadPct == null ? '—' : pct(it.spreadPct, 1)}</td>${bw ? `<td class="num">${sprExt(it) == null ? "—" : isFinite(sprExt(it)) ? pct(sprExt(it), 0) : "∞"}</td>` : ''}<td class="num">${pct(it.rr, 2)}</td><td class="num"><b>${pct(it.annual, 1)}</b></td>
      <td class="num">${pct(it.protection, 1)}</td><td class="num">${it.breakevens.map((b) => b.toFixed(2)).join(' / ')}</td><td class="num">${it.delta == null ? '—' : Math.abs(Number(it.delta)).toFixed(2)}</td>
      <td class="num">${n(it.oi)}</td><td class="num">${n(it.volume)}</td>
      <td>${it.earnings?.date ? (earnIn ? '<b class="earn-in" title="Earnings before expiration">' : '<span>') + day(it.earnings.date) + (earnIn ? '</b>' : '</span>') : ''}</td>
      ${bw ? `<td>${a >= 0.10 ? '<span class="tag deep">Deep</span>' : ''}</td>` : `<td class="num">${pct(it.ivRank)}</td>`}<td><span class="tag ${it.priceSource}" title="${esc(SRC_TEXT[it.priceSource])}">${it.priceSource}</span></td>
      <td>${it.fails.length ? `<span class="why">${esc(it.fails.join('; '))}</span>` : '<button class="small track">Track</button>'}</td>`;
    tr.classList.add('clickable'); tr.title = 'Click to see this trade on a chart';
    tr.onclick = (e) => { if (!e.target.closest('button')) openChart(it); };
    const b = tr.querySelector('.track');
    if (b) b.onclick = () => { b.textContent = trackIdea(it) ? 'Tracked ✓' : 'Already'; b.disabled = true; };
    tb.append(tr);
  }
  makeSortable(tbl, s.id, [(i) => i.symbol, (i) => i.S, (i) => O(i).strike, (i) => i.expiry, (i) => i.dte, away, (i) => O(i).price, (i) => O(i).bid, (i) => O(i).ask,
    (i) => i.spreadPct, ...(bw ? [sprExt] : []), (i) => i.rr, (i) => i.annual, (i) => i.protection, (i) => i.breakevens[0], (i) => (i.delta == null ? null : Math.abs(i.delta)), (i) => i.oi, (i) => i.volume, (i) => i.earnings?.date,
    bw ? away : (i) => i.ivRank, (i) => i.priceSource]);
  const wrap = document.createElement('div'); wrap.className = 'tbl-wrap'; wrap.append(tbl); box.append(wrap);
}

// The conversion table: the Options Dashboard conversion scanner's columns, best return over risk-free first
function renderConversion(box, s, rows) {
  rows = [...rows].sort((a, b) => (a.fails.length - b.fails.length) || ((b.conv?.excess ?? -1e9) - (a.conv?.excess ?? -1e9)));
  const tbl = document.createElement('table');
  const n = (v, d = 0) => (v == null || isNaN(v) ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d }));
  const pp = (v) => (v == null || !isFinite(v) ? '—' : v.toFixed(2) + '%');
  const K = (i) => i.legs.find((l) => l.type === 'P')?.strike;
  const margin = s.funding === 'margin';
  tbl.innerHTML = `<thead><tr><th>Symbol</th><th class="num">Stock</th><th class="num" title="Strike of both the put you buy and the call you sell">Strike</th><th>Expiry</th><th class="num">DTE</th>
    <th class="num" title="Net cost per share: stock + put − call, at the strategy's price mode">Net debit</th>
    <th class="num" title="Locked profit per contract: (strike − net debit + dividend) × 100 − fees${margin ? ', less margin interest' : ''}">P/L $</th>
    <th class="num" title="Return for the period (${margin ? 'on buying power' : 'on the full cost'})">ROR%</th><th class="num" title="Annualized return (${margin ? 'margin, on buying power' : 'cash'})">Ann%</th>
    <th class="num" title="Annualized on the full net debit, paid in cash">Ann% cash</th><th class="num" title="Annualized on buying power (≈50% of the debit, Reg T estimate), after margin interest">Ann% BP</th>
    <th class="num" title="Ann% minus your risk-free rate (${s.rf ?? 0}%)">vs RF</th><th class="num" title="Bid/ask width of stock + put + call, per share">Spread $</th>
    <th title="Next ex-dividend date. Amber = before expiration (you collect it). EA = early assignment risk: the call's time value is under the dividend">Ex-div</th>
    <th class="num" title="Dividend per share counted in the P/L">Div $</th><th class="num" title="Open interest of the thinner leg">OI</th><th class="num" title="Volume today, put + call">Vol</th>
    <th>Earnings</th><th class="num">IVR</th><th>Data</th><th></th></tr></thead><tbody></tbody>`;
  const tb = tbl.querySelector('tbody');
  for (const it of rows) {
    const c = it.conv || {}, dv = it.dividend, divIn = dv?.exDate && dv.exDate < it.expiry;
    const earnIn = it.earnings?.date && it.earnings.date <= it.expiry;
    const put = it.legs.find((l) => l.type === 'P'), call = it.legs.find((l) => l.type === 'C');
    const tr = document.createElement('tr'); tr._it = it; if (it.fails.length) tr.className = 'fail';
    tr.innerHTML = `<td><b>${esc(it.symbol)}</b></td><td class="num">${px(it.S)}</td><td class="num">${n(K(it), 2)}</td><td>${day(it.expiry)}</td><td class="num">${it.dte}</td>
      <td class="num" title="Put ${px(put?.price)} · call ${px(call?.price)} · stock ${px(it.legs[0].price)}">${px(it.net)}</td>
      <td class="num ${c.profit > 0 ? 'up' : 'down'}" ${margin && c.interest ? `title="After ${money(c.interest, 2)} margin interest"` : ''}>${c.profit == null ? '—' : money(c.profit, 2)}</td>
      <td class="num">${pp(c.ror)}</td><td class="num"><b>${pp(c.ann)}</b></td><td class="num muted">${pp(c.annCash)}</td><td class="num muted">${pp(c.annBp)}</td>
      <td class="num ${c.excess > 0 ? 'up' : 'down'}">${pp(c.excess)}</td><td class="num muted">${it.spread == null ? '—' : px(it.spread)}</td>
      <td title="${dv ? `Ex-dividend ${dv.exDate}${dv.estimated ? ' (projected)' : ''}, $${px(dv.amount)}/share${divIn ? ' · before expiration: you collect it' : ''}${it.earlyRisk ? ' · EARLY ASSIGNMENT RISK: the call\'s time value is under the dividend' : ''}` : 'No upcoming dividend found'}">${dv ? `<span class="${divIn ? 'earn-in' : 'muted'}">${day(dv.exDate)}${dv.estimated ? '*' : ''}</span>` : '—'}${it.earlyRisk ? ' <span class="tag ea">EA</span>' : ''}</td>
      <td class="num ${c.div > 0 ? 'up' : 'muted'}">${c.div > 0 ? px(c.div) : '—'}</td><td class="num">${n(it.oi)}</td><td class="num">${n(it.volume)}</td>
      <td>${it.earnings?.date ? (earnIn ? '<b class="earn-in" title="Earnings before expiration">' : '<span>') + day(it.earnings.date) + (earnIn ? '</b>' : '</span>') : ''}</td>
      <td class="num">${pct(it.ivRank)}</td><td><span class="tag ${it.priceSource}" title="${esc(SRC_TEXT[it.priceSource])}">${it.priceSource}</span></td>
      <td>${it.fails.length ? `<span class="why">${esc(it.fails.join('; '))}</span>` : '<button class="small track">Track</button>'}</td>`;
    tr.classList.add('clickable'); tr.title = 'Click to see this trade on a chart';
    tr.onclick = (e) => { if (!e.target.closest('button')) openChart(it); };
    const b = tr.querySelector('.track');
    if (b) b.onclick = () => { b.textContent = trackIdea(it) ? 'Tracked ✓' : 'Already'; b.disabled = true; };
    tb.append(tr);
  }
  makeSortable(tbl, s.id, [(i) => i.symbol, (i) => i.S, K, (i) => i.expiry, (i) => i.dte, (i) => i.net, (i) => i.conv?.profit, (i) => i.conv?.ror, (i) => i.conv?.ann,
    (i) => i.conv?.annCash, (i) => i.conv?.annBp, (i) => i.conv?.excess, (i) => i.spread, (i) => i.dividend?.exDate, (i) => i.conv?.div, (i) => i.oi, (i) => i.volume,
    (i) => i.earnings?.date, (i) => i.ivRank, (i) => i.priceSource]);
  const wrap = document.createElement('div'); wrap.className = 'tbl-wrap'; wrap.append(tbl); box.append(wrap);
}

// RSB table: the stock screen, then the trade, best credit share (nearest the target) first
function renderRsb(box, s, rows) {
  const tgt = s.creditShare ?? 0.2, dist = (i) => (i.share == null ? 9 : Math.abs(i.share - tgt));
  rows = [...rows].sort((a, b) => (a.fails.length - b.fails.length) || (a.scr?.offHigh ?? 0) - (b.scr?.offHigh ?? 0));
  const tbl = document.createElement('table');
  const n = (v, d = 0) => (v == null || isNaN(v) ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d }));
  const sg = (v, d = 1, suf = '') => (v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : '') + v.toFixed(d) + suf);
  const bench = (s.benchmark || 'SPY').toUpperCase();
  tbl.innerHTML = `<thead><tr><th>Symbol</th><th class="num">Stock</th><th class="num" title="Last close vs the 52-week high">52w off high</th><th class="num" title="5-day % move (z = against every 5-day move over the year)">5D % (z)</th>
    <th class="num" title="5-day move minus ${bench}'s, in % points">vs ${esc(bench)}</th><th class="num" title="(last − 20-day EMA) ÷ 14-day ATR">ATR vs 20EMA</th><th title="Up today and back over the 5-day EMA within 2 sessions (a daily stand-in for an intraday turn)">Turn</th>
    <th>Expiry</th><th>Legs</th><th class="num">Cr / Db</th><th class="num" title="Credit as a share of the max profit (target ${(tgt * 100).toFixed(0)}%)">Cr % max</th><th class="num">Max gain</th>
    <th class="num">Breakeven</th><th class="num" title="52-week low">Support</th><th class="num" title="Close below this ends the idea: entry − ${s.killAtr ?? 2} ATR">Kill</th><th class="num">ATR</th><th>Earnings</th><th class="num" title="The long call's delta">Call Δ</th><th class="num" title="Thinnest leg's open interest">OI</th><th>Data</th><th></th></tr></thead><tbody></tbody>`;
  const tb = tbl.querySelector('tbody');
  for (const it of rows) {
    const c = it.scr || {}, put = it.legs.find((l) => l.type === 'P');
    const earnIn = it.earnings?.date && it.earnings.date <= it.expiry;
    const tr = document.createElement('tr'); tr._it = it; if (it.fails.length) tr.className = 'fail';
    tr.innerHTML = `<td><b>${esc(it.symbol)}</b></td><td class="num">${px(it.S)}</td><td class="num down">${sg(c.offHigh * 100, 1, '%')}</td>
      <td class="num ${c.chg5 > 0 ? 'up' : 'down'}">${sg(c.chg5 * 100, 1, '%')} <span class="muted">(z ${sg(c.z5, 1)})</span></td><td class="num">${sg(c.vsBench, 1)}</td>
      <td class="num">${sg(c.atrVsEma, 1)}</td><td>${c.turnedUp ? '<span class="tag up-tag">Turned up</span>' : '—'}</td>
      <td>${day(it.expiry)} <span class="muted">${it.dte}d</span></td><td>${esc(legsText(it.legs))}</td><td class="num">${it.net < 0 ? px(-it.net) + ' cr' : px(it.net) + ' db'}</td>
      <td class="num ${dist(it) <= 0.05 ? 'up' : ''}">${it.share == null ? '—' : pct(it.share, 0)}</td><td class="num up">${it.maxGain == null ? '—' : money(it.maxGain)}</td>
      <td class="num">${it.breakevens.map((b) => b.toFixed(2)).join(' / ')}</td>
      <td class="num ${put && c.low52 && put.strike <= c.low52 ? 'up' : ''}" title="${put && c.low52 ? (put.strike <= c.low52 ? 'puts at or under support' : 'puts over support') : ''}">${px(c.low52)}</td>
      <td class="num down">${px(it.kill)}</td><td class="num">${px(c.atr)}</td>
      <td>${it.earnings?.date ? (earnIn ? '<span class="muted" title="Earnings before expiration: normal for a LEAP">' : '<span>') + day(it.earnings.date) + '</span>' : ''}</td>
      <td class="num">${(() => { const d = it.legs.find((l) => l.type === 'C' && l.qty > 0)?.delta; return d == null || !isFinite(d) ? '—' : Math.abs(d).toFixed(2); })()}</td><td class="num">${n(it.oi)}</td><td><span class="tag ${it.priceSource}" title="${esc(SRC_TEXT[it.priceSource])}">${it.priceSource}</span></td>
      <td>${it.fails.length ? `<span class="why">${esc(it.fails.join('; '))}</span>` : '<button class="small track">Track</button>'}</td>`;
    tr.classList.add('clickable'); tr.title = 'Click to see this trade on a chart';
    tr.onclick = (e) => { if (!e.target.closest('button')) openChart(it); };
    const b = tr.querySelector('.track');
    if (b) b.onclick = () => { b.textContent = trackIdea(it) ? 'Tracked ✓' : 'Already'; b.disabled = true; };
    tb.append(tr);
  }
  makeSortable(tbl, s.id, [(i) => i.symbol, (i) => i.S, (i) => i.scr?.offHigh, (i) => i.scr?.chg5, (i) => i.scr?.vsBench, (i) => i.scr?.atrVsEma, (i) => (i.scr?.turnedUp ? 1 : 0),
    (i) => i.expiry, (i) => legsText(i.legs), (i) => i.net, (i) => i.share, (i) => i.maxGain, (i) => i.breakevens[0], (i) => i.scr?.low52, (i) => i.kill, (i) => i.scr?.atr,
    (i) => i.earnings?.date, (i) => { const d = i.legs.find((l) => l.type === 'C' && l.qty > 0)?.delta; return d == null ? null : Math.abs(d); }, (i) => i.oi, (i) => i.priceSource]);
  const wrap = document.createElement('div'); wrap.className = 'tbl-wrap'; wrap.append(tbl); box.append(wrap);
}

// Click a header to sort by it (again = reverse). Ideas that missed the filters stay at the bottom; blanks sort last.
// The choice is remembered per strategy.
const SORTS = JSON.parse(localStorage.getItem('sl-scan-sort') || '{}');
function makeSortable(tbl, key, getters) {
  const ths = [...tbl.querySelectorAll('thead th')];
  const apply = () => {
    const st = SORTS[key]; if (!st || !getters[st.col]) return;
    const g = getters[st.col], tb = tbl.querySelector('tbody');
    const rows = [...tb.children].sort((a, b) => {
      const fa = a._it.fails.length > 0, fb = b._it.fails.length > 0;
      if (fa !== fb) return fa ? 1 : -1;
      const va = g(a._it), vb = g(b._it), na = va == null || va === '' || Number.isNaN(va), nb = vb == null || vb === '' || Number.isNaN(vb);
      if (na || nb) return na === nb ? 0 : na ? 1 : -1;
      const c = typeof va === 'string' || typeof vb === 'string' ? String(va).localeCompare(String(vb)) : va - vb;
      return st.dir * c;
    });
    tb.append(...rows);
    ths.forEach((th, i) => th.dataset.sort = i === st.col ? (st.dir > 0 ? 'asc' : 'desc') : '');
  };
  ths.forEach((th, i) => {
    if (!getters[i]) return;
    th.classList.add('sortable'); th.title = (th.title ? th.title + ' · ' : '') + 'Click to sort';
    th.onclick = () => {
      const cur = SORTS[key];
      // first click: text columns A→Z, number columns high→low
      const v = [...tbl.querySelectorAll('tbody tr')].map((r) => getters[i](r._it)).find((x) => x != null);
      const first = typeof v === 'string' ? 1 : -1;
      SORTS[key] = cur && cur.col === i ? { col: i, dir: -cur.dir } : { col: i, dir: first };
      localStorage.setItem('sl-scan-sort', JSON.stringify(SORTS)); apply();
    };
  });
  apply();
}

// ---------- Strategies ----------
const PCT_FIELDS = new Set(['ivRankMin', 'ivRankMax', 'minPop', 'minAnnual', 'maxAnnual', 'minProtection', 'creditShare', 'maxSpreadExtr']);
function field(s, key, label, type = 'number', extra = '') {
  let v = s[key];
  if (PCT_FIELDS.has(key) && v != null) v = +(v * 100).toFixed(2);
  return `<label>${label}<input type="${type}" data-k="${key}" value="${v ?? ''}" ${extra}></label>`;
}
const isRangeMode = (s) => !!RANGE_MODE[s.template] && s.strikeMode === RANGE_MODE[s.template];
// Collapsed strategy cards (remembered in this browser)
const collapsedSt = new Set(JSON.parse(localStorage.getItem('sl-st-collapsed') || '[]'));
const saveCollapsed = () => localStorage.setItem('sl-st-collapsed', JSON.stringify([...collapsedSt]));
function stSummary(s) {
  const t = TEMPLATES[s.template];
  const wl = s.watchlist === 'custom' ? 'custom symbols' : (listById(s.watchlist) || lists()[0])?.name || '';
  const strikes = s.template === 'put_financed_call_spread' && s.strikeMode === 'pfcs' ? `${s.offHighMin ?? 0}-${s.offHighMax ?? 100}% off high${s.requireTurnUp !== false ? ', turned up' : ''} · credit ≈${Math.round((s.creditShare ?? 0.2) * 100)}% of max`
    : isRangeMode(s) && s.template === 'conversion' ? `strikes ±${s.convPct ?? 15}%${s.itmOnly !== false ? ', ITM only' : ''} · ${s.funding === 'margin' ? 'margin' : 'cash'}`
    : isRangeMode(s) ? (s.template === 'buy_write' ? `${s.itmMin ?? 10}-${s.itmMax ?? 30}% ITM${s.minDelta != null || s.maxDelta != null ? `, Δ ${s.minDelta ?? 0}-${s.maxDelta ?? 1}` : ''}` : `${s.otmMin ?? 10}-${s.otmMax ?? 30}% OTM`)
    : s.strikeMode === 'pct' ? `${s.strikePct}% from price` : s.strikeMode === 'delta' ? `${deltaRange(s).lo.toFixed(2)}-${deltaRange(s).hi.toFixed(2)} delta` : `${s.emMult}× EM`;
  return `${esc(t?.name || s.template)} · ${esc(wl)} · ${s.dteMin}-${s.dteMax} DTE · ${strikes}${s.enabled ? '' : ' · off'}`;
}
// The strategy card's fields (also shown read-only above the Scanner's results)
function strategyCardHtml(s) {
  return `
      <div class="st-head"><button class="small ghost fold" title="Collapse / expand">${collapsedSt.has(s.id) ? '▸' : '▾'}</button><input type="checkbox" data-k="enabled" ${s.enabled ? 'checked' : ''} title="Include in scans">
        <input type="text" data-k="name" value="${esc(s.name)}">
        <button class="small ghost dup" title="Duplicate">⧉</button><button class="small ghost del" title="Delete">✕</button></div>
      <div class="st-sum muted small">${stSummary(s)}</div>
      <label class="two">Trade<select data-k="template">${Object.entries(TEMPLATES).map(([id, t]) => `<option value="${id}" ${id === s.template ? 'selected' : ''}>${esc(t.name)} (${t.dir})</option>`).join('')}</select></label>
      <label>Price at<select data-k="fill">${[['mid', 'Mid'], ['natural', 'Natural'], ...(RANGE_MODE[s.template] && s.template !== 'conversion' ? [['bid', 'Bid'], ['last', 'Last']] : [])].map(([v, t]) => `<option value="${v}" ${s.fill === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Watchlist<select data-k="watchlist">${lists().map((w) => `<option value="${w.id}" ${w.id === (listById(s.watchlist) ? s.watchlist : lists()[0]?.id) ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}<option value="custom" ${s.watchlist === 'custom' ? 'selected' : ''}>Custom symbols…</option></select></label>
      <label class="two ${s.watchlist === 'custom' ? '' : 'hidden'}">Custom symbols<input type="text" data-k="symbols" value="${esc(s.symbols)}" placeholder="e.g. SPY QQQ IWM"></label>
      <fieldset><legend>Expiration and strikes</legend>
        ${field(s, 'dteMin', 'Min DTE')}${field(s, 'dteMax', 'Max DTE')}${field(s, 'dteTarget', 'Target DTE')}
        <label>Short strike by<select data-k="strikeMode">${[['em', 'Expected move'], ['pct', '% from price'], ...(s.template === 'conversion' ? [] : [['delta', 'Delta']]), ...(s.template === 'buy_write' ? [['itm', '% in the money range']] : s.template === 'short_put' ? [['otm', '% out of the money range']] : s.template === 'conversion' ? [['conv', 'Every strike within ±% of price']] : s.template === 'put_financed_call_spread' ? [['pfcs', 'RSB screen + rules']] : [])].map(([v, t]) => `<option value="${v}" ${(s.strikeMode || 'em') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        ${s.template === 'put_financed_call_spread' && s.strikeMode === 'pfcs' ? `<label>Short call at<select data-k="shortCallAt">${[['high52', '52-week high'], ['high3m', '3-month high']].map(([v, t]) => `<option value="${v}" ${(s.shortCallAt || 'high52') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`
            + field(s, 'creditShare', 'Target credit % of max', 'number', 'step="1" min="0"')
            + `<label class="check" title="Only put strikes at or under the 52-week low"><input type="checkbox" data-k="putsAtSupport" ${s.putsAtSupport ? 'checked' : ''}> Puts at support</label>`
          : isRangeMode(s) && s.template === 'conversion' ? field(s, 'convPct', 'Strike ±% of price', 'number', 'step="1" min="1"')
            + `<label class="check" title="Only strikes at or below the stock price (the call you sell is in the money)"><input type="checkbox" data-k="itmOnly" ${s.itmOnly !== false ? 'checked' : ''}> ITM only</label>`
          : isRangeMode(s) && s.template === 'buy_write' ? field(s, 'itmMin', 'Min % ITM', 'number', 'step="1" min="0"') + field(s, 'itmMax', 'Max % ITM', 'number', 'step="1" min="0"')
          : isRangeMode(s) ? field(s, 'otmMin', 'Min % OTM', 'number', 'step="1" min="0"') + field(s, 'otmMax', 'Max % OTM', 'number', 'step="1" min="0"')
          : s.strikeMode === 'pct' ? field(s, 'strikePct', '% from price', 'number', 'step="0.5" min="0"')
          : s.strikeMode === 'delta' ? (() => { const r = deltaRange(s), tip = s.template === 'buy_write' ? 'The short call\'s delta, e.g. 0.70-0.90 for deep in-the-money calls' : 'The short option\'s delta, without the sign (0.20-0.30 = 20- to 30-delta puts or calls)';
              return field({ ...s, deltaMin: r.lo }, 'deltaMin', 'Min delta', 'number', `step="0.01" min="0" max="1" title="${tip}"`) + field({ ...s, deltaMax: r.hi }, 'deltaMax', 'Max delta', 'number', `step="0.01" min="0" max="1" title="${tip}. One idea for each strike in the range."`); })()
          : field(s, 'emMult', 'Short strike × EM', 'number', 'step="0.05" min="0.1"')}
        ${TEMPLATES[s.template]?.legs.some((l) => l[2].includes('wing')) ? field(s, 'wing', 'Wing (strikes)', 'number', 'step="1" min="1"') : ''}
        <label>Earnings<select data-k="earnings">${[['any', 'Any'], ['avoid', 'Avoid before expiry'], ['only', 'Only with earnings']].map(([v, t]) => `<option value="${v}" ${s.earnings === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      </fieldset>
      <fieldset><legend>Filters (blank = no filter)</legend>
        ${s.template === 'put_financed_call_spread' && s.strikeMode === 'pfcs'
          ? field(s, 'deltaMin', 'Min delta', 'number', 'step="0.01" min="0" max="1" title="The long call\'s delta: the scan buys the call whose delta is nearest the middle of the range instead of the at-the-money call (live from tastytrade, else the model). Blank = at the money."') + field(s, 'deltaMax', 'Max delta', 'number', 'step="0.01" min="0" max="1" title="The long call\'s delta: the scan buys the call whose delta is nearest the middle of the range instead of the at-the-money call (live from tastytrade, else the model). Blank = at the money."')
          : field(s, 'ivRankMin', 'IV rank min %') + field(s, 'ivRankMax', 'IV rank max %')}${field(s, 'minPop', 'Min PoP %')}
        ${field(s, 'minCredit', 'Min credit $', 'number', 'step="0.05"')}${field(s, 'maxDebit', 'Max debit $', 'number', 'step="0.05"')}${field(s, 'maxLoss', 'Max loss $')}
        ${field(s, 'minRR', 'Min reward/risk', 'number', 'step="0.05"')}${field(s, 'minAnnual', 'Min return/yr %', 'number', 'step="0.5"')}
        ${RANGE_MODE[s.template] ? (s.template === 'conversion' ? '' : field(s, 'minProtection', 'Min protection %', 'number', 'step="0.5"') + field(s, 'minExtrinsic', 'Min extrinsic $', 'number', 'step="0.05"'))
          + field(s, 'minOI', 'Min open interest', 'number', 'step="1" min="0"') + field(s, 'minVol', 'Min volume', 'number', 'step="1" min="0"')
          + (s.template === 'short_put' ? field(s, 'maxDelta', 'Max |delta|', 'number', 'step="0.05" min="0" max="1"') : '')
          + (s.template === 'buy_write' && isRangeMode(s) ? field(s, 'minDelta', 'Min delta', 'number', 'step="0.01" min="0" max="1" title="The short call\'s delta (live from tastytrade, else the model)"')
            + field(s, 'maxDelta', 'Max delta', 'number', 'step="0.01" min="0" max="1" title="The short call\'s delta (live from tastytrade, else the model)"')
            + field(s, 'maxAnnual', 'Max return/yr %', 'number', 'step="0.5" title="Very high yields usually mean extra risk"')
            + field(s, 'maxSpreadExtr', 'Max spread % of extrinsic', 'number', 'step="1" min="0" title="The call\'s bid/ask spread as a share of its extrinsic value (live quotes only)"') : '') : ''}
        ${field(s, 'minPrice', 'Min stock price $', 'number', 'step="1" min="0"')}
        <label class="check" title="Skip 2x / 3x leveraged and inverse ETFs (TQQQ, SOXL, TSLL, …)"><input type="checkbox" data-k="skipLeveraged" ${s.skipLeveraged ? 'checked' : ''}> Skip leveraged ETFs</label>
      </fieldset>
      ${s.template === 'put_financed_call_spread' && s.strikeMode === 'pfcs' ? `<fieldset><legend>Stock screen</legend>
        ${field(s, 'offHighMin', 'Min % off 52w high', 'number', 'step="0.5"')}${field(s, 'offHighMax', 'Max % off 52w high', 'number', 'step="0.5"')}${field(s, 'min5d', 'Min 5-day %', 'number', 'step="0.5"')}
        ${field(s, 'atrEmaMin', 'Min ATR vs 20 EMA', 'number', 'step="0.1"')}${field(s, 'atrEmaMax', 'Max ATR vs 20 EMA', 'number', 'step="0.1"')}${field(s, 'killAtr', 'Kill: ATRs under entry', 'number', 'step="0.1" min="0"')}
        ${field(s, 'benchmark', 'Compare 5D with', 'text')}${field(s, 'vsBenchMin', 'Min 5D vs it (pts)', 'number', 'step="0.5"')}
        <label class="check" title="Up today and back over the 5-day EMA within 2 sessions"><input type="checkbox" data-k="requireTurnUp" ${s.requireTurnUp !== false ? 'checked' : ''}> Turned up</label>
      </fieldset>` : ''}
      ${s.template === 'conversion' ? `<fieldset><legend>Conversion</legend>
        <label title="Cash: you pay the full net debit. Margin: ~50% of the debit is yours (Reg T estimate), the rest borrowed at your margin rate.">Funding<select data-k="funding">${[['cash', 'Cash'], ['margin', 'Margin']].map(([v, t]) => `<option value="${v}" ${(s.funding || 'cash') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        ${field(s, 'rf', 'Risk-free %', 'number', 'step="0.1" min="0" title="Your hurdle: money market / T-bill yield"')}${field(s, 'marginRate', 'Margin rate %', 'number', 'step="0.25" min="0"')}
        ${field(s, 'fees', 'Fees $ / conversion', 'number', 'step="0.5" min="0"')}${field(s, 'minExcess', 'Min vs risk-free (pts)', 'number', 'step="0.5"')}
        <label class="check" title="Add the dividend to the profit when the ex-dividend date falls before expiration"><input type="checkbox" data-k="inclDiv" ${s.inclDiv !== false ? 'checked' : ''}> Include dividends</label>
      </fieldset>` : ''}
      ${isRangeMode(s) ? `<label class="check full"><input type="checkbox" data-k="listAll" ${s.listAll !== false ? 'checked' : ''}> List every strike and expiration that qualifies (off = only the best per symbol)</label>` : ''}
      <label class="check full"><input type="checkbox" data-k="autoTrack" ${s.autoTrack ? 'checked' : ''}> Track every idea that passes, automatically, when a scan runs</label>
      <label class="full">Notes<input type="text" data-k="notes" value="${esc(s.notes)}"></label>`;
}
function renderStrategies() {
  const list = $('#st-list'); list.innerHTML = '';
  if (!state.strategies.length) list.innerHTML = '<p class="muted">No strategies yet.</p>';
  for (const s of state.strategies) {
    const card = document.createElement('div'); card.className = 'card st' + (collapsedSt.has(s.id) ? ' collapsed' : ''); card.dataset.id = s.id;
    card.innerHTML = strategyCardHtml(s);
    card.oninput = card.onchange = (e) => {
      const k = e.target.dataset.k; if (!k) return;
      let v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      if (e.target.type === 'number') { v = v === '' ? null : Number(v); if (PCT_FIELDS.has(k) && v != null) v /= 100; }
      s[k] = v; save('strategies');
      if (k === 'watchlist' || k === 'strikeMode' || k === 'template') renderStrategies();
      if (k === 'name' || k === 'enabled') renderScanControls();
    };
    card.querySelector('.fold').onclick = () => {
      const on = !collapsedSt.has(s.id);
      if (on) collapsedSt.add(s.id); else collapsedSt.delete(s.id);
      saveCollapsed(); card.classList.toggle('collapsed', on); card.querySelector('.fold').textContent = on ? '▸' : '▾';
      card.querySelector('.st-sum').innerHTML = stSummary(s);
    };
    card.querySelector('.del').onclick = () => { if (!confirmInline(card)) return; state.strategies = state.strategies.filter((x) => x !== s); save('strategies'); renderStrategies(); renderScanControls(); };
    card.querySelector('.dup').onclick = () => { const c = { ...s, id: newId('s'), name: s.name + ' (copy)' }; state.strategies.splice(state.strategies.indexOf(s) + 1, 0, c); save('strategies'); renderStrategies(); renderScanControls(); };
    list.append(card);
  }
}
// Delete needs a second click (no browser dialogs)
function confirmInline(card) {
  const b = card.querySelector('.del');
  if (b.dataset.armed) return true;
  b.dataset.armed = '1'; b.textContent = 'Delete?'; setTimeout(() => { delete b.dataset.armed; b.textContent = '✕'; }, 3000);
  return false;
}
$('#st-add').onclick = () => { state.strategies.unshift(newStrategy({ watchlist: lists()[0]?.id })); save('strategies'); renderStrategies(); renderScanControls(); };
$('#st-reset').onclick = () => {
  const have = new Set(state.strategies.map((s) => s.id));
  const add = defaultStrategies().filter((s) => !have.has(s.id));
  state.strategies.push(...add); save('strategies'); renderStrategies(); renderScanControls(); toast(add.length ? `Added ${add.length} starter strategies` : 'The starter strategies are already here');
};
$('#st-fold-all').onclick = () => { state.strategies.forEach((s) => collapsedSt.add(s.id)); saveCollapsed(); renderStrategies(); };
$('#st-open-all').onclick = () => { collapsedSt.clear(); saveCollapsed(); renderStrategies(); };

// ---------- Tracker ----------
// a tracked idea in the shape the chart takes (entry values, plus the latest mark)
function trackedToIdea(i) {
  return { ...i.entry, symbol: i.symbol, expiry: i.expiry, legs: i.legs, multiplier: i.multiplier, strategyName: i.strategyName, template: i.template,
    earnings: i.earnings, tracked: i };
}
const curPnl = (i) => (i.status === 'closed' ? i.result?.pnl : i.marks[i.marks.length - 1]?.pnl);
function renderTracker() {
  const ideas = state.ideas;
  // summary by strategy
  const groups = new Map();
  for (const i of ideas) {
    const g = groups.get(i.strategyId) || { name: i.strategyName, n: 0, open: 0, closed: 0, wins: 0, popSum: 0, closedPopSum: 0, pnl: 0, openPnl: 0 };
    g.n++; g.popSum += i.entry.pop || 0;
    if (i.status === 'closed') { g.closed++; g.closedPopSum += i.entry.pop || 0; g.pnl += i.result.pnl; if (i.result.win) g.wins++; }
    else { g.open++; g.openPnl += curPnl(i) || 0; }
    groups.set(i.strategyId, g);
  }
  $('#tr-summary').innerHTML = !groups.size ? '<p class="muted">No ideas tracked yet. Use “Track idea” in Quick Ideas or the Scanner, or turn on auto-track in a strategy.</p>' :
    `<table><thead><tr><th>Strategy</th><th class="num">Ideas</th><th class="num">Open</th><th class="num">Closed</th><th class="num">Win rate</th><th class="num">Avg PoP at entry (closed)</th>
      <th class="num">Closed P&amp;L</th><th class="num">Open P&amp;L</th></tr></thead><tbody>${[...groups.values()].map((g) => `<tr><td>${esc(g.name)}</td><td class="num">${g.n}</td><td class="num">${g.open}</td>
      <td class="num">${g.closed}</td><td class="num">${g.closed ? pct(g.wins / g.closed) : '—'}</td><td class="num">${g.closed ? pct(g.closedPopSum / g.closed) : '—'}</td>
      <td class="num ${g.closed ? pnlCls(g.pnl) : ''}">${g.closed ? money(g.pnl) : '—'}</td><td class="num ${g.open ? pnlCls(g.openPnl) : ''}">${g.open ? money(g.openPnl) : '—'}</td></tr>`).join('')}</tbody></table>`;
  const filter = trFilter();
  const count = { open: ideas.filter((i) => i.status === 'open').length, closed: ideas.filter((i) => i.status === 'closed').length, all: ideas.length };
  $$('#tr-filter button').forEach((b) => { b.classList.toggle('on', b.dataset.f === filter); b.innerHTML = `${{ open: 'Open', closed: 'Closed', all: 'All' }[b.dataset.f]}<b>${count[b.dataset.f]}</b>`; });
  const rows = ideas.filter((i) => filter === 'all' || i.status === filter).sort((a, b) => (filter === 'closed' ? ((a.result?.date || '') < (b.result?.date || '') ? 1 : -1) : (a.createdAt < b.createdAt ? 1 : -1)));
  if (!rows.length) { $('#tr-list').innerHTML = `<p class="muted">${filter === 'open' ? 'No open ideas.' : filter === 'closed' ? 'No closed ideas yet.' : 'Nothing here yet.'}</p>`; return; }
  const tbl = document.createElement('table');
  tbl.innerHTML = `<thead><tr><th>Added</th><th>Symbol</th><th>Strategy</th><th>Legs</th><th>Expiry</th><th class="num">Entry</th><th class="num">Entry price</th><th class="num">Max loss</th>
    <th class="num">Max gain</th><th class="num">PoP</th><th class="num">Now</th><th class="num">P&amp;L</th><th>Status</th><th></th></tr></thead><tbody></tbody>`;
  const tb = tbl.querySelector('tbody');
  for (const i of rows) {
    const last = i.marks[i.marks.length - 1];
    const pnl = curPnl(i);
    const tr = document.createElement('tr');
    const st = i.status === 'closed' ? `<span class="tag ${i.result.win ? 'bullish' : 'bearish'}">${i.result.win ? 'win' : 'loss'}</span> <span class="muted small">${i.result.how === 'expired' ? 'settled ' + px(i.result.settle) : 'closed'}</span>`
      : `<span class="tag">open</span> <span class="muted small">${last ? new Date(last.at).toLocaleDateString() : 'not marked'}</span>`;
    tr.innerHTML = `<td>${new Date(i.createdAt).toLocaleDateString()}${i.auto ? ' <span class="tag" title="Tracked automatically by a scan">auto</span>' : ''}</td><td><b>${esc(i.symbol)}</b></td>
      <td>${esc(i.strategyName)}</td><td>${esc(legsText(i.legs))}</td><td>${day(i.expiry)}</td><td class="num">${px(i.entry.S)}</td>
      <td class="num">${i.entry.net < 0 ? px(-i.entry.net) + ' cr' : px(i.entry.net) + ' db'}</td><td class="num">${i.entry.maxLoss == null ? 'Uncapped' : money(i.entry.maxLoss)}</td>
      <td class="num">${i.entry.maxGain == null ? 'Uncapped' : money(i.entry.maxGain)}</td><td class="num">${pct(i.entry.pop)}</td>
      <td class="num">${last ? px(last.S) : '—'}</td><td class="num ${pnlCls(pnl)}">${pnl == null ? '—' : money(pnl)}</td><td>${st}</td>
      <td>${i.status === 'open' ? '<button class="small ghost close" title="Close this paper idea at a fresh mark (it stays in the tracker under Closed)">Close</button> '
        : i.result?.how === 'closed early' ? '<button class="small ghost reopen" title="Undo the close: back to Open">Reopen</button> ' : ''}<button class="small ghost del" title="Delete">✕</button></td>`;
    tr.classList.add('clickable'); tr.title = 'Click to see this idea on a chart';
    tr.onclick = (e) => { if (!e.target.closest('button')) openChart(trackedToIdea(i)); };
    const c = tr.querySelector('.close');
    // Close: mark it now (so the close uses today's prices), then move it to Closed. Nothing is deleted.
    if (c) c.onclick = async () => {
      c.disabled = true; c.textContent = 'Closing…';
      try { await data.markIdeas([i], (m) => { $('#tr-msg').textContent = m; }); } catch (e) { console.warn('mark before close failed', e); }
      $('#tr-msg').textContent = '';
      const m = i.marks[i.marks.length - 1];
      if (i.status === 'open') {
        if (!m) { toast('Could not get a price to close at. Try again in a moment.'); c.disabled = false; c.textContent = 'Close'; return; }
        i.status = 'closed'; i.result = { date: new Date().toLocaleDateString('en-CA'), settle: m.S, pnl: m.pnl, win: m.pnl > 0, how: 'closed early' };
      }
      save('ideas'); renderTracker(); refreshOverviewIdeas();
      toast(`${i.symbol} closed${i.result?.how === 'expired' ? ' (it had expired: settled at the expiration close)' : ''}`);
    };
    const ro = tr.querySelector('.reopen');
    if (ro) ro.onclick = () => { i.status = 'open'; i.result = null; save('ideas'); renderTracker(); refreshOverviewIdeas(); toast(`${i.symbol} is open again`); };
    tr.querySelector('.del').onclick = (e) => {
      const b = e.target; if (!b.dataset.armed) { b.dataset.armed = 1; b.textContent = 'Delete?'; return; }
      state.ideas = state.ideas.filter((x) => x !== i); save('ideas'); renderTracker(); refreshOverviewIdeas();
    };
    tb.append(tr);
  }
  $('#tr-list').innerHTML = '<div class="tbl-wrap"></div>'; $('#tr-list').firstChild.append(tbl);
}
const trFilter = () => (['open', 'closed', 'all'].includes(localStorage.getItem('sl-tr-filter')) ? localStorage.getItem('sl-tr-filter') : 'open');
$('#tr-filter').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; localStorage.setItem('sl-tr-filter', b.dataset.f); renderTracker(); };
$('#tr-mark').onclick = async () => {
  const b = $('#tr-mark'); b.disabled = true;
  try { await data.markIdeas(state.ideas, (m) => { $('#tr-msg').textContent = m; }); await save('ideas', true); $('#tr-msg').textContent = 'Marked ' + new Date().toLocaleTimeString(); }
  catch (e) { $('#tr-msg').textContent = 'Marking failed: ' + e.message; }
  b.disabled = false; renderTracker();
};
$('#tr-csv').onclick = () => {
  const head = ['added', 'symbol', 'strategy', 'template', 'legs', 'expiry', 'entry_price', 'entry_net', 'max_loss', 'max_gain', 'pop', 'iv', 'iv_rank', 'status', 'last_price', 'pnl', 'result'];
  const lines = [head.join(',')];
  for (const i of state.ideas) {
    const last = i.marks[i.marks.length - 1];
    lines.push([i.createdAt, i.symbol, i.strategyName, i.template, legsText(i.legs), i.expiry, i.entry.S, i.entry.net.toFixed(2), i.entry.maxLoss ?? '', i.entry.maxGain ?? '',
      i.entry.pop?.toFixed(3), i.entry.iv?.toFixed(3), i.entry.ivRank ?? '', i.status, last?.S ?? '', curPnl(i)?.toFixed(2) ?? '', i.result ? (i.result.win ? 'win' : 'loss') : '']
      .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','));
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
  a.download = `strategy-lab-ideas-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
};

// ---------- Settings ----------
async function postConfig(body) {
  const r = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
$('#cfg-save').onclick = async () => {
  const body = { clientSecret: $('#cfg-secret').value.trim(), refreshToken: $('#cfg-refresh').value.trim() };
  if (!body.clientSecret || !body.refreshToken) { $('#cfg-msg').textContent = 'Paste both values.'; return; }
  $('#cfg-msg').textContent = 'Checking…';
  const j = await postConfig(body).catch((e) => ({ ok: false, error: e.message }));
  $('#cfg-msg').textContent = j.ok ? 'Saved. Using tastytrade data.' : 'Saved, but the login failed: ' + j.error;
  $('#cfg-secret').value = $('#cfg-refresh').value = '';
  refreshStatus();
};
$('#cfg-clear').onclick = async () => { await postConfig({ clear: true }); $('#cfg-msg').textContent = 'Login removed.'; refreshStatus(); };

// ---------- theme ----------
function setTheme(t) { document.documentElement.dataset.theme = t; localStorage.setItem('sl-theme', t); }
setTheme(localStorage.getItem('sl-theme') || 'light');
$('#theme').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

// ---------- start ----------
(async function start() {
  await refreshStatus();
  const [st, ideas, settings, notes] = await Promise.all([load('strategies'), load('ideas'), load('settings'), load('notes')]);
  if (Array.isArray(notes)) state.notes = notes;
  if (Array.isArray(st)) state.strategies = st; else { state.strategies = defaultStrategies(); save('strategies'); }
  if (Array.isArray(ideas)) state.ideas = ideas;
  if (settings) {
    // older saves had one watchlist: { watchlist: [...] }
    if (!settings.watchlists && Array.isArray(settings.watchlist)) settings.watchlists = [{ id: 'w1', name: 'Main', symbols: settings.watchlist }];
    delete settings.watchlist;
    state.settings = { ...state.settings, ...settings };
    if (!state.settings.watchlists?.length) state.settings.watchlists = [{ id: 'w1', name: 'Main', symbols: DEFAULT_SYMBOLS }];
  }
  // added in a later version: give existing users the DITM Buy-Write strategy once
  if (!state.settings.addedBuyWrite) {
    if (!state.strategies.some((x) => x.template === 'buy_write')) state.strategies.push(defaultBuyWrite());
    state.settings.addedBuyWrite = true; save('strategies'); save('settings');
  }
  // added later: give existing users the Cash-Secured Put strategy once
  if (!state.settings.addedShortPut) {
    if (!state.strategies.some((x) => x.template === 'short_put')) state.strategies.push(defaultShortPut());
    state.settings.addedShortPut = true; save('strategies'); save('settings');
  }
  if (!state.settings.addedConversion) {
    if (!state.strategies.some((x) => x.template === 'conversion')) state.strategies.push(defaultConversion());
    state.settings.addedConversion = true; save('strategies'); save('settings');
  }
  if (!state.settings.addedRsb) {
    if (!state.strategies.some((x) => x.template === 'put_financed_call_spread')) state.strategies.push(defaultPfcs());
    state.settings.addedRsb = true; save('strategies'); save('settings');
  }
  // added later: the Optimized DITM Buy-Write (rules from the trade-log review), once
  if (!state.settings.addedOptBuyWrite) {
    if (!state.strategies.some((x) => x.id === 'sdef9')) state.strategies.push(defaultOptimizedBuyWrite());
    state.settings.addedOptBuyWrite = true; save('strategies'); save('settings');
  }
  // the buy-write moved to the Options Dashboard scanner's rules: update the built-in one once, keeping its name / list / on-off
  if (!state.settings.bwRulesV2) {
    const bw = state.strategies.find((x) => x.id === 'sdef5');
    if (bw) Object.assign(bw, BUY_WRITE_RULES, { notes: defaultBuyWrite().notes });
    state.settings.bwRulesV2 = true; save('strategies'); save('settings');
  }
  // the optimized buy-write's 0.95 max delta dropped nearly every call on lower-IV stocks: lift it once, if unchanged
  if (!state.settings.optBwNoMaxDelta) {
    const o = state.strategies.find((x) => x.id === 'sdef9');
    if (o && o.maxDelta === 0.95) { o.maxDelta = null; o.notes = defaultOptimizedBuyWrite().notes; }
    state.settings.optBwNoMaxDelta = true; save('strategies'); save('settings');
  }
  // older strategies: custom symbols in `symbols`, no `watchlist`
  for (const x of state.strategies) if (x.watchlist === undefined) x.watchlist = (x.symbols || '').trim() ? 'custom' : lists()[0].id;
  initSidebar({ state, save, toast, newId, onListsChanged, onPick: pickSymbol, pickHint: () => PICK_HINT[currentTab()] || 'click to view its overview' });
  initOverview({
    strategies: () => state.strategies,
    scanWith: (id, sym) => {
      Object.assign(state.settings, { scanStrategy: id, scanSymbols: 'one', scanOne: sym }); save('settings');
      $('#scan-one').value = sym; renderScanControls(); showTab('scan'); $('#scan-run').click();
    },
    quick: (sym) => { showTab('quick'); $('#q-symbol').value = sym; loadQuick(); },
    openIdeas: (sym) => state.ideas.filter((i) => i.status === 'open' && i.symbol === sym)
      .map((i) => ({ idea: i, strategyName: i.strategyName, legsText: `${legsText(i.legs)} · ${day(i.expiry)}`, pnl: curPnl(i) })),
    showIdea: (i) => openChart(trackedToIdea(i)),
  });
  initNotes({ state, save, toast, newId, strategies: () => state.strategies });
  renderScanControls();
  showTab(localStorage.getItem('sl-tab') || 'quick');
  const qs = localStorage.getItem('sl-quick');
  if (qs) { $('#q-symbol').value = qs; loadQuick(); }
  // Mark open ideas once a day when the app opens
  const lastMark = Math.max(0, ...state.ideas.flatMap((i) => i.marks.map((m) => Date.parse(m.at))));
  if (state.ideas.some((i) => i.status === 'open') && new Date(lastMark).toDateString() !== new Date().toDateString()) $('#tr-mark').click();
})();
