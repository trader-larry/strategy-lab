// Symbol Overview tab: one symbol's chart (candles, SMA 50/200, volume, MACD / RSI / volume profile), earnings, dividend,
// IV and expected move by expiration, volatility, price, company and news. Same layout as the Options Dashboard's page.
// Chart: TradingView Lightweight Charts (Apache 2.0), kept in public/vendor so it works offline.
import * as data from './data.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const store = (k, v) => { try { if (v === undefined) return localStorage.getItem('sl-ov-' + k); localStorage.setItem('sl-ov-' + k, v); } catch { return null; } };
const storeJSON = (k, def) => { try { return JSON.parse(store(k)) ?? def; } catch { return def; } };

// tastytrade field names vary a little between endpoints, so try each spelling
const num = (v) => { const n = parseFloat(v); return isNaN(n) ? null : n; };
const pick = (o, ...keys) => { for (const k of keys) { const v = num(o?.[k]); if (v !== null) return v; } return null; };
const str = (o, ...keys) => { for (const k of keys) { if (o?.[k]) return o[k]; } return null; };
const f2 = (v) => (v == null ? '—' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = (v, d = 1) => (v == null ? '—' : v.toFixed(d) + '%');
const big = (v) => (v == null ? '—' : v >= 1e12 ? '$' + (v / 1e12).toFixed(2) + 'T' : v >= 1e9 ? '$' + (v / 1e9).toFixed(1) + 'B' : v >= 1e6 ? '$' + (v / 1e6).toFixed(0) + 'M' : '$' + v.toFixed(0));
const vol = (v) => (v == null ? '—' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(0) + 'K' : String(v));
const todayKey = () => new Date().toLocaleDateString('en-CA');
const daysTo = (d) => (d ? Math.round((new Date(d + 'T00:00:00') - new Date(todayKey() + 'T00:00:00')) / 864e5) : null);
const fmtDate = (d) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : '—');
function kv(id, rows) { $(id).innerHTML = rows.map(([k, v, t]) => `<div class="k"${t ? ` title="${esc(t)}"` : ''}>${k}</div><div class="v">${v}</div>`).join(''); }

const RANGES = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12, '2Y': 24 };
const RIGHT_PAD_PX = 30, MAX_RECENT = 10, NEWS_COUNT = 7;
let ctx = null;   // { strategies(), scanWith(id, sym), quick(sym), openIdeas(sym), showIdea(i) }
let symbol = null, recent = storeJSON('recent', []), range = RANGES[store('range')] ? store('range') : '1Y';
let chart = null, candles = [], gen = 0, timer = null, redraw = false;
const visible = () => !$('tab-overview').classList.contains('hidden');

export function initOverview(c) {
  ctx = c;
  $('ov-form').onsubmit = (e) => { e.preventDefault(); loadSymbol($('ov-sym').value); };
  $('ov-refresh').onclick = () => refresh();
  renderRecent();
  // redraw the chart in the new colours when the theme flips
  // (drawn while the tab is hidden, the chart has no width, so wait until it shows)
  new MutationObserver(() => { if (!chart) return; if (visible()) drawChart(symbol); else redraw = true; }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  window.addEventListener('resize', () => requestAnimationFrame(() => vrvpDraw && vrvpDraw()));
}
// called when the tab is shown: load the last symbol the first time
export function showOverview() {
  if (!symbol) { const s = store('symbol'); if (s) loadSymbol(s); } else if (redraw && chart) drawChart(symbol);
  redraw = false;
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden && symbol && visible()) refresh(false); }, 60000);
}
// the Idea Tracker changed: refresh the "Your open ideas" card
export function refreshIdeas() { if (symbol) renderIdeas(); }

export function loadSymbol(raw) {
  const sym = String(raw || '').trim().toUpperCase().split(/[\s,]+/)[0];
  if (!sym) return;
  $('ov-sym').value = sym;
  recent = [sym, ...recent.filter((x) => x !== sym)].slice(0, MAX_RECENT);
  store('recent', JSON.stringify(recent)); store('symbol', sym);
  symbol = sym;
  renderRecent();
  refresh();
}
function renderRecent() {
  const box = $('ov-recent');
  box.innerHTML = recent.map((t) => `<button type="button" class="ov-btn${t === symbol ? ' on' : ''}" data-t="${esc(t)}">${esc(t)}</button>`).join('');
  box.querySelectorAll('.ov-btn').forEach((b) => { b.onclick = () => loadSymbol(b.dataset.t); });
}

