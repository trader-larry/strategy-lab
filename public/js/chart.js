// Idea chart: price history, the expected-move cone to expiration, profit (green) and loss (red) zones
// at expiration, breakevens, strikes, earnings, and a point you drag to read the payoff at any price.
import { payoffAt, expiryTime, bsPrice } from './math.js';
import { TEMPLATES, legsText, isLocked, shownBreakevens, priceText } from './strategies.js';
import { priceHistory } from './data.js';

const NS = 'http://www.w3.org/2000/svg';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayOf = (ms) => { const d = new Date(ms); return `${MON[d.getMonth()]} ${d.getDate()}`; };
const dayStr = (date) => { const [, m, d] = date.split('-').map(Number); return `${MON[m - 1]} ${d}`; };
const dayYear = (date) => { const [y, m, d] = date.split('-').map(Number); return `${MON[m - 1]} ${d}, ${y}`; };
// the axis label carries the year only when it isn't this year
const dayAxis = (date) => (Number(date.slice(0, 4)) === new Date().getFullYear() ? dayStr(date) : `${dayStr(date)} '${date.slice(2, 4)}`);
const money = (v) => { const r = Math.round(v); return (r < 0 ? '-' : r > 0 ? '+' : '') + '$' + Math.abs(r).toLocaleString(); };
const barsCache = new Map();

let cur = null; // { idea, ... } of the open chart
let onTrack = null;
export function setTrackHandler(fn) { onTrack = fn; }

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.append(e);
  return e;
}
function text(parent, x, y, str, attrs = {}) { const t = el('text', { x, y, ...attrs }, parent); t.textContent = str; return t; }
// a rounded label: text on a filled box
function pill(parent, x, y, str, fill, color = '#fff', anchor = 'start') {
  const g = el('g', {}, parent);
  const w = str.length * 7 + 12;
  const x0 = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x;
  el('rect', { x: x0, y: y - 10, width: w, height: 20, rx: 5, fill }, g);
  text(g, x0 + 6, y + 1, str, { 'font-size': 12, 'font-weight': 600, fill: color, 'dominant-baseline': 'middle' });
  return g;
}
function niceTicks(lo, hi, n = 6) {
  const span = hi - lo, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || 10 * mag;
  const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(+v.toFixed(6));
  return out;
}

async function getBars(symbol) {
  const hit = barsCache.get(symbol);
  if (hit && Date.now() - hit.at < 10 * 60000) return hit.res;
  const res = await priceHistory(symbol, 200);
  if (res.bars.length) barsCache.set(symbol, { at: Date.now(), res });
  return res;
}

export async function openChart(idea) {
  cur = { idea, bars: null, handleS: null, handleT: null, pinned: false };
  const m = $('#chart-modal'); m.classList.remove('hidden');
  renderHead();
  draw();
  try { const res = await getBars(idea.symbol); if (cur?.idea !== idea) return; cur.bars = res.bars; cur.barsError = res.error; }
  catch (e) { if (cur?.idea !== idea) return; cur.bars = []; cur.barsError = e.message; }
  if (cur?.idea === idea) draw();
}
function close() { $('#chart-modal').classList.add('hidden'); cur = null; }
$('#chart-close').onclick = close;
$('#chart-modal').onclick = (e) => { if (e.target.id === 'chart-modal') close(); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cur) close(); });
window.addEventListener('resize', () => { if (cur) draw(); });

