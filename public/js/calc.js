// Calculator tab: the Buy-Write calculator, ported from the Options Dashboard (pages/calculators.html).
// Same formulas; market data comes from Strategy Lab's own data layer (tastytrade when logged in, else a model price).
import * as data from './data.js';
import { bsPrice, yearsTo, ivForExpiry, analyze } from './math.js';
import { conversionMath } from './strategies.js';

const $ = (id) => document.getElementById(id);
const num = (id) => { const v = parseFloat($(id).value); return isNaN(v) ? null : v; };
const f2 = (n) => (n == null || !isFinite(n) ? '—' : n.toFixed(2));
const usd = (n) => (n == null || !isFinite(n) ? '—' : (n < 0 ? '−$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = (n) => (n == null || !isFinite(n) ? '—' : n.toFixed(2) + '%');
const LS_KEY = 'sl-calc-bw';
// days to 4:00 pm on the date, rounded (the dashboard's DTE rule)
const dteOf = (s) => Math.round((new Date(s + 'T16:00:00') - Date.now()) / 86400000);
const bwDte = (s) => ($('bw-entry').value
  ? Math.round((new Date(s + 'T16:00:00') - new Date($('bw-entry').value + 'T16:00:00')) / 86400000)
  : dteOf(s));

let held = 'prem';       // which of premium / net debit was typed last
let chain = null, metrics = null, loaded = null;   // loaded = { ticker, S, exp, strike, call, put, bid, ask, source }
let result = null;
let onTrack = () => false;

function setHeld(which) {
  held = which;
  $('f-prem').classList.toggle('held', which === 'prem');
  $('f-debit').classList.toggle('held', which === 'debit');
}
function syncLinked() {
  const s = num('bw-stock'); if (s == null) return;
  if (held === 'prem') { const p = num('bw-prem'); if (p != null) $('bw-debit').value = (s - p).toFixed(2); }
  else { const d = num('bw-debit'); if (d != null) $('bw-prem').value = (s - d).toFixed(2); }
}
function entryChanged() {
  const on = !!$('bw-entry').value;
  $('bw-entry-clear').classList.toggle('hidden', !on);
  $('bw-entry-hint').classList.toggle('hidden', !on);
  $('bw-close-row').classList.toggle('hidden', !on);
  $('bw-dte-l').textContent = on ? 'Original DTE' : 'DTE';
  if ($('bw-expdate').value) $('bw-dte').value = bwDte($('bw-expdate').value);
  calc();
}
const show = (id, on) => $(id).classList.toggle('hidden', !on);
const cls = (id, c) => { $(id).className = c || ''; };

function calc() {
  save();
  const stock = num('bw-stock'), K = num('bw-strike'), d = num('bw-dte'), prem = num('bw-prem');
  const qty = Math.max(1, Math.round(num('bw-qty') || 1));
  const fees = num('bw-fees') || 0, tgt = num('bw-target') || 0;
  $('r-tgt-l').textContent = tgt;
  if (stock == null || K == null || prem == null || d == null || stock <= 0 || K <= 0 || d <= 0) {
    show('bw-res', false); show('bw-empty', true); result = null; $('bw-track').disabled = true; return;
  }
  show('bw-res', true); show('bw-empty', false);

  const shares = qty * 100;
  const debit = stock - prem;
  const cb = debit + fees / shares;                 // cost basis per share
  const ror = cb > 0 ? (K - cb) / cb * 100 : NaN;   // return if called
  const ann = ror * 365 / d;
  const profit = (K - cb) * shares;
  const be = cb;
  const dsp = (stock - be) / stock * 100;
  const itm = K < stock;
  const mny = Math.abs(stock - K) / stock * 100;
  const intr = Math.max(stock - K, 0), extr = prem - intr;
  const stat = cb > 0 ? (Math.min(stock, K) - cb) / cb * 100 : NaN;
  const statAnn = stat * 365 / d;
  result = { stock, K, prem, d, cb, ror, ann, dsp, tgt, qty };
  $('bw-track').disabled = !isFinite(ann);

  const annCls = !isFinite(ann) ? '' : ann >= tgt ? 'up' : ann > 0 ? 'warn' : 'down';
  $('r-ann').textContent = pct(ann); cls('r-ann', 'big ' + annCls);
  $('r-ror').textContent = pct(ror); cls('r-ror', 'mid ' + (ror < 0 ? 'down' : ''));
  $('r-profit').textContent = usd(profit); cls('r-profit', 'mid ' + (profit < 0 ? 'down' : ''));
  const v = $('r-verdict');
  if (tgt > 0 && isFinite(ann)) {
    v.classList.remove('hidden');
    v.className = 'verdict ' + (ann >= tgt ? 'ok' : 'no');
    v.textContent = ann >= tgt ? `✓ meets ${tgt}% target` : `✗ below ${tgt}% target`;
  } else v.className = 'verdict hidden';

  $('r-debit').textContent = '$' + f2(debit);
  $('r-cb').textContent = '$' + f2(cb);
  $('r-be').textContent = '$' + f2(be);
  $('r-dsp').textContent = pct(dsp); cls('r-dsp', dsp < 0 ? 'down' : '');
  $('r-cap').textContent = usd(cb * shares);
  $('r-shares').textContent = shares.toLocaleString();
  $('r-mny-l').textContent = K === stock ? 'At the money' : itm ? '% ITM (cushion to stay called)' : '% OTM (upside to strike)';
  $('r-mny').textContent = K === stock ? '0.00%' : pct(mny);
  $('r-dte').textContent = Math.round(d);
  const entry = $('bw-entry').value, expd = $('bw-expdate').value;
  $('r-dte-l').textContent = entry ? 'Original DTE (entry → exp)' : 'Days to expiration';
  show('r-left-row', !!(entry && expd));
  if (entry && expd) $('r-left').textContent = Math.max(0, dteOf(expd));
  const perDay = profit / d;
  $('r-perday').textContent = usd(perDay); cls('r-perday', perDay < 0 ? 'down' : '');

  // Close early: needs an entry date + expiration (to know days held) and a close value
  const close = num('bw-close');
  if (entry && expd && close != null && close > 0) {
    const left = Math.max(0, dteOf(expd));
    const heldD = Math.max(1, Math.round(d) - left);
    const clPl = (close - cb) * shares;
    const clRor = (close - cb) / cb * 100, clAnn = clRor * 365 / heldD;
    const leftSh = K - close, leftAnn = left > 0 ? leftSh / close * 100 * 365 / left : NaN;
    show('close-blk', true);
    $('r-held-l').textContent = heldD; $('r-orig-l').textContent = Math.round(d);
    $('r-held').textContent = heldD;
    $('r-pace').textContent = usd(perDay * heldD);
    $('r-cl-pl').textContent = usd(clPl); cls('r-cl-pl', clPl < 0 ? 'down' : 'up');
    $('r-cl-perday').textContent = usd(clPl / heldD); cls('r-cl-perday', clPl < 0 ? 'down' : (clPl / heldD >= perDay ? 'up' : 'warn'));
    $('r-cl-ror').textContent = pct(clRor);
    $('r-cl-ann').textContent = pct(clAnn); cls('r-cl-ann', clAnn >= ann ? 'up' : clAnn > 0 ? 'warn' : 'down');
    $('r-cl-cap').textContent = profit > 0 ? pct(clPl / profit * 100) : '—';
    $('r-cl-left').textContent = usd(leftSh * shares);
    $('r-cl-left-ann').textContent = pct(leftAnn); cls('r-cl-left-ann', !isFinite(leftAnn) ? '' : leftAnn >= tgt ? 'up' : 'warn');
    let note = clPl <= 0
      ? `Closing now would be a loss of <b>${usd(-clPl)}</b>.`
      : clAnn > ann
        ? `You're ahead of pace: closing now annualizes <b>${pct(clAnn)}</b> vs <b>${pct(ann)}</b> if held to expiration.`
        : `You're behind pace: closing now annualizes <b>${pct(clAnn)}</b> vs <b>${pct(ann)}</b> if held to expiration.`;
    if (isFinite(leftAnn)) note += leftAnn < tgt
      ? ` Staying in earns only <b>${pct(leftAnn)}</b> annualized on the ${usd(close * shares)} you'd free up, below your ${tgt}% target, so closing and redeploying may be better.`
      : ` Staying in still earns <b>${pct(leftAnn)}</b> annualized on the ${usd(close * shares)} you'd free up, at or above your ${tgt}% target.`;
    $('r-cl-note').innerHTML = note;
  } else show('close-blk', false);
  $('r-intr').textContent = '$' + f2(intr);
  $('r-extr').textContent = '$' + f2(extr); cls('r-extr', extr < 0 ? 'down' : '');
  $('r-static').textContent = pct(stat);
  $('r-static-ann').textContent = pct(statAnn);

  // Compare with selling the put at the same strike / expiration (no fees)
  const put = num('bw-put'), vp = $('r-vs-put');
  if (put != null && put > 0 && put < K) {
    const pRor = put / (K - put) * 100, pAnn = pRor * 365 / d;
    const edgeAnn = ann - pAnn, edgeSh = (K - cb) - put;
    const c = edgeAnn > 0.005 ? 'up' : edgeAnn < -0.005 ? 'down' : '';
    show('put-cmp', true);
    $('r-put-k').textContent = K;
    $('r-put').textContent = '$' + f2(put);
    $('r-put-be').textContent = '$' + f2(K - put);
    $('r-put-ror').textContent = pct(pRor);
    $('r-put-ann').textContent = pct(pAnn);
    $('r-edge-ann').textContent = (edgeAnn >= 0 ? '+' : '−') + f2(Math.abs(edgeAnn)) + ' pts'; cls('r-edge-ann', c);
    $('r-edge-sh').textContent = (edgeSh < 0 ? '−$' : '+$') + f2(Math.abs(edgeSh)); cls('r-edge-sh', c);
    vp.className = 'verdict ' + (edgeAnn > 0 ? 'ok' : 'no');
    vp.textContent = `${edgeAnn >= 0 ? '+' : '−'}${f2(Math.abs(edgeAnn))} pts vs put`;
    $('r-put-note').innerHTML = edgeAnn > 0
      ? `The buy-write earns <b>$${f2(edgeSh)}</b> more per share than the put (${usd(edgeSh * shares)} total) and annualizes <b>${f2(edgeAnn)} pts</b> higher.`
      : 'The put pays as much or more for the same strike and date, with no shares to buy. Selling the put may be the better trade here.';
  } else { show('put-cmp', false); vp.className = 'verdict hidden'; }

  // Highest net debit that still earns the target if called: cb = K / (1 + tgt/100 × d/365)
  if (tgt > 0) {
    const maxCb = K / (1 + tgt / 100 * d / 365);
    const maxDebit = maxCb - fees / shares;
    const minPrem = stock - maxDebit;
    $('r-max-debit').textContent = '$' + f2(maxDebit);
    $('r-min-prem').textContent = '$' + f2(minPrem);
    const room = maxDebit - debit;
    $('r-tgt-note').innerHTML = Math.abs(room) < 0.005 ? 'Right at the target.'
      : room > 0 ? `Your net debit is <b>$${f2(room)}</b> under the max, so you have room to pay a little more.`
        : `Your net debit is <b>$${f2(-room)}</b> over the max. A limit of <b>$${f2(maxDebit)}</b> or lower gets you to ${tgt}%.`;
  } else { $('r-max-debit').textContent = '—'; $('r-min-prem').textContent = '—'; $('r-tgt-note').textContent = ''; }
}

// ---------- market data (optional) ----------
function status(msg, err) { const s = $('bw-status'); s.textContent = msg || ''; s.style.color = err ? 'var(--down)' : ''; }
const fmtExp = (d) => new Date(d + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' });

async function loadTicker() {
  const t = $('bw-ticker').value.trim().toUpperCase();
  if (!t) { status('enter a ticker', true); return; }
  $('bw-ticker').value = t;
  status('loading…'); $('bw-quote-chips').innerHTML = '';
  try {
    const prices = await data.underlyingPrices([t]);
    const S = prices.get(t)?.last;
    if (!S) throw new Error('no quote');
    $('bw-stock').value = S.toFixed(2); syncLinked();
    [chain, metrics] = await Promise.all([data.getChain(t), data.getMetrics([t]).then((m) => m?.[t] || null).catch(() => null)]);
    loaded = { ticker: t, S };
    const exps = (chain?.expirations || []).filter((e) => dteOf(e.date) > 0);
    const sel = $('bw-exp');
    sel.innerHTML = '<option value="">—</option>' + exps.map((e) => `<option value="${e.date}">${fmtExp(e.date)} · ${dteOf(e.date)}d</option>`).join('');
    sel.disabled = !exps.length;
    $('bw-strike-sel').innerHTML = '<option value="">—</option>'; $('bw-strike-sel').disabled = true;
    status(`${t} $${S.toFixed(2)}`);
    calc();
  } catch (e) { status(`${t}: ${e.message}`, true); }
}
function fillStrikes() {
  const d = $('bw-exp').value, sel = $('bw-strike-sel');
  sel.innerHTML = '<option value="">—</option>'; sel.disabled = true;
  $('bw-quote-chips').innerHTML = '';
  if (!d || !chain) return;
  $('bw-expdate').value = d; $('bw-dte').value = bwDte(d); calc();
  const exp = chain.expirations.find((e) => e.date === d);
  const stock = num('bw-stock') || 0;
  const strikes = (exp?.strikes || []).map((s) => ({ k: s.strike, call: s.call || '', put: s.put || '', st: s.callStreamer || '' })).sort((a, b) => a.k - b.k);
  // default to the first strike 10% or more below the stock (the scan's Min % ITM)
  const pick = strikes.filter((s) => s.k <= stock * 0.9).pop() || strikes[0];
  sel.innerHTML = '<option value="">—</option>' + strikes.map((s) => `<option value="${s.k}" data-call="${s.call}" data-put="${s.put}" data-st="${s.st}">${s.k}${s.k < stock ? '' : ' (OTM)'}</option>`).join('');
  sel.disabled = !strikes.length;
  if (pick) { sel.value = String(pick.k); loadCall(); }
}
async function loadCall() {
  const sel = $('bw-strike-sel'), opt = sel.selectedOptions[0];
  $('bw-quote-chips').innerHTML = '';
  if (!opt || !opt.value) return;
  const K = parseFloat(opt.value), exp = $('bw-exp').value, stock = num('bw-stock') || 0;
  $('bw-strike').value = opt.value; calc();
  status('loading call…');
  try {
    let bid, ask, putMid = null, source = 'live';
    const q = data.live() && opt.dataset.call
      ? await fetch('/api/option-quotes?symbols=' + encodeURIComponent([opt.dataset.call, opt.dataset.put].filter(Boolean).join(','))).then((r) => r.json()).catch(() => [])
      : [];
    const cq = q.find((x) => x.symbol === opt.dataset.call), pq = q.find((x) => x.symbol === opt.dataset.put);
    if (cq && isFinite(cq.bid) && isFinite(cq.ask) && cq.ask > 0) {
      bid = cq.bid; ask = cq.ask;
      if (pq && isFinite(pq.bid) && isFinite(pq.ask) && pq.ask > 0) putMid = (pq.bid + pq.ask) / 2;
    } else {
      // no tastytrade quote: Black-Scholes at the expiration's IV
      const iv = ivForExpiry(metrics, exp);
      if (!(iv > 0)) throw new Error('no option quote (add a tastytrade login under Settings for real prices)');
      const T = yearsTo(exp);
      bid = ask = bsPrice('C', stock, K, T, iv);
      putMid = bsPrice('P', stock, K, T, iv);
      source = 'model';
    }
    $('bw-put').value = putMid != null ? putMid.toFixed(2) : '';
    const mid = (bid + ask) / 2;
    loaded = { ...loaded, exp, strike: K, call: opt.dataset.call, streamer: opt.dataset.st || undefined, bid, ask, source };
    const chips = source === 'model' ? [['Model', mid]] : [['Bid', bid], ['Mid', mid], ['Ask', ask]];
    $('bw-quote-chips').innerHTML = chips.map(([l, v]) =>
      `<button class="chip" data-v="${v.toFixed(2)}" title="Use as premium (net debit ${(stock - v).toFixed(2)})">${l}<b>${v.toFixed(2)}</b></button>`).join('')
      + `<span class="hint" style="align-self:center;margin:0">click to use · net debit at ${source === 'model' ? 'model' : 'mid'} ${(stock - mid).toFixed(2)}</span>`;
    usePrem(+mid.toFixed(2));
    status(`${loaded.ticker} $${stock.toFixed(2)} · ${opt.value}C` + (source === 'model' ? ' · model price' : ''));
  } catch (e) { status(e.message, true); }
}
function usePrem(v) { $('bw-prem').value = v.toFixed(2); setHeld('prem'); syncLinked(); calc(); }

// ---------- Track idea: hand the trade to the Idea Tracker ----------
function track() {
  if (!result) return;
  const exp = $('bw-expdate').value;
  const ticker = ($('bw-ticker').value || '').trim().toUpperCase();
  if (!ticker || !exp) { status('Track needs a ticker and an expiration date', true); return; }
  const { stock, K, prem, d, cb, ror, ann, dsp } = result;
  const fromChain = loaded && loaded.ticker === ticker && loaded.exp === exp && loaded.strike === K;
  const iv = ivForExpiry(metrics, exp);
  const legs = [{ type: 'S', strike: 0, qty: 1, price: stock }, { type: 'C', strike: K, qty: -1, price: prem,
    symbol: fromChain ? loaded.call : undefined, streamer: fromChain ? loaded.streamer : undefined, bid: fromChain ? loaded.bid : undefined, ask: fromChain ? loaded.ask : undefined }];
  const net = stock - prem, m = 100;
  const pop = iv > 0 ? analyze(legs, net, stock, iv, yearsTo(exp)).pop : null;
  const it = {
    strategyId: 'calc-bw', strategyName: 'Buy-Write calculator', template: 'buy_write', symbol: ticker, expiry: exp, dte: Math.round(d), multiplier: m,
    S: stock, net, credit: 0, debit: net, iv: iv || null, em: null, ivRank: metrics?.ivRank ?? null, pop,
    maxGain: (K - cb) * m, maxLoss: cb * m, annual: ann / 100, protection: dsp / 100, extrinsic: prem - Math.max(0, stock - K), ifCalled: ror / 100,
    breakevens: [cb], rr: cb > 0 ? (K - cb) / cb : null, priceSource: fromChain ? loaded.source : 'manual', earnings: metrics?.earnings || null, legs,
  };
  const ok = onTrack(it);
  $('bw-track').textContent = ok ? 'Tracked ✓' : 'Already tracked';
  setTimeout(() => { $('bw-track').textContent = 'Track idea'; }, 2500);
}

// ---------- remember the last inputs (this browser) ----------
const SAVE_IDS = ['bw-ticker', 'bw-stock', 'bw-strike', 'bw-prem', 'bw-debit', 'bw-put', 'bw-entry', 'bw-close', 'bw-expdate', 'bw-dte', 'bw-qty', 'bw-fees', 'bw-target'];
function save() { try { const o = { held }; SAVE_IDS.forEach((id) => { o[id] = $(id).value; }); localStorage.setItem(LS_KEY, JSON.stringify(o)); } catch { /* full */ } }
function restore() {
  try {
    const o = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); if (!o) return;
    SAVE_IDS.forEach((id) => { if (o[id] != null) $(id).value = o[id]; });
    setHeld(o.held === 'debit' ? 'debit' : 'prem');
    if ($('bw-expdate').value) $('bw-dte').value = bwDte($('bw-expdate').value);   // DTE moves with the calendar
  } catch { /* bad save */ }
}
function reset() {
  ['bw-ticker', 'bw-stock', 'bw-strike', 'bw-prem', 'bw-debit', 'bw-put', 'bw-entry', 'bw-close', 'bw-expdate', 'bw-dte'].forEach((id) => { $(id).value = ''; });
  $('bw-qty').value = 1; $('bw-fees').value = 0; $('bw-target').value = 12;
  $('bw-exp').innerHTML = '<option value="">—</option>'; $('bw-exp').disabled = true;
  $('bw-strike-sel').innerHTML = '<option value="">—</option>'; $('bw-strike-sel').disabled = true;
  $('bw-quote-chips').innerHTML = ''; chain = null; metrics = null; loaded = null; status('');
  setHeld('prem'); entryChanged();
}

// =================== Conversion calculator (the dashboard's, same math as the Conversion scan) ===================
const CV_LS = 'sl-calc-conv';
let cvHeld = 'legs';    // 'legs' = net debit from stock / put / call, 'debit' = typed directly
let cvChain = null, cvMetrics = null, cvDiv = { amt: 0, ex: null, est: false }, cvLoaded = null, cvResult = null;

function cvSetHeld(w) { cvHeld = w; $('cv-f-debit').classList.toggle('held', w === 'debit'); }
function cvSync() {
  if (cvHeld !== 'legs') return;
  const s = num('cv-stock'), p = num('cv-put'), c = num('cv-call');
  if (s != null && p != null && c != null) $('cv-debit').value = (s + p - c).toFixed(2);
}
function cvCalc() {
  cvSave();
  const K = num('cv-strike'), D = num('cv-debit'), d = num('cv-dte');
  const div = num('cv-div') || 0, qty = Math.max(1, Math.round(num('cv-qty') || 1));
  const fees = num('cv-fees') || 0, rf = num('cv-rf') || 0, mr = num('cv-mrate') || 0, tgt = num('cv-target') || 0;
  const margin = $('cv-funding').value === 'margin';
  $('cv-tgt-l').textContent = tgt; $('cv-rf-l').textContent = rf;
  if (K == null || D == null || d == null || K <= 0 || D <= 0 || d <= 0) {
    show('cv-res', false); show('cv-empty', true); cvResult = null; $('cv-track').disabled = true; return;
  }
  show('cv-res', true); show('cv-empty', false);
  const c = conversionMath({ K, D, d, div, fees, funding: margin ? 'margin' : 'cash', marginRate: mr, rf });
  const { cost, bp, interest, annCash, annBp, profit, ror, ann, excess } = c;
  cvResult = { K, D, d, ror, ann, tgt, div, fees, qty, c };
  $('cv-track').disabled = !isFinite(ann);

  $('cv-ann-l').textContent = margin ? 'Annualized (margin, on BP)' : 'Annualized (cash)';
  $('cv-r-ann').textContent = pct(ann); cls('cv-r-ann', 'big ' + (ann >= tgt ? 'up' : excess > 0 ? 'warn' : 'down'));
  $('cv-r-pl').textContent = usd(profit * qty); cls('cv-r-pl', 'mid ' + (profit < 0 ? 'down' : ''));
  $('cv-r-rf').textContent = (excess >= 0 ? '+' : '−') + f2(Math.abs(excess)) + ' pts'; cls('cv-r-rf', 'mid ' + (excess > 0 ? 'up' : 'down'));
  const v = $('cv-r-verdict');
  if (tgt > 0) { v.className = 'verdict ' + (ann >= tgt ? 'ok' : 'no'); v.textContent = ann >= tgt ? `✓ meets ${tgt}% target` : `✗ below ${tgt}% target`; }
  else v.className = 'verdict hidden';

  $('cv-r-debit').textContent = '$' + f2(D);
  $('cv-r-worth').textContent = '$' + f2(K + div);
  $('cv-r-psh').textContent = (profit < 0 ? '−$' : '$') + f2(Math.abs(profit / 100)); cls('cv-r-psh', profit < 0 ? 'down' : '');
  $('cv-r-ror').textContent = pct(ror);
  $('cv-r-anncash').textContent = pct(annCash);
  $('cv-r-annbp').textContent = pct(annBp);
  $('cv-r-cap-l').textContent = margin ? 'Buying power used (≈50%)' : 'Capital required';
  $('cv-r-cap').textContent = usd((margin ? bp : cost) * qty);
  $('cv-r-int').textContent = margin ? usd(interest * qty) : '— (cash)';
  $('cv-r-div').textContent = div ? usd(div * 100 * qty) : '—';
  $('cv-r-fees').textContent = usd(fees * qty);
  $('cv-r-dte').textContent = Math.round(d);
  $('cv-r-shares').textContent = (qty * 100).toLocaleString();

  // Highest net debit that still earns rate r (annual %), per the Funding setting
  const maxDebit = (r) => (margin
    ? ((K + div) * 100 - fees) / (100 + 50 * mr / 100 * d / 360 + 50 * r / 100 * d / 365)
    : ((K + div) * 100 - fees) / (100 + 100 * r / 100 * d / 365));
  const mt = maxDebit(tgt), mrf = maxDebit(rf);
  $('cv-r-max-tgt').textContent = '$' + f2(mt);
  $('cv-r-max-rf').textContent = '$' + f2(mrf);
  const room = mt - D;
  $('cv-r-note').innerHTML = tgt <= 0 ? '' : Math.abs(room) < 0.005 ? 'Right at the target.'
    : room > 0 ? `Your net debit is <b>$${f2(room)}</b> under the max for ${tgt}%.`
      : `Your net debit is <b>$${f2(-room)}</b> over the max. A limit of <b>$${f2(mt)}</b> or lower gets you to ${tgt}%.`;
  const w = [];
  if (profit <= 0) w.push('⚠ No locked profit at this net debit: you pay more than the position is worth at expiration.');
  const st = num('cv-stock'), call = num('cv-call');
  if (div > 0 && st != null && call != null) {
    const callExt = call - Math.max(0, st - K);
    if (callExt < div) w.push(`⚠ Early assignment risk: the call's time value ($${f2(callExt)}) is less than the dividend ($${f2(div)}). The call may be exercised the day before the ex-date and you'd miss the dividend.`);
  }
  if (cvDiv.ex && div > 0) w.push(`Dividend ex-date ${cvDiv.ex}${cvDiv.est ? ' (projected)' : ''}.`);
  $('cv-r-warn').innerHTML = w.join('<br>');
}
function cvStatus(msg, err) { const s = $('cv-status'); s.textContent = msg || ''; s.style.color = err ? 'var(--down)' : ''; }
// the dividend counts only if the ex-date falls before expiration (you hold the shares on it)
function cvApplyDiv() {
  const exp = $('cv-expdate').value;
  if (!cvDiv.ex || !exp) return;
  $('cv-div').value = cvDiv.ex < exp && cvDiv.amt ? cvDiv.amt.toFixed(2) : '0';
}
async function cvLoadTicker() {
  const t = $('cv-ticker').value.trim().toUpperCase();
  if (!t) { cvStatus('enter a ticker', true); return; }
  $('cv-ticker').value = t;
  cvStatus('loading…'); $('cv-quote-chips').innerHTML = '';
  try {
    const q = (await data.underlyingPrices([t])).get(t);
    const S = q?.bid > 0 && q?.ask > 0 ? (q.bid + q.ask) / 2 : q?.last;
    if (!S) throw new Error('no quote');
    $('cv-stock').value = S.toFixed(2);
    [cvChain, cvMetrics] = await Promise.all([data.getChain(t), data.getMetrics([t]).then((m) => m?.[t] || null).catch(() => null)]);
    const dv = cvMetrics?.dividend;
    cvDiv = dv ? { amt: dv.amount || 0, ex: dv.exDate, est: !!dv.estimated } : { amt: 0, ex: null, est: false };
    cvLoaded = { ticker: t, S };
    const exps = (cvChain?.expirations || []).filter((e) => dteOf(e.date) > 0);
    $('cv-exp').innerHTML = '<option value="">—</option>' + exps.map((e) => `<option value="${e.date}">${fmtExp(e.date)} · ${dteOf(e.date)}d</option>`).join('');
    $('cv-exp').disabled = !exps.length;
    $('cv-strike-sel').innerHTML = '<option value="">—</option>'; $('cv-strike-sel').disabled = true;
    cvStatus(`${t} $${S.toFixed(2)}` + (cvDiv.ex ? ` · ex-div ${cvDiv.ex}${cvDiv.est ? ' (proj.)' : ''} $${cvDiv.amt.toFixed(2)}` : ''));
    cvSetHeld('legs'); cvSync(); cvCalc();
  } catch (e) { cvStatus(`${t}: ${e.message}`, true); }
}
function cvFillStrikes() {
  const d = $('cv-exp').value, sel = $('cv-strike-sel');
  sel.innerHTML = '<option value="">—</option>'; sel.disabled = true; $('cv-quote-chips').innerHTML = '';
  if (!d || !cvChain) return;
  $('cv-expdate').value = d; $('cv-dte').value = dteOf(d); cvApplyDiv(); cvCalc();
  const exp = cvChain.expirations.find((e) => e.date === d);
  const stock = num('cv-stock') || 0;
  const strikes = (exp?.strikes || []).map((s) => ({ k: s.strike, call: s.call || '', put: s.put || '', cs: s.callStreamer || '', ps: s.putStreamer || '' })).sort((a, b) => a.k - b.k);
  sel.innerHTML = '<option value="">—</option>' + strikes.map((s) =>
    `<option value="${s.k}" data-call="${s.call}" data-put="${s.put}" data-cs="${s.cs}" data-ps="${s.ps}">${s.k}${s.k <= stock ? '' : ' (OTM)'}</option>`).join('');
  sel.disabled = !strikes.length;
  // default: the highest strike at or below the stock (the scan's ITM-only default)
  const pick = strikes.filter((s) => s.k <= stock).pop() || strikes[0];
  if (pick) { sel.value = String(pick.k); cvLoadLegs(); }
}
async function cvLoadLegs() {
  const opt = $('cv-strike-sel').selectedOptions[0];
  $('cv-quote-chips').innerHTML = '';
  if (!opt || !opt.value) return;
  const K = parseFloat(opt.value), exp = $('cv-exp').value, s = num('cv-stock') || 0;
  $('cv-strike').value = opt.value; cvCalc();
  cvStatus('loading legs…');
  try {
    let pb, pa, cb, ca, source = 'live', oi = null, volume = null;
    const q = data.live() && opt.dataset.call && opt.dataset.put
      ? await fetch('/api/option-quotes?symbols=' + encodeURIComponent([opt.dataset.put, opt.dataset.call].join(','))).then((r) => r.json()).catch(() => [])
      : [];
    const pq = q.find((x) => x.symbol === opt.dataset.put), cq = q.find((x) => x.symbol === opt.dataset.call);
    if (pq && cq && isFinite(pq.ask) && isFinite(cq.bid)) {
      pb = pq.bid; pa = pq.ask; cb = cq.bid; ca = cq.ask;
      oi = pq.oi != null && cq.oi != null ? Math.min(pq.oi, cq.oi) : null; volume = (pq.volume || 0) + (cq.volume || 0);
    } else {
      const iv = ivForExpiry(cvMetrics, exp);
      if (!(iv > 0)) throw new Error('no option quotes (add a tastytrade login under Settings for real prices)');
      const T = yearsTo(exp);
      pb = pa = bsPrice('P', s, K, T, iv); cb = ca = bsPrice('C', s, K, T, iv); source = 'model';
    }
    const pm = (pb + pa) / 2, cm = (cb + ca) / 2;
    cvLoaded = { ...cvLoaded, exp, strike: K, put: opt.dataset.put, call: opt.dataset.call, ps: opt.dataset.ps, cs: opt.dataset.cs, pb, pa, cb, ca, oi, volume, source };
    $('cv-put').value = pm.toFixed(2); $('cv-call').value = cm.toFixed(2);
    cvSetHeld('legs'); cvSync(); cvCalc();
    $('cv-quote-chips').innerHTML = source === 'model'
      ? `<span class="hint" style="margin:0">model prices: put ${pm.toFixed(2)} · call ${cm.toFixed(2)} · net debit ${(s + pm - cm).toFixed(2)}</span>`
      : `<span class="chip">Put<b>${pb.toFixed(2)} / ${pa.toFixed(2)}</b></span><span class="chip">Call<b>${cb.toFixed(2)} / ${ca.toFixed(2)}</b></span>`
        + `<span class="hint" style="align-self:center;margin:0">bid / ask · net debit at mid ${(s + pm - cm).toFixed(2)}</span>`;
    cvStatus(`${cvLoaded.ticker} $${s.toFixed(2)} · ${opt.value} conversion` + (source === 'model' ? ' · model prices' : ''));
  } catch (e) { cvStatus(e.message, true); }
}
function cvTrack() {
  const r = cvResult; if (!r) return;
  const exp = $('cv-expdate').value, ticker = ($('cv-ticker').value || '').trim().toUpperCase();
  const S = num('cv-stock'), put = num('cv-put'), call = num('cv-call');
  if (!ticker || !exp || S == null || put == null || call == null) { cvStatus('Track needs a ticker, an expiration date and the stock, put and call prices', true); return; }
  const L = cvLoaded && cvLoaded.ticker === ticker && cvLoaded.exp === exp && cvLoaded.strike === r.K ? cvLoaded : null;
  const legs = [{ type: 'S', strike: 0, qty: 1, price: S },
    { type: 'P', strike: r.K, qty: 1, price: put, symbol: L?.put, streamer: L?.ps || undefined, bid: L?.pb, ask: L?.pa },
    { type: 'C', strike: r.K, qty: -1, price: call, symbol: L?.call, streamer: L?.cs || undefined, bid: L?.cb, ask: L?.ca }];
  const net = S + put - call;
  const metrics = L ? cvMetrics : null;
  onTrack({
    strategyId: 'calc-conv', strategyName: 'Conversion calculator', template: 'conversion', symbol: ticker, expiry: exp, dte: Math.round(r.d), multiplier: 100,
    S, net, credit: 0, debit: net, iv: ivForExpiry(metrics, exp) || null, em: null, ivRank: metrics?.ivRank ?? null, pop: r.c.profit > 0 ? 1 : 0,
    maxGain: r.c.profit, maxLoss: r.c.profit < 0 ? -r.c.profit : 0, annual: r.ann / 100, rr: r.ror / 100, breakevens: [net],
    priceSource: L ? L.source : 'manual', earnings: metrics?.earnings || null, legs,
  }) ? ($('cv-track').textContent = 'Tracked ✓') : ($('cv-track').textContent = 'Already tracked');
  setTimeout(() => { $('cv-track').textContent = 'Track idea'; }, 2500);
}
const CV_IDS = ['cv-ticker', 'cv-stock', 'cv-strike', 'cv-put', 'cv-call', 'cv-debit', 'cv-expdate', 'cv-dte', 'cv-div', 'cv-qty', 'cv-fees', 'cv-funding', 'cv-rf', 'cv-mrate', 'cv-target'];
function cvSave() { try { const o = { held: cvHeld }; CV_IDS.forEach((id) => { o[id] = $(id).value; }); localStorage.setItem(CV_LS, JSON.stringify(o)); } catch { /* full */ } }
function cvRestore() {
  try {
    const o = JSON.parse(localStorage.getItem(CV_LS) || 'null'); if (!o) return;
    CV_IDS.forEach((id) => { if (o[id] != null) $(id).value = o[id]; });
    cvSetHeld(o.held === 'debit' ? 'debit' : 'legs');
    if ($('cv-expdate').value) $('cv-dte').value = dteOf($('cv-expdate').value);
  } catch { /* bad save */ }
}
function cvReset() {
  ['cv-ticker', 'cv-stock', 'cv-strike', 'cv-put', 'cv-call', 'cv-debit', 'cv-expdate', 'cv-dte'].forEach((id) => { $(id).value = ''; });
  $('cv-div').value = 0; $('cv-qty').value = 1; $('cv-fees').value = 2; $('cv-funding').value = 'cash';
  $('cv-rf').value = 3.7; $('cv-mrate').value = 8; $('cv-target').value = 12;
  $('cv-exp').innerHTML = '<option value="">—</option>'; $('cv-exp').disabled = true;
  $('cv-strike-sel').innerHTML = '<option value="">—</option>'; $('cv-strike-sel').disabled = true;
  $('cv-quote-chips').innerHTML = ''; cvChain = null; cvMetrics = null; cvLoaded = null; cvDiv = { amt: 0, ex: null, est: false }; cvStatus('');
  cvSetHeld('legs'); cvCalc();
}
function showCalc(name) {
  document.querySelectorAll('#calc-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.calc === name));
  document.querySelectorAll('#tab-calc .calc-grid').forEach((g) => g.classList.toggle('hidden', g.id !== 'calc-' + name));
  localStorage.setItem('sl-calc-tab', name);
}

export function initCalc({ trackIdea }) {
  onTrack = trackIdea;
  $('calc-tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) showCalc(b.dataset.calc); };
  showCalc(localStorage.getItem('sl-calc-tab') === 'conv' ? 'conv' : 'bw');
  ['cv-stock', 'cv-put', 'cv-call'].forEach((id) => $(id).addEventListener('input', () => { cvSetHeld('legs'); cvSync(); cvCalc(); }));
  $('cv-debit').addEventListener('input', () => { cvSetHeld('debit'); cvCalc(); });
  $('cv-expdate').addEventListener('input', () => { const v = $('cv-expdate').value; if (v) $('cv-dte').value = dteOf(v); cvApplyDiv(); cvCalc(); });
  $('cv-dte').addEventListener('input', () => { $('cv-expdate').value = ''; cvCalc(); });
  ['cv-strike', 'cv-div', 'cv-qty', 'cv-fees', 'cv-funding', 'cv-rf', 'cv-mrate', 'cv-target'].forEach((id) => $(id).addEventListener('input', cvCalc));
  $('cv-funding').addEventListener('change', cvCalc);
  $('cv-ticker').addEventListener('keydown', (e) => { if (e.key === 'Enter') cvLoadTicker(); });
  $('cv-load').onclick = cvLoadTicker;
  $('cv-exp').onchange = cvFillStrikes;
  $('cv-strike-sel').onchange = cvLoadLegs;
  $('cv-reset').onclick = cvReset;
  $('cv-track').onclick = cvTrack;
  cvSetHeld('legs'); cvRestore(); cvCalc();
  $('bw-prem').addEventListener('input', () => { setHeld('prem'); syncLinked(); calc(); });
  $('bw-debit').addEventListener('input', () => { setHeld('debit'); syncLinked(); calc(); });
  $('bw-stock').addEventListener('input', () => { syncLinked(); calc(); });
  $('bw-expdate').addEventListener('input', () => { const v = $('bw-expdate').value; if (v) $('bw-dte').value = bwDte(v); calc(); });
  $('bw-entry').addEventListener('input', entryChanged);
  $('bw-entry-clear').onclick = () => { $('bw-entry').value = ''; entryChanged(); };
  $('bw-dte').addEventListener('input', () => { $('bw-expdate').value = ''; calc(); });
  ['bw-strike', 'bw-qty', 'bw-fees', 'bw-target', 'bw-put', 'bw-close'].forEach((id) => $(id).addEventListener('input', calc));
  $('bw-ticker').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadTicker(); });
  $('bw-load').onclick = loadTicker;
  $('bw-exp').onchange = fillStrikes;
  $('bw-strike-sel').onchange = loadCall;
  $('bw-quote-chips').onclick = (e) => { const b = e.target.closest('.chip'); if (b) usePrem(+b.dataset.v); };
  $('bw-reset').onclick = reset;
  $('bw-track').onclick = track;
  restore(); setHeld(held); entryChanged();
}