// full=false (the timed refresh) updates the numbers but leaves the chart and its zoom alone
async function refresh(full = true) {
  if (!symbol) return;
  const g = ++gen, sym = symbol;
  $('ov-empty').classList.add('hidden'); $('ov-body').classList.remove('hidden');
  if (full) { $('ov-h-sym').textContent = sym; $('ov-h-name').textContent = ''; $('ov-status').textContent = 'Loading…'; renderActions(sym); }
  const [o, c] = await Promise.allSettled([data.overview(sym), full ? data.ohlcHistory(sym) : Promise.resolve(null)]);
  if (g !== gen) return;
  const O = o.value || { quote: {}, metrics: {}, instrument: {}, errors: [o.reason?.message] };
  if (full) candles = (c.value?.bars || []).map((b) => ({ time: new Date(b.t * 1000 + 6 * 3600e3).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), open: b.o ?? b.c, high: b.h, low: b.l, close: b.c, volume: b.v || 0 }))
    .filter((b, i, a) => i === a.length - 1 || b.time !== a[i + 1].time);
  render(sym, O.quote || {}, O.metrics || {}, O.instrument || {});
  if (full) drawChart(sym, c.value?.error);
  renderIdeas();
  loadNews(sym, g, full);
  $('ov-raw').textContent = JSON.stringify({ source: O.source, 'market-data': O.quote, 'market-metrics': O.metrics, instrument: O.instrument }, null, 2);
  const errs = (O.errors || []).filter(Boolean);
  $('ov-status').textContent = errs.length ? 'Some data failed to load: ' + errs.join('; ')
    : `Updated ${new Date().toLocaleTimeString()}` + (O.source === 'yahoo' ? ' · free Yahoo data (log in to tastytrade under Settings for IV, earnings and more)' : '');
}

function renderActions(sym) {
  const list = ctx.strategies();
  $('ov-acts').innerHTML = '<span>Scan with:</span>' + list.map((s) => `<button class="${s.enabled ? '' : 'off'}" data-id="${esc(s.id)}" title="Run ${esc(s.name)} on ${esc(sym)} in the Scanner${s.enabled ? '' : ' (turned off, runs anyway)'}">${esc(s.name)}</button>`).join('')
    + '<button data-q="1" title="Open in Quick Ideas">Quick Ideas</button>';
  $('ov-acts').querySelectorAll('button').forEach((b) => { b.onclick = () => (b.dataset.q ? ctx.quick(symbol) : ctx.scanWith(b.dataset.id, symbol)); });
}

function renderIdeas() {
  const list = ctx.openIdeas(symbol);
  const box = $('ov-ideas');
  if (!list.length) { box.innerHTML = `<span class="muted small">No open ideas on ${esc(symbol)}.</span>`; return; }
  box.innerHTML = list.map((i, k) => `<div class="oi" data-k="${k}" title="Click to see it on a chart"><span><b>${esc(i.strategyName)}</b> · ${esc(i.legsText)}</span><span class="${i.pnl == null ? 'muted' : i.pnl >= 0 ? 'up' : 'down'}">${i.pnl == null ? 'no mark yet' : (i.pnl < 0 ? '-$' : '$') + Math.abs(Math.round(i.pnl)).toLocaleString()}</span></div>`).join('');
  box.querySelectorAll('.oi').forEach((d) => { d.onclick = () => ctx.showIdea(list[+d.dataset.k].idea); });
}