function renderHead() {
  const it = cur.idea, t = TEMPLATES[it.template] || { name: it.template, dir: '' };
  const locked = isLocked(it);
  const be = shownBreakevens(it).map((b) => b.toFixed(2)).join(' / ') || '—';
  const price = priceText(it);
  const tr = it.tracked;
  const last = tr?.marks?.[tr.marks.length - 1];
  const pnl = tr?.status === 'closed' ? tr.result?.pnl : last?.pnl;
  $('#chart-head').innerHTML = `
    <div class="ch-title"><b>${esc(it.symbol)}</b> <b class="ch-px" title="${last?.S ? 'Price at the last mark' : 'Price when the idea was built'}">$${(last?.S ?? it.S).toFixed(2)}</b> <span>${esc(it.strategyName || t.name)}</span> <span class="tag ${t.dir}">${esc(t.name)}</span>
      ${it.priceSource ? `<span class="tag ${it.priceSource}">${esc(it.priceSource)}</span>` : ''}</div>
    <div class="ch-legs">${esc(legsText(it.legs))} · ${dayYear(it.expiry)} · ${price}${locked ? '' : ` · breakeven ${be}`}${it.delta != null && isFinite(it.delta) ? ` · <span title="The short option's delta when the idea was built${it.deltaSource === 'model' ? ' (model, no live Greeks)' : ''}">short delta ${Math.abs(Number(it.delta)).toFixed(2)}${it.deltaSource === 'model' ? ' (model)' : ''}</span>` : ''}</div>
    <div class="ch-stats">
      <div><b class="${it.maxLoss == null || it.maxLoss >= 0.5 ? 'down' : ''}">${it.maxLoss == null ? 'Uncapped' : '$' + Math.round(it.maxLoss).toLocaleString()}</b><span>Max loss</span></div>
      <div><b class="up">${it.maxGain == null ? 'Uncapped' : '$' + Math.round(it.maxGain).toLocaleString()}</b><span>Max gain</span></div>
      <div><b>${it.pop == null ? '—' : Math.round(it.pop * 100) + '%'}</b><span>PoP</span></div>
      <div><b>${it.iv ? (it.iv * 100).toFixed(1) + '%' : '—'}</b><span>IV</span></div>
      ${locked && it.rr != null ? `<div><b>${(it.rr * 100).toFixed(1)}%</b><span>Return (${(it.annual * 100).toFixed(1)}%/yr)</span></div>` : ''}
      ${!locked && it.protection != null ? `<div><b>${((it.ifCalled ?? it.rr) * 100).toFixed(1)}%</b><span>${it.ifCalled != null ? 'If called' : 'Return on risk'} (${(it.annual * 100).toFixed(1)}%/yr)</span></div>
        <div><b>${(it.protection * 100).toFixed(1)}%</b><span>Protection</span></div><div><b>${it.extrinsic.toFixed(2)}</b><span>Extrinsic</span></div>` : ''}
      ${tr ? `<div><b class="${pnl == null || Math.round(pnl) === 0 ? '' : pnl > 0 ? 'up' : 'down'}">${pnl == null ? '—' : money(pnl)}</b><span>${tr.status === 'closed' ? 'Result' : 'P&L now'}</span></div>`
        : '<div><button class="primary small" id="chart-track">Track idea</button><span>&nbsp;</span></div>'}
    </div>`;
  const b = $('#chart-track');
  if (b) b.onclick = () => { const ok = onTrack?.(it); b.textContent = ok ? 'Tracked ✓' : 'Already tracked'; b.disabled = true; };
  $('#chart-foot').textContent = 'Move the mouse over the right side, or drag the point, to see the estimated profit or loss at any price on any day up to expiration (Black-Scholes at each leg\'s implied volatility, so it is an estimate). Click to pin the point; drag a pinned point to move it, or click the chart to let it follow the mouse again. '
    + (locked ? 'A conversion locks in its result at expiration whatever the price does, so it has no breakeven. '
      : 'Green and red show where the trade makes or loses money at expiration. ') + 'The dotted cone is the expected move (1 standard deviation).';
}