function render(sym, Q, M, I) {
  // ── header ──
  $('ov-h-name').textContent = str(I, 'description', 'short-description') || str(M, 'description') || '';
  const last = pick(Q, 'last', 'mark', 'mid'), prev = pick(Q, 'prev-close', 'previous-close', 'close');
  const ch = last != null && prev ? last - prev : null;
  $('ov-h-px').textContent = f2(last);
  $('ov-h-chg').innerHTML = ch == null ? '' : `<span class="${ch >= 0 ? 'up' : 'down'}">${ch >= 0 ? '+' : ''}${f2(ch)} (${ch >= 0 ? '+' : ''}${(ch / prev * 100).toFixed(2)}%)</span>`;

  // ── volatility ──
  const ivr = pick(M, 'implied-volatility-index-rank', 'tw-implied-volatility-index-rank');
  const ivp = pick(M, 'implied-volatility-percentile');
  const ivx = pick(M, 'implied-volatility-index');
  const hv30 = pick(M, 'historical-volatility-30-day', 'hv-30-day');
  const hv90 = pick(M, 'historical-volatility-90-day', 'hv-90-day');
  const ivhv = pick(M, 'iv-hv-30-day-difference');
  const terms = (M['option-expiration-implied-volatilities'] || [])
    .map((e) => ({ exp: e['expiration-date'], iv: num(e['implied-volatility']), dte: daysTo(e['expiration-date']) }))
    .filter((e) => e.exp && e.iv != null && e.dte >= 0).sort((a, b) => a.dte - b.dte);
  // several roots can list one date (weeklies, quarterlies): keep one row per date
  const seen = new Set(); const uniq = terms.filter((t) => (seen.has(t.exp) ? false : seen.add(t.exp)));
  let iv30 = null, best = null;
  for (const t of uniq) if (t.dte >= 7 && (best == null || Math.abs(t.dte - 30) < best)) { iv30 = t.iv; best = Math.abs(t.dte - 30); }
  const ivrCls = ivr == null ? '' : ivr >= 0.5 ? 'up' : ivr >= 0.3 ? 'ov-amb' : 'ov-dim';
  const hvp = (v) => (v == null ? '—' : pct(v * (v <= 3 ? 100 : 1)));
  kv('ov-k-vol', [
    ['IV Rank', `<span class="${ivrCls}">${ivr == null ? '—' : (ivr * (ivr <= 1.5 ? 100 : 1)).toFixed(1)}</span>`, 'Where IV sits in its 1-year range (0-100)'],
    ['IV Percentile', ivp == null ? '—' : pct(ivp * (ivp <= 1 ? 100 : 1)), 'Share of days in the past year with lower IV'],
    ['IVX', ivx == null ? '—' : pct(ivx * 100), "tastytrade's blended implied volatility index"],
    ['IV30', iv30 == null ? '—' : pct(iv30 * 100), 'IV of the expiration nearest 30 days (at least 7 days out)'],
    ['HV 30-day', hvp(hv30), 'Realized (historical) volatility, last 30 days'],
    ['HV 90-day', hvp(hv90), 'Realized (historical) volatility, last 90 days'],
    ...(ivhv != null ? [['IV − HV (30d)', `<span class="${ivhv >= 0 ? 'up' : 'down'}">${(ivhv * (Math.abs(ivhv) <= 3 ? 100 : 1)).toFixed(1)} pts</span>`, 'Positive = options price in more movement than the stock has shown']] : []),
  ]);

  // ── IV and expected move by expiration ──
  const maxIv = Math.max(...uniq.map((t) => t.iv), 0.01);
  $('ov-term').querySelector('tbody').innerHTML = uniq.slice(0, 14).map((t) => {
    const em = last != null ? last * t.iv * Math.sqrt(Math.max(t.dte, 0.5) / 365) : null;
    return `<tr><td>${t.exp}</td><td class="num muted">${t.dte}</td><td class="num">${(t.iv * 100).toFixed(1)}%</td>`
      + `<td class="num">${em == null ? '—' : '±' + f2(em) + ` <span class="muted">(${(em / last * 100).toFixed(1)}%)</span>`}</td>`
      + `<td class="num muted">${em == null ? '—' : `${f2(last - em)} – ${f2(last + em)}`}</td>`
      + `<td style="width:28%"><span class="ivbar" style="width:${(t.iv / maxIv * 100).toFixed(0)}%"></span></td></tr>`;
  }).join('') || `<tr><td colspan="6" class="muted">${M['option-expiration-implied-volatilities'] ? 'No expirations found' : 'Needs a tastytrade login (Settings)'}</td></tr>`;

  // ── price ──
  const open = pick(Q, 'open', 'day-open-price'), hi = pick(Q, 'day-high-price', 'high', 'day-high'), lo = pick(Q, 'day-low-price', 'low', 'day-low');
  const v = pick(Q, 'volume', 'day-volume');
  let hi52 = pick(Q, 'year-high-price', '52-week-high'), lo52 = pick(Q, 'year-low-price', '52-week-low');
  if ((hi52 == null || lo52 == null) && candles.length) {   // fall back to the daily candles
    const cut = new Date(); cut.setFullYear(cut.getFullYear() - 1); const key = cut.toISOString().slice(0, 10);
    const yr = candles.filter((c) => c.time >= key);
    if (yr.length) { hi52 = hi52 ?? Math.max(...yr.map((c) => c.high)); lo52 = lo52 ?? Math.min(...yr.map((c) => c.low)); }
  }
  kv('ov-k-px', [
    ['Bid / Ask', `${f2(pick(Q, 'bid'))} / ${f2(pick(Q, 'ask'))}`],
    ['Open', f2(open)], ['Day range', lo == null ? '—' : `${f2(lo)} – ${f2(hi)}`], ['Prev close', f2(prev)], ['Volume', vol(v)],
  ]);
  $('ov-b52-lo').textContent = f2(lo52); $('ov-b52-hi').textContent = f2(hi52);
  const pos = last != null && hi52 > lo52 ? Math.min(Math.max((last - lo52) / (hi52 - lo52), 0), 1) : null;
  $('ov-b52').style.display = pos == null ? 'none' : ''; $('ov-b52').style.left = `calc(${(pos ?? 0) * 100}% - 1px)`;

  // ── company ──
  const liq = pick(M, 'liquidity-rating');
  const beta = pick(M, 'beta'), corr = pick(M, 'corr-spy-3month', 'correlation-spy-3-month');
  const pe = pick(M, 'price-earnings-ratio', 'pe-ratio'), eps = pick(M, 'earnings-per-share', 'eps');
  const dy = pick(M, 'dividend-yield');
  kv('ov-k-co', [
    ['Market cap', big(pick(M, 'market-cap'))],
    ['Liquidity', liq == null ? '—' : `<span class="stars">${'★'.repeat(liq)}</span><span class="stars-off">${'★'.repeat(Math.max(0, 4 - liq))}</span>`, 'tastytrade option liquidity rating, 0-4 stars'],
    ['Beta', beta == null ? '—' : beta.toFixed(2), 'How much the stock moves relative to the market'],
    ['Corr. to SPY (3m)', corr == null ? '—' : corr.toFixed(2)],
    ['P/E', pe == null || pe <= -1e4 ? '—' : pe.toFixed(1)],
    ['EPS', f2(eps)],
    ['Dividend yield', dy == null ? '—' : pct(dy * (dy < 1 ? 100 : 1), 2)],
    ['Type', I['is-etf'] ? 'ETF' : (I['instrument-type'] || (Object.keys(I).length > 1 ? 'Equity' : '—'))],
  ]);

  // ── events ──
  const ed = M.earnings?.['expected-report-date'], tod = M.earnings?.['time-of-day'];
  const ee = M.earnings?.['is-estimated'] ?? M.earnings?.estimated;
  const dE = daysTo(ed);
  const todTxt = tod === 'BTO' || tod === 'BMO' ? 'before open' : tod === 'AMC' ? 'after close' : (tod ? esc(tod) : '');
  // Before the next date is announced tastytrade still has the last report: project it a quarter (91 days) ahead
  let nd = ed && dE >= 0 ? ed : null, proj = false;
  if (!nd && ed) {
    const t = new Date(ed + 'T00:00:00'), ymd = () => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    do t.setDate(t.getDate() + 91); while (daysTo(ymd()) < 0);
    nd = ymd(); proj = true;
  }
  const dN = daysTo(nd);
  $('ov-h-earn').className = 'ov-earn' + (nd && !proj && dN <= 46 ? ' in' : '');
  $('ov-h-earn').textContent = nd ? (proj ? 'Earnings ~' : 'Earnings ') + fmtDate(nd) : (Object.keys(M).length ? 'No earnings date' : '');
  $('ov-h-earn-sub').textContent = nd
    ? (proj ? `about ${dN} days · projected from the ${fmtDate(ed)} report, not announced yet`
      : `in ${dN} day${dN === 1 ? '' : 's'}` + (todTxt ? ` · ${todTxt}` : '') + (ee ? ' · est.' : '')) : '';
  $('ov-e-earn').innerHTML = ed && dE >= 0 ? `${fmtDate(ed)}` : '—';
  $('ov-e-earn-sub').innerHTML = ed && dE >= 0
    ? `<span class="${dE <= 45 ? 'amb' : ''}">in ${dE} day${dE === 1 ? '' : 's'}</span>`
      + (tod ? ` · ${tod === 'BTO' || tod === 'BMO' ? 'before the open' : tod === 'AMC' ? 'after the close' : esc(tod)}` : '')
      + (ee ? ' · estimated' : '') + (dE <= 45 ? '<br>Inside a typical 30-45 DTE trade' : '')
    : (nd ? `Projected ~${fmtDate(nd)}` : 'No upcoming earnings date');
  const ex = str(M, 'dividend-ex-date'), nx = str(M, 'dividend-next-date');
  const dAmt = pick(M, 'dividend-rate-per-share') ?? (pick(M, 'annual-dividend-per-share') != null ? pick(M, 'annual-dividend-per-share') / 4 : null);
  const exUp = ex && daysTo(ex) >= 0 ? ex : (nx && daysTo(nx) >= 0 ? nx : null), exEst = exUp && exUp !== ex;
  const dX = daysTo(exUp);
  $('ov-e-div').innerHTML = exUp ? `Ex ${fmtDate(exUp)}` : (dAmt ? 'No date yet' : 'None');
  $('ov-e-div-sub').innerHTML = (exUp ? `<span class="${dX <= 45 ? 'amb' : ''}">in ${dX} day${dX === 1 ? '' : 's'}</span>${exEst ? ' · projected' : ''}<br>` : '')
    + (dAmt ? `$${f2(dAmt)}/share per payment` : 'No dividend found')
    + (ex && !exUp ? `<br>Last ex-date ${ex}` : '');
}

// ── news headlines ──
function ago(ts) {
  if (!ts) return '';
  const m = Math.round((Date.now() / 1000 - ts) / 60);
  if (m < 60) return `${Math.max(m, 1)}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  if (m < 10080) return `${Math.round(m / 1440)}d ago`;
  return new Date(ts * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
async function loadNews(sym, g, full) {
  const box = $('ov-news');
  if (full) box.innerHTML = '<span class="muted small">Loading headlines…</span>';
  let d;
  try { d = await data.news(sym); } catch (e) { if (g === gen && full) box.innerHTML = `<span class="muted small" title="${esc(e.message)}">Couldn't load headlines for ${esc(sym)}.</span>`; return; }
  if (g !== gen) return;
  const items = (d.items || []).slice(0, NEWS_COUNT);
  box.innerHTML = items.map((n) => `<a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}`
    + `<span class="meta">${[n.publisher, ago(n.time)].filter(Boolean).map(esc).join(' · ')}</span></a>`).join('')
    || `<span class="muted small">No recent headlines for ${esc(sym)}.</span>`;
}

// ── indicators ──
const IND = ['MACD', 'RSI', 'VRVP'];
const ind = storeJSON('ind', {});                  // which indicator toggles are on, saved in this browser
const OSC_STRETCH = 0.28;                          // height of each oscillator panel relative to the price panel
let vrvpDraw = null;
function emaArr(vals, n) {
  const out = new Array(vals.length).fill(null), k = 2 / (n + 1); let e = null, sum = 0, cnt = 0;
  vals.forEach((v, i) => {
    if (v == null) return;
    if (e == null) { sum += v; cnt++; if (cnt === n) { e = sum / n; out[i] = e; } return; }
    e = v * k + e * (1 - k); out[i] = e;
  });
  return out;
}
function macdData(c) {   // 12, 26, 9
  const cl = c.map((x) => x.close), f = emaArr(cl, 12), sl = emaArr(cl, 26);
  const m = cl.map((_, i) => (f[i] != null && sl[i] != null ? f[i] - sl[i] : null)), sig = emaArr(m, 9);
  return c.map((x, i) => ({ time: x.time, macd: m[i], signal: sig[i], hist: m[i] != null && sig[i] != null ? m[i] - sig[i] : null }));
}
function rsiData(c, n = 14) {   // Wilder's RSI
  const out = c.map((x) => ({ time: x.time, value: null })); let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i].close - c[i - 1].close, up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; if (i < n) continue; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    out[i].value = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}