function draw() {
  const it = cur.idea;
  const svg = $('#chart-svg');
  const W = $('#chart-wrap').clientWidth || 900, H = 440;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', W); svg.setAttribute('height', H);
  svg.innerHTML = '';
  const css = getComputedStyle(document.documentElement);
  const C = { up: css.getPropertyValue('--up').trim(), down: css.getPropertyValue('--down').trim(), muted: css.getPropertyValue('--muted').trim(),
    border: css.getPropertyValue('--border').trim(), accent: css.getPropertyValue('--accent').trim(), text: css.getPropertyValue('--text').trim(), panel: css.getPropertyValue('--panel').trim() };
  const L = 8, R = W - 72, T = 16, B = H - 30;
  const now = Date.now(), expT = expiryTime(it.expiry);
  const S = it.S, iv = it.iv || 0;
  const bars = (cur.bars || []).slice(-120);
  const xNow = bars.length ? L + (R - L) * 0.6 : L + (R - L) * 0.12;
  const xEnd = R - 8;
  const xHist = (i) => L + (xNow - L) * (i / Math.max(1, bars.length));
  const xFut = (ms) => xNow + (xEnd - xNow) * Math.max(0, Math.min(1, (ms - now) / Math.max(1, expT - now)));
  const emAt = (ms) => S * iv * Math.sqrt(Math.max(0, (ms - now) / (365 * 864e5)));
  const emEnd = emAt(expT);
  // price range
  const bes = shownBreakevens(it), locked = isLocked(it);
  const vals = [S + emEnd * 1.15, S - emEnd * 1.15, ...bes];
  for (const b of bars) vals.push(b.h ?? b.c, b.l ?? b.c);
  for (const l of it.legs) if (l.type !== 'S' && Math.abs(l.strike - S) < Math.max(emEnd * 2.5, S * 0.15)) vals.push(l.strike);
  if (cur.handleS != null) vals.push(cur.handleS);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = (hi - lo) * 0.06 || S * 0.05; lo -= pad; hi += pad;
  const y = (p) => B - (B - T) * (p - lo) / (hi - lo);
  const yInv = (py) => lo + (B - py) / (B - T) * (hi - lo);
  const mult = it.multiplier || 100;
  // a locked trade's result at expiration is its max gain at any price (that figure already includes fees and dividends)
  const pnlAt = (p) => (isLocked(it) && it.maxGain != null ? it.maxGain : payoffAt(it.legs, it.net, p) * mult);
  // Estimated P/L on any day before expiration: each option repriced by Black-Scholes at the price and the time left,
  // at the vol implied by its own entry price (so the estimate starts at the entry value), else the idea's IV.
  const yr = 365 * 864e5, tr0 = it.tracked;
  const t0 = tr0 ? Date.parse(tr0.createdAt) : now, S0 = tr0?.entry?.S ?? S;
  if (!cur.vols) cur.vols = it.legs.map((l) => (l.type === 'S' ? null : impliedVol(l.type, S0, l.strike, Math.max(1 / 365, (expT - t0) / yr), l.price) || iv || null));
  const valueAt = (p, ms) => it.legs.reduce((a, l, i) => {
    if (l.type === 'S') return a + l.qty * p;
    const Tl = (expT - ms) / yr, v = cur.vols[i];
    const px = Tl <= 0 || !v ? Math.max(0, l.type === 'C' ? p - l.strike : l.strike - p) : bsPrice(l.type, p, l.strike, Tl, v);
    return a + l.qty * px;
  }, 0);
  const pnlOn = (p, ms) => (ms >= expT ? pnlAt(p) : (valueAt(p, ms) - it.net) * mult);
  const xInv = (px) => now + (expT - now) * Math.max(0, Math.min(1, (px - xNow) / Math.max(1, xEnd - xNow)));

  // grid + right axis
  for (const v of niceTicks(lo, hi)) {
    el('line', { x1: L, x2: R, y1: y(v), y2: y(v), stroke: C.border, 'stroke-width': 1 }, svg);
    text(svg, R + 6, y(v) + 4, v.toLocaleString(undefined, { maximumFractionDigits: 2 }), { 'font-size': 11, fill: C.muted });
  }
  // profit / loss zones at expiration (future side)
  const edges = [lo, ...bes.filter((b) => b > lo && b < hi).sort((a, b) => a - b), hi];
  for (let i = 0; i < edges.length - 1; i++) {
    const mid = (edges[i] + edges[i + 1]) / 2, win = locked ? (it.maxGain ?? pnlAt(mid)) > 0 : pnlAt(mid) > 0;
    el('rect', { x: xNow, y: y(edges[i + 1]), width: xEnd - xNow, height: y(edges[i]) - y(edges[i + 1]), fill: win ? C.up : C.down, opacity: 0.1 }, svg);
  }
  // strikes
  // labels just right of "today", skipping ones that would overlap the previous label
  let lastLabelY = -99;
  for (const l of [...it.legs].filter((x) => x.type !== 'S').sort((a, b) => b.strike - a.strike)) {
    if (l.strike < lo || l.strike > hi) continue;
    el('line', { x1: xNow, x2: xEnd, y1: y(l.strike), y2: y(l.strike), stroke: C.muted, 'stroke-dasharray': '2 4', 'stroke-width': 1 }, svg);
    if (y(l.strike) - lastLabelY < 12) continue;
    lastLabelY = y(l.strike);
    text(svg, xNow + 6, y(l.strike) - 3, `${l.qty > 0 ? 'long' : 'short'} ${l.strike}${l.type}`, { 'font-size': 10, fill: C.muted });
  }
  // history
  if (bars.length) {
    const pts = bars.map((b, i) => `${xHist(i).toFixed(1)},${y(b.c).toFixed(1)}`);
    pts.push(`${xNow.toFixed(1)},${y(S).toFixed(1)}`);
    el('path', { d: `M${pts.join('L')}L${xNow},${B}L${L},${B}Z`, fill: C.accent, opacity: 0.07 }, svg);
    el('path', { d: `M${pts.join('L')}`, fill: 'none', stroke: C.accent, 'stroke-width': 1.8 }, svg);
    // month labels
    let lastM = -1;
    bars.forEach((b, i) => { const d = new Date(b.t * 1000); if (d.getMonth() !== lastM) { if (lastM !== -1 && i > 3 && xNow - xHist(i) > 40) text(svg, xHist(i), H - 10, MON[d.getMonth()], { 'font-size': 11, fill: C.muted, 'text-anchor': 'middle' }); lastM = d.getMonth(); } });
    // entry marker for tracked ideas
    const tr = it.tracked;
    if (tr) {
      const t0 = Date.parse(tr.createdAt) / 1000;
      const i = bars.findIndex((b) => b.t >= t0 - 43200);
      if (i >= 0) { el('circle', { cx: xHist(i), cy: y(tr.entry.S), r: 5, fill: C.panel, stroke: C.accent, 'stroke-width': 2 }, svg); text(svg, xHist(i), y(tr.entry.S) - 10, 'entry', { 'font-size': 10, fill: C.accent, 'text-anchor': 'middle' }); }
    }
  } else {
    text(svg, L + 6, T + 14, cur.bars ? 'No price history' + (cur.barsError ? ` (${cur.barsError})` : '') : 'Loading price history…', { 'font-size': 11, fill: C.muted });
  }
  // expected-move cone
  if (iv > 0) {
    const N = 40, upP = [], dnP = [];
    for (let k = 0; k <= N; k++) { const ms = now + (expT - now) * k / N, e = emAt(ms); upP.push(`${xFut(ms).toFixed(1)},${y(S + e).toFixed(1)}`); dnP.push(`${xFut(ms).toFixed(1)},${y(S - e).toFixed(1)}`); }
    el('path', { d: `M${upP.join('L')}`, fill: 'none', stroke: C.up, 'stroke-width': 1.6, 'stroke-dasharray': '3 4' }, svg);
    el('path', { d: `M${dnP.join('L')}`, fill: 'none', stroke: C.down, 'stroke-width': 1.6, 'stroke-dasharray': '3 4' }, svg);
    const clampY = (v) => Math.max(T + 10, Math.min(B - 10, v));
    pill(svg, xEnd, clampY(y(S + emEnd) - 14), '$' + (S + emEnd).toFixed(2), C.up, '#fff', 'end');
    pill(svg, xEnd, clampY(y(S - emEnd) + 14), '$' + (S - emEnd).toFixed(2), C.down, '#fff', 'end');
  }
  // breakevens
  for (const be of bes) {
    if (be < lo || be > hi) continue;
    el('line', { x1: L, x2: xEnd, y1: y(be), y2: y(be), stroke: C.accent, 'stroke-width': 1.3 }, svg);
    pill(svg, L + 6, y(be), `Breakeven ${be.toFixed(2)}`, C.panel, C.text).firstChild.setAttribute('stroke', C.border);
  }
  // a locked trade: one label for the result at any price
  if (locked && it.maxGain != null) {
    const g = it.maxGain >= 0;
    pill(svg, xNow + (xEnd - xNow) / 2, T + 12, `${g ? 'Locked profit' : 'Locked loss'} ${money(it.maxGain)} at any price`, g ? C.up : C.down, '#fff', 'middle');
  }
  // today + expiry labels, earnings
  el('line', { x1: xNow, x2: xNow, y1: T, y2: B, stroke: C.border, 'stroke-dasharray': '4 4' }, svg);
  text(svg, xNow, H - 10, 'Today', { 'font-size': 11, fill: C.muted, 'text-anchor': 'middle' });
  text(svg, xEnd, H - 10, dayAxis(it.expiry), { 'font-size': 11, fill: C.text, 'font-weight': 600, 'text-anchor': 'end' });
  const ed = it.earnings?.date;
  if (ed) {
    const ms = expiryTime(ed);
    let ex = null;
    if (ms >= now && ms <= expT) ex = xFut(ms);
    else if (bars.length && ms < now) { const i = bars.findIndex((b) => b.t * 1000 >= ms - 43200e3); if (i >= 0) ex = xHist(i); }
    if (ex != null) {
      el('circle', { cx: ex, cy: B - 12, r: 10, fill: C.panel, stroke: C.muted }, svg);
      text(svg, ex, B - 8, 'E', { 'font-size': 11, fill: C.muted, 'text-anchor': 'middle' }).appendChild(el('title')).textContent = `Earnings ${ed}${it.earnings.when ? ' ' + it.earnings.when : ''}`;
    }
  }
  // current price
  el('circle', { cx: xNow, cy: y(S), r: 5, fill: C.accent, stroke: C.panel, 'stroke-width': 2 }, svg);
  pill(svg, R + 2, y(S), S.toFixed(2), C.accent);

  // movable point: any price on any day up to expiration (estimated P/L before expiration)
  const hS = cur.handleS ?? S, hT = Math.min(expT, Math.max(now, cur.handleT ?? expT));
  const g = el('g', {}, svg);
  const vline = el('line', { x1: xFut(hT), x2: xFut(hT), y1: T, y2: B, stroke: C.accent, 'stroke-width': 1, 'stroke-dasharray': '3 3', opacity: 0.5 }, g);
  const guide = el('line', { x1: xNow, y1: y(S), x2: xFut(hT), y2: y(hS), stroke: C.text, 'stroke-width': 1, 'stroke-dasharray': '2 3', opacity: 0.5 }, g);
  const handle = el('circle', { cx: xFut(hT), cy: y(hS), r: 8, fill: C.panel, stroke: C.accent, 'stroke-width': 3, style: 'cursor:move' }, g);
  // the P/L box stays put in the header's top right, so it never covers the chart
  const tip = $('#chart-tip');
  const fmtDay = (ms) => { const d = new Date(ms); return `${MON[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`; };
  const show = (p, ms) => {
    p = Math.max(lo, Math.min(hi, p)); ms = Math.min(expT, Math.max(now, ms));
    if (expT - ms < 864e5 / 2) ms = expT;                       // snap the last half day to expiration
    cur.handleS = p; cur.handleT = ms;
    const hx = xFut(ms);
    handle.setAttribute('cx', hx); handle.setAttribute('cy', y(p));
    guide.setAttribute('x2', hx); guide.setAttribute('y2', y(p)); vline.setAttribute('x1', hx); vline.setAttribute('x2', hx);
    const atExp = ms >= expT, v = pnlOn(p, ms), vExp = pnlAt(p);
    const days = Math.round((ms - now) / 864e5);
    const capped = atExp && it.maxGain != null && Math.abs(v - it.maxGain) < 0.5 ? ' (max gain)' : atExp && it.maxLoss != null && Math.abs(v + it.maxLoss) < 0.5 ? ' (max loss)' : '';
    tip.classList.remove('hidden');
    tip.className = v >= 0 ? 'win' : 'lose';
    tip.innerHTML = `${esc(it.symbol)} at <b>$${p.toFixed(2)}</b> (${((p / S - 1) * 100).toFixed(1)}%) on ${atExp ? dayYear(it.expiry) + ' (expiration)' : `${fmtDay(ms)} (${days === 0 ? 'today' : days + (days === 1 ? ' day' : ' days') + ' from now'})`}`
      + `<br><b>${money(v)}</b>${atExp ? capped : ' <span class="muted">est.</span>'}`
      + (atExp ? '' : `<br><span class="muted">At expiration: ${money(vExp)}</span>`)
      + `<br><span class="muted small">${cur.pinned ? 'Pinned · drag the point, or click the chart to let it follow the mouse again' : 'Click to pin'}</span>`;
  };
  let dragging = false;
  const pt = (ev) => { const r = svg.getBoundingClientRect(); return { px: (ev.clientX - r.left) * (W / r.width), py: (ev.clientY - r.top) * (H / r.height) }; };
  const at = (ev) => { const { px, py } = pt(ev); return [yInv(py), xInv(px)]; };
  const inFuture = (ev) => pt(ev).px >= xNow;
  // While the point follows the mouse it sits under the cursor, so a click on it PINS it
  // (it used to start a drag and swallow the click). Once pinned, pressing it drags it.
  handle.onpointerdown = (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    if (!cur.pinned) { cur.pinned = true; show(...at(ev)); return; }
    dragging = true; handle.setPointerCapture(ev.pointerId);
  };
  handle.onpointerup = (ev) => { if (dragging) { dragging = false; show(...at(ev)); } };
  svg.onpointermove = (ev) => { if (dragging || (!cur.pinned && inFuture(ev))) show(...at(ev)); };
  svg.onpointerdown = (ev) => { if (!inFuture(ev)) return; cur.pinned = !cur.pinned; show(...at(ev)); };
  show(hS, hT);
}

// Volatility that makes Black-Scholes match a price (bisection); null when it can't
function impliedVol(type, S, K, T, price) {
  if (!(price > 0) || !(T > 0)) return null;
  const intrinsic = Math.max(0, type === 'C' ? S - K : K - S);
  if (price <= intrinsic + 1e-4) return 0.05;
  let lo = 0.01, hi = 5;
  if (bsPrice(type, S, K, T, hi) < price) return null;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (bsPrice(type, S, K, T, m) > price) hi = m; else lo = m; }
  return (lo + hi) / 2;
}