const rgba = (hex, a) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return hex; const n = parseInt(m[1], 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

// ── daily chart ──
function drawChart(sym, err) {
  if (chart) { chart.remove(); chart = null; }
  vrvpDraw = null; clearVrvp();
  $('ov-legend').innerHTML = '';
  $('ov-rng').innerHTML = Object.keys(RANGES).map((r) => `<button class="ov-btn${r === range ? ' on' : ''}" data-r="${r}">${r}</button>`).join('')
    + '<span class="sep"></span>' + IND.map((k) => `<button class="ov-btn${ind[k] ? ' on' : ''}" data-ind="${k}" title="${{ MACD: 'MACD (12, 26, 9)', RSI: 'RSI (14), with 70 / 30 lines', VRVP: 'Volume profile of the visible bars, with the point of control' }[k]}">${k}</button>`).join('');
  $('ov-rng').querySelectorAll('[data-r]').forEach((b) => { b.onclick = () => setRange(b.dataset.r); });
  $('ov-rng').querySelectorAll('[data-ind]').forEach((b) => { b.onclick = () => { ind[b.dataset.ind] = !ind[b.dataset.ind]; store('ind', JSON.stringify(ind)); drawChart(symbol); }; });
  const osc = ['MACD', 'RSI'].filter((k) => ind[k]);     // stacked under the price, MACD on top
  $('ov-chart-wrap').classList.toggle('osc1', osc.length === 1);
  $('ov-chart-wrap').classList.toggle('osc2', osc.length === 2);
  const msg = $('ov-chart-msg');
  const LC = window.LightweightCharts;
  if (!LC) { msg.textContent = 'The chart library did not load.'; return; }
  if (!candles.length) { msg.textContent = `No daily chart data for ${sym}`; msg.title = err || ''; return; }
  msg.textContent = ''; msg.title = '';
  const up = css('--up') || '#2f9e6b', dn = css('--down') || '#d9534f', grid = rgba(css('--border') || '#e1e4ec', 0.6);
  chart = LC.createChart($('ov-chart'), {
    autoSize: true,
    layout: { background: { type: 'solid', color: css('--panel') }, textColor: css('--muted'), fontFamily: css('--font'), fontSize: 11,
      panes: { separatorColor: css('--border'), separatorHoverColor: rgba(css('--accent') || '#3b5bdb', 0.25), enableResize: true } },
    grid: { vertLines: { color: grid }, horzLines: { color: grid } },
    rightPriceScale: { borderColor: css('--border'), scaleMargins: { top: 0.2, bottom: 0.2 } },
    timeScale: { borderColor: css('--border') },
    crosshair: { mode: LC.CrosshairMode.Normal },
  });
  const cs = chart.addSeries(LC.CandlestickSeries, { upColor: up, downColor: dn, borderUpColor: up, borderDownColor: dn, wickUpColor: up, wickDownColor: dn });
  cs.setData(candles);
  const vs = chart.addSeries(LC.HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
  vs.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
  vs.setData(candles.map((c) => ({ time: c.time, value: c.volume, color: rgba(c.close >= c.open ? up : dn, 0.3) })));
  const sma = (n) => { const o = []; let s = 0; candles.forEach((c, i) => { s += c.close; if (i >= n) s -= candles[i - n].close; if (i >= n - 1) o.push({ time: c.time, value: s / n }); }); return o; };
  const line = (color, n) => chart.addSeries(LC.LineSeries, { color, lineWidth: 2, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false }).setData(sma(n));
  line(css('--ma50'), 50); line(css('--ma200'), 200);

  // oscillators: each in its own panel under the price, with its own scale on the right
  const paneOf = (k) => 1 + osc.indexOf(k);
  const oscLine = (pane, color) => chart.addSeries(LC.LineSeries, { color, lineWidth: 1.5, priceLineVisible: false, crosshairMarkerVisible: false }, pane);
  let macd = null, rsi = null;
  if (ind.MACD) {
    macd = macdData(candles);
    const h = chart.addSeries(LC.HistogramSeries, { lastValueVisible: false, priceLineVisible: false }, paneOf('MACD'));
    h.setData(macd.filter((x) => x.hist != null).map((x) => ({ time: x.time, value: x.hist, color: rgba(x.hist >= 0 ? up : dn, 0.45) })));
    oscLine(paneOf('MACD'), css('--osc-blue')).setData(macd.filter((x) => x.macd != null).map((x) => ({ time: x.time, value: x.macd })));
    oscLine(paneOf('MACD'), css('--osc-amber')).setData(macd.filter((x) => x.signal != null).map((x) => ({ time: x.time, value: x.signal })));
  }
  if (ind.RSI) {
    rsi = rsiData(candles);
    const purple = css('--osc-purple');
    const zone = chart.addSeries(LC.BaselineSeries, { baseValue: { type: 'price', price: 30 },
      topFillColor1: rgba(purple, 0.12), topFillColor2: rgba(purple, 0.12), topLineColor: 'rgba(0,0,0,0)',
      bottomFillColor1: 'rgba(0,0,0,0)', bottomFillColor2: 'rgba(0,0,0,0)', bottomLineColor: 'rgba(0,0,0,0)',
      lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
      autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) }, paneOf('RSI'));
    zone.setData(candles.map((c) => ({ time: c.time, value: 70 })));
    const r = oscLine(paneOf('RSI'), purple);
    r.applyOptions({ autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) });
    r.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
    r.setData(rsi.filter((x) => x.value != null));
    [70, 30].forEach((v) => r.createPriceLine({ price: v, color: rgba(purple, 0.35), lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: true }));
  }
  chart.panes().forEach((pn, i) => pn.setStretchFactor(i === 0 ? 1 : OSC_STRETCH));

  const pad = (n) => String(n).padStart(2, '0');
  const key = (t) => (typeof t === 'object' ? `${t.year}-${pad(t.month)}-${pad(t.day)}` : t);
  const idx = new Map(candles.map((c, i) => [c.time, i]));
  const n2 = (v) => (v == null ? '—' : v.toFixed(2));
  const legend = (c) => {
    const i = idx.get(c.time), p = i > 0 ? candles[i - 1].close : c.open, ch = (c.close - p) / p * 100;
    $('ov-legend').innerHTML = `<b style="color:var(--text)">${esc(sym)}</b> D ${c.time} O ${f2(c.open)} H ${f2(c.high)} L ${f2(c.low)} C ${f2(c.close)} `
      + `<span class="${ch >= 0 ? 'up' : 'down'}">${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%</span><br><span class="k1">SMA 50</span> · <span class="k2">SMA 200</span>`
      + (macd ? `<br><span class="k4">MACD</span> ${n2(macd[i]?.macd)} · <span class="k5">Signal</span> ${n2(macd[i]?.signal)} · Hist <span class="${(macd[i]?.hist ?? 0) >= 0 ? 'up' : 'down'}">${n2(macd[i]?.hist)}</span>` : '')
      + (rsi ? `<br><span class="k3">RSI 14</span> ${rsi[i]?.value == null ? '—' : rsi[i].value.toFixed(1)}` : '');
  };
  legend(candles[candles.length - 1]);
  chart.subscribeCrosshairMove((p) => { const c = p.time && p.seriesData.get(cs); legend(c ? { ...c, time: key(p.time) } : candles[candles.length - 1]); });

  if (ind.VRVP) {
    vrvpDraw = () => drawVrvp(cs, up, dn);
    chart.timeScale().subscribeVisibleLogicalRangeChange(() => requestAnimationFrame(() => vrvpDraw && vrvpDraw()));
  }
  applyRange();
  if (vrvpDraw) requestAnimationFrame(vrvpDraw);
}

// ── VRVP: volume at price for the bars on screen, drawn from the left edge ──
const VRVP_ROWS = 48, VRVP_WIDTH = 0.28;   // price rows, and the longest row as a share of the chart width
function clearVrvp() { const cv = $('ov-vrvp'); cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); }
function drawVrvp(cs, up, dn) {
  if (!chart) return;
  const cv = $('ov-vrvp'), wrap = $('ov-chart-wrap'), dpr = window.devicePixelRatio || 1;
  const W = wrap.clientWidth, H = wrap.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const r = chart.timeScale().getVisibleLogicalRange(); if (!r) return;
  const bars = candles.slice(Math.max(0, Math.ceil(r.from)), Math.min(candles.length, Math.floor(r.to) + 1));
  if (!bars.length) return;
  const lo = Math.min(...bars.map((c) => c.low)), hi = Math.max(...bars.map((c) => c.high));
  if (!(hi > lo)) return;
  const step = (hi - lo) / VRVP_ROWS, upV = new Array(VRVP_ROWS).fill(0), dnV = new Array(VRVP_ROWS).fill(0);
  for (const c of bars) {   // spread each bar's volume evenly across the rows its high-low range covers
    const a = Math.min(VRVP_ROWS - 1, Math.floor((c.low - lo) / step)), b = Math.min(VRVP_ROWS - 1, Math.floor((c.high - lo) / step));
    const share = (c.volume || 0) / (b - a + 1), arr = c.close >= c.open ? upV : dnV;
    for (let k = a; k <= b; k++) arr[k] += share;
  }
  const tot = upV.map((v, k) => v + dnV[k]), max = Math.max(...tot), poc = tot.indexOf(max);
  if (!max) return;
  const plotW = W - chart.priceScale('right', 0).width();
  const paneH = chart.paneSize(0).height;   // keep the profile inside the price panel
  g.save(); g.beginPath(); g.rect(0, 0, W, paneH); g.clip();
  for (let k = 0; k < VRVP_ROWS; k++) {
    const y1 = cs.priceToCoordinate(lo + (k + 1) * step), y0 = cs.priceToCoordinate(lo + k * step);
    if (y1 == null || y0 == null) continue;
    const h = Math.max(1, y0 - y1 - 1), wUp = upV[k] / max * plotW * VRVP_WIDTH, wDn = dnV[k] / max * plotW * VRVP_WIDTH;
    g.fillStyle = rgba(up, k === poc ? 0.45 : 0.22); g.fillRect(0, y1, wUp, h);
    g.fillStyle = rgba(dn, k === poc ? 0.45 : 0.22); g.fillRect(wUp, y1, wDn, h);
  }
  // point of control: the price with the most volume
  const yp = cs.priceToCoordinate(lo + (poc + 0.5) * step);
  if (yp != null) { g.strokeStyle = 'rgba(232,163,23,.7)'; g.lineWidth = 1; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(0, yp); g.lineTo(plotW, yp); g.stroke(); g.setLineDash([]); }
  g.restore();
}

function applyRange() {
  if (!chart || !candles.length) return;
  const last = candles.length - 1, from = new Date(candles[last].time + 'T00:00:00');
  from.setMonth(from.getMonth() - RANGES[range]);
  const k = from.toISOString().slice(0, 10);
  let first = candles.findIndex((c) => c.time >= k); if (first < 0) first = 0;
  const ts = chart.timeScale(), barPx = Math.max((ts.width() - RIGHT_PAD_PX) / (last - first + 1), 0.5);
  ts.setVisibleLogicalRange({ from: first - 0.5, to: last + 0.5 + RIGHT_PAD_PX / barPx });
}
function setRange(r) {
  range = r; store('range', r);
  $('ov-rng').querySelectorAll('[data-r]').forEach((b) => b.classList.toggle('on', b.dataset.r === r));
  applyRange();
}
