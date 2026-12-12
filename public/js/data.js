// Market data for the app: status, metrics, chains, underlying prices and option prices,
// live from tastytrade (REST via the local server + DXLink) or modeled from free data.
import { DxLink } from './dxlink.js';
import { stockStats } from './screen.js';
import { bsPrice, bsDelta, yearsTo, ivForExpiry, expectedMove, payoffAt, expiryTime } from './math.js';
import { TEMPLATES, RANGE_MODE, LEVERAGED_ETFS, pickExpiration, buildLegs, deltaCandidates, deltaRange, evaluate, legPrice } from './strategies.js';

export let status = { mode: 'free' };
const dx = new DxLink();

async function getJSON(url) {
  const r = await fetch(url);
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.error || `${url} -> ${r.status}`);
  return j;
}
export async function loadStatus() { status = await getJSON('/api/status'); return status; }
export const live = () => status.mode === 'live';

export function getMetrics(symbols) { return getJSON('/api/metrics?symbols=' + encodeURIComponent(symbols.join(','))); }
export function getChain(symbol) { return getJSON('/api/chain?symbol=' + encodeURIComponent(symbol)); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

// Underlying prices: Map(symbol -> { last, prevClose, source })
export async function underlyingPrices(symbols) {
  const out = new Map();
  if (live()) {
    try {
      const snap = await dx.snapshot(symbols.map((s) => ({ symbol: s, kind: 'stock' })), 5000);
      for (const s of symbols) {
        const q = snap.get(s) || {};
        const last = q.last > 0 ? q.last : q.mid > 0 ? q.mid : q.dayClose > 0 ? q.dayClose : null;
        if (last) out.set(s, { last, bid: q.bid, ask: q.ask, prevClose: q.prevClose, source: 'tastytrade', summary: { dayId: q.dayId, prevDayId: q.prevDayId, dayClose: q.dayClose, prevClose: q.prevClose } });
      }
    } catch (e) { console.warn('DXLink underlying snapshot failed', e); }
  }
  const missing = symbols.filter((s) => !out.has(s));
  for (let i = 0; i < missing.length; i += 50) {
    const list = await getJSON('/api/free/quotes?symbols=' + encodeURIComponent(missing.slice(i, i + 50).join(','))).catch(() => []);
    for (const q of list) if (q.last > 0) out.set(q.symbol.toUpperCase(), { last: q.last, prevClose: q.prevClose, source: 'yahoo' });
  }
  return out;
}

// Price every leg of every item: item = { legs, S, iv, T }. Sets leg.price/bid/ask/iv and item.priceSource.
export async function priceLegs(items) {
  let snap = null;
  if (live()) {
    const streamers = [...new Set(items.flatMap((it) => it.legs.map((l) => l.streamer)).filter(Boolean))];
    if (streamers.length) {
      snap = new Map();
      try {
        for (let i = 0; i < streamers.length; i += 400) {
          const part = await dx.snapshot(streamers.slice(i, i + 400).map((s) => ({ symbol: s, kind: 'option' })), 8000);
          for (const [k, v] of part) snap.set(k, v);
        }
      } catch (e) { console.warn('DXLink option snapshot failed', e); snap = null; }
    }
  }
  for (const it of items) {
    const kinds = new Set();
    for (const l of it.legs) {
      if (l.type === 'S') { l.price = it.S; l.bid = l.ask = undefined; continue; } // shares at the current price
      const q = snap?.get(l.streamer);
      if (q && (q.mid > 0 || q.theo > 0)) {
        l.bid = q.bid; l.ask = q.ask; l.iv = q.iv;
        // no market (bid 0 / ask 0, e.g. far out of the money): tastytrade's theoretical price
        l.price = q.mid > 0 ? q.mid : q.theo;
        kinds.add(q.mid > 0 ? 'live' : 'theo');
      } else {
        l.price = bsPrice(l.type, it.S, l.strike, it.T, it.iv); l.bid = l.ask = undefined;
        kinds.add('model');
      }
    }
    // live = every leg has a bid/ask; theo = some legs use tastytrade's theoretical price; model = priced by the app
    it.priceSource = kinds.has('model') ? (kinds.size > 1 ? 'partial' : 'model') : kinds.has('theo') ? 'theo' : 'live';
    for (const l of it.legs) l.price = legPrice(l, { price: l.price, bid: l.bid, ask: l.ask }, it.fill);
  }
  return items;
}

// The day's change the way a quote screen shows it, from regular-session daily candles (tastytrade):
// close = the latest session's close (live during the session), prevClose = the session before it.
// After the close and before the open, `ext` is the latest extended-hours price. This is needed because
// tastytrade's Summary rolls over to the next trading day in the evening, after which its
// "previous close" is today's close.
// Returns { close, prevClose, date, today, ext, extLabel } or null
const nyClock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export async function sessionChange(symbol, last, summary) {
  if (!live()) return null;
  let bars;
  try { bars = await dx.candles(symbol, 12, 6000, true); } catch { return null; }
  if (bars.length < 2) return null;
  const b1 = bars[bars.length - 1], b0 = bars[bars.length - 2];
  const date = nyDate.format(new Date(b1.t * 1000 + 6 * 3600e3));
  const today = nyDate.format(new Date());
  const [wd, hm] = nyClock.format(new Date()).split(' ');
  const [h, m] = hm.split(':').map(Number), mins = h * 60 + m;
  const weekday = !['Sat', 'Sun'].includes(wd.replace(',', ''));
  const open = weekday && mins >= 570 && mins < 960;
  const out = { close: b1.c, prevClose: b0.c, date, today: date === today };
  // Official closes from the Summary event beat candle closes (a candle's last trade can differ from the
  // closing auction). dayId / prevDayId are days since 1970-01-01.
  const idDate = (id) => (id > 0 ? new Date(id * 864e5).toISOString().slice(0, 10) : null);
  if (summary) {
    if (idDate(summary.prevDayId) === date && summary.prevClose > 0) out.close = summary.prevClose; // rolled over to the next day
    else if (idDate(summary.dayId) === date) {
      if (summary.dayClose > 0 && !open) out.close = summary.dayClose;
      else if (open && last > 0) out.close = last;
      if (summary.prevClose > 0) out.prevClose = summary.prevClose;
    }
  }
  if (!open && last > 0 && Math.abs(last - out.close) >= 0.005) {
    out.ext = last;
    out.extLabel = weekday && mins < 570 && date !== today ? 'Pre-market' : 'After hours';
  }
  return out;
}

// Daily price history for the chart: tastytrade candles when logged in, else Yahoo via the server.
// Returns { bars: [{ t, c, h, l }], source, error }
export async function priceHistory(symbol, days = 200) {
  let err = null;
  if (live()) {
    try { const bars = await dx.candles(symbol, days); if (bars.length) return { bars, source: 'tastytrade' }; err = 'tastytrade sent no candles'; }
    catch (e) { err = 'tastytrade: ' + e.message; }
  }
  try {
    const bars = await getJSON(`/api/bars?symbol=${encodeURIComponent(symbol)}&days=${days}`);
    if (bars?.length) return { bars, source: 'yahoo' };
    err = (err ? err + '; ' : '') + 'Yahoo sent no bars';
  } catch (e) { err = (err ? err + '; ' : '') + e.message; }
  return { bars: [], error: err };
}

// Close on a date: tastytrade daily candles when logged in, else Yahoo. { date, close } or null
const nyDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
async function closeOn(symbol, date) {
  if (live()) {
    try {
      const days = Math.ceil((Date.now() - Date.parse(date + 'T00:00:00Z')) / 864e5) + 10;
      const bars = await dx.candles(symbol, days);
      // candles are stamped at the start of their trading day; read the date in New York (noon UTC also lands on it)
      const hit = bars.find((b) => nyDate.format(new Date(b.t * 1000 + 6 * 3600e3)) === date);
      if (hit) return { date, close: hit.c };
    } catch (e) { console.warn('tastytrade candles failed', e); }
  }
  return getJSON(`/api/close?symbol=${encodeURIComponent(symbol)}&date=${date}`).catch(() => null);
}

// ---------- scanner ----------
// strategies x symbols -> ideas. onProgress(text)
// strategies: the ones to run; symbolsFor(strategy) -> [symbols]
export async function scan(strategies, symbolsFor, onProgress = () => {}) {
  const jobs = [];
  for (const s of strategies) {
    for (const sym of new Set(symbolsFor(s).map((x) => x.trim().toUpperCase()))) if (sym) jobs.push({ s, sym });
  }
  const symbols = [...new Set(jobs.map((j) => j.sym))];
  if (!symbols.length) return { ideas: [], skipped: [] };
  onProgress(`Loading IV and earnings for ${symbols.length} symbols…`);
  const [metrics, prices] = await Promise.all([getMetrics(symbols), underlyingPrices(symbols)]);
  onProgress('Loading option chains…');
  const chains = new Map();
  let n = 0;
  await pool(symbols, 4, async (sym) => {
    try { chains.set(sym, await getChain(sym)); } catch (e) { chains.set(sym, { error: e.message }); }
    onProgress(`Loading option chains… ${++n}/${symbols.length}`);
  });
  // RSB strategies screen on daily bars (52-week range, 5-day move, ATR vs 20 EMA, turned up)
  const stats = new Map(), rsb = strategies.filter((s) => s.template === 'put_financed_call_spread' && s.strikeMode === 'pfcs');
  if (rsb.length) {
    const need = [...new Set([...jobs.filter((j) => rsb.includes(j.s)).map((j) => j.sym), ...rsb.map((s) => (s.benchmark || 'SPY').toUpperCase())])];
    let k = 0;
    await pool(need, 3, async (sym) => {
      const h = await priceHistory(sym, 400).catch(() => ({ bars: [] }));
      stats.set(sym, stockStats(h.bars));
      onProgress(`Loading daily bars… ${++k}/${need.length}`);
    });
  }
  // "Short strike by delta": live Greeks for the strikes of each chosen expiration (one snapshot for all)
  const greeks = await strikeGreeks(jobs.filter((j) => (j.s.strikeMode === 'delta' && !isRange(j.s)) || (isRsb(j.s) && (j.s.deltaMin != null || j.s.deltaMax != null))), chains, prices, onProgress);
  const items = [], skipped = [], rangeItems = [];
  for (const { s, sym } of jobs) {
    const ch = chains.get(sym), m = metrics[sym], S = prices.get(sym)?.last;
    const skip = (why) => skipped.push({ strategy: s.name, strategyId: s.id, symbol: sym, why });
    if (!S) { skip('no price'); continue; }
    if (s.minPrice != null && S < s.minPrice) { skip(`price ${S.toFixed(2)} under $${s.minPrice}`); continue; }
    if (s.skipLeveraged && LEVERAGED_ETFS.has(sym)) { skip('leveraged ETF'); continue; }
    if (!ch || ch.error) { skip(ch?.error || 'no option chain'); continue; }
    if (s.template === 'put_financed_call_spread' && s.strikeMode === 'pfcs') {
      const st = stats.get(sym), bench = stats.get((s.benchmark || 'SPY').toUpperCase());
      if (!st) { skip('no daily price history for the screen'); continue; }
      const scr = { ...st, vsBench: bench?.chg5 != null && st.chg5 != null ? (st.chg5 - bench.chg5) * 100 : null, benchmark: (s.benchmark || 'SPY').toUpperCase() };
      const off = -st.offHigh * 100, why = [];
      if (s.offHighMin != null && off < s.offHighMin) why.push(`${off.toFixed(1)}% off the 52w high < ${s.offHighMin}%`);
      if (s.offHighMax != null && off > s.offHighMax) why.push(`${off.toFixed(1)}% off the 52w high > ${s.offHighMax}%`);
      if (s.min5d != null && !(st.chg5 * 100 >= s.min5d)) why.push(`5-day ${(st.chg5 * 100).toFixed(1)}% < ${s.min5d}%`);
      if (s.vsBenchMin != null && !(scr.vsBench >= s.vsBenchMin)) why.push(`vs ${scr.benchmark} ${scr.vsBench == null ? '-' : scr.vsBench.toFixed(1)} < ${s.vsBenchMin} pts`);
      if (s.atrEmaMin != null && !(st.atrVsEma >= s.atrEmaMin)) why.push(`${st.atrVsEma?.toFixed(1)} ATR vs the 20 EMA < ${s.atrEmaMin}`);
      if (s.atrEmaMax != null && !(st.atrVsEma <= s.atrEmaMax)) why.push(`${st.atrVsEma?.toFixed(1)} ATR vs the 20 EMA > ${s.atrEmaMax}`);
      if (s.requireTurnUp !== false && !st.turnedUp) why.push('not turned up');
      if (why.length) { skip('screen: ' + why.join(', ')); continue; }
      const exp = pickExpiration(ch, s);
      if (!exp) { skip(`no expiration between ${s.dteMin} and ${s.dteMax} days`); continue; }
      const ks = exp.strikes.filter((k) => live() ? k.call && k.put : true).sort((a, b) => a.strike - b.strike);
      if (ks.length < 4) { skip('not enough strikes'); continue; }
      const near = (x) => ks.reduce((b, k) => (Math.abs(k.strike - x) < Math.abs(b.strike - x) ? k : b), ks[0]);
      const iv = ivForExpiry(m, exp.date), T = yearsTo(exp.date), q = prices.get(sym) || {};
      const target = s.shortCallAt === 'high3m' ? st.high3m : st.high52;
      // long call: at the money, or with a delta range, the call whose delta is nearest the middle of it
      // (tastytrade's live delta, else Black-Scholes at the expiration's IV)
      let atm = near(S), callDelta = null;
      if (s.deltaMin != null || s.deltaMax != null) {
        const lo = s.deltaMin ?? 0, hi = s.deltaMax ?? 1, mid = (lo + hi) / 2;
        const dOf = (k) => { const g = greeks.get(k.callStreamer)?.delta; return isFinite(g) ? g : iv > 0 ? bsDelta('C', S, k.strike, T, iv) : NaN; };
        const ok = ks.filter((k) => k.strike < target).map((k) => ({ k, d: dOf(k) })).filter((x) => x.d >= lo - 1e-9 && x.d <= hi + 1e-9);
        if (!ok.length) { skip(`no long call with delta ${lo.toFixed(2)}-${hi.toFixed(2)} under the ${s.shortCallAt === 'high3m' ? '3-month' : '52-week'} high`); continue; }
        const best = ok.reduce((a, b) => (Math.abs(b.d - mid) < Math.abs(a.d - mid) ? b : a));
        atm = best.k; callDelta = best.d;
      }
      let up = near(target);
      if (!(up.strike > atm.strike)) up = ks.find((k) => k.strike > atm.strike);
      if (!up) { skip('no strike above the money for the short call'); continue; }
      // every put strike 3-60% under the price: the scan keeps the one whose credit lands nearest the target share
      const puts = ks.filter((k) => k.strike < S * 0.97 && k.strike > S * 0.4);
      if (!puts.length) { skip('no put strikes below the price'); continue; }
      for (const p of puts) {
        rangeItems.push({ s, symbol: sym, expiry: exp.date, dte: exp.dte, S, prevClose: q.prevClose, iv, T, em: iv > 0 ? expectedMove(S, iv, T) : null, scr,
          kill: st.atr ? S - (s.killAtr ?? 2) * st.atr : null,
          legs: [{ type: 'C', strike: atm.strike, qty: 1, streamer: atm.callStreamer, symbol: atm.call, ...(callDelta != null ? { delta: callDelta } : {}) }, { type: 'C', strike: up.strike, qty: -1, streamer: up.callStreamer, symbol: up.call },
            { type: 'P', strike: p.strike, qty: -2, streamer: p.putStreamer, symbol: p.put }], fill: s.fill,
          ivRank: m?.ivRank ?? null, earnings: m?.earnings || null, multiplier: ch.multiplier || 100, chainSource: ch.source });
      }
      continue;
    }
    if (s.template === 'conversion' && s.strikeMode === 'conv') {
      // Every strike within ±convPct% of the price (at or below it when ITM only), with a put and a call,
      // in every expiration inside the DTE range (the Options Dashboard's conversion scanner)
      const band = (s.convPct ?? 15) / 100, q = prices.get(sym) || {}, dv = m?.dividend;
      let n0 = 0;
      for (const exp of ch.expirations) {
        if (!(exp.dte >= s.dteMin && exp.dte <= s.dteMax) || expiryTime(exp.date) <= Date.now()) continue;
        const iv = ivForExpiry(m, exp.date), T = yearsTo(exp.date);
        // the dividend counts only if you hold the shares on the ex-date, i.e. it falls before expiration
        const div = dv?.exDate && dv.exDate < exp.date ? dv.amount || 0 : 0;
        for (const k of exp.strikes) {
          if (Math.abs(k.strike - S) / S > band || (s.itmOnly !== false && k.strike > S)) continue;
          if (live() && (!k.put || !k.call)) continue;
          n0++;
          rangeItems.push({ s, symbol: sym, expiry: exp.date, dte: exp.dte, S, prevClose: q.prevClose, iv, T, em: iv > 0 ? expectedMove(S, iv, T) : null,
            stockBid: q.bid, stockAsk: q.ask, div, dividend: dv || null,
            legs: [{ type: 'S', strike: 0, qty: 1 }, { type: 'P', strike: k.strike, qty: 1, streamer: k.putStreamer, symbol: k.put },
              { type: 'C', strike: k.strike, qty: -1, streamer: k.callStreamer, symbol: k.call }], fill: s.fill,
            ivRank: m?.ivRank ?? null, earnings: m?.earnings || null, multiplier: ch.multiplier || 100, chainSource: ch.source });
        }
      }
      if (!n0) skip(`no strike within ${s.convPct ?? 15}% of the price between ${s.dteMin} and ${s.dteMax} DTE`);
      continue;
    }
    if (RANGE_MODE[s.template] && s.strikeMode === RANGE_MODE[s.template]) {
      // Every strike in the % range, in EVERY expiration inside the DTE range (the Options Dashboard's scanners):
      // buy-write = calls % in the money, short put = puts % out of the money. Both have the strike below the price.
      const bw = s.template === 'buy_write';
      const lo = (bw ? s.itmMin : s.otmMin) ?? 10, hi = (bw ? s.itmMax : s.otmMax) ?? 30;
      let n0 = 0;
      for (const exp of ch.expirations) {
        if (!(exp.dte >= s.dteMin && exp.dte <= s.dteMax) || expiryTime(exp.date) <= Date.now()) continue;
        const iv = ivForExpiry(m, exp.date), T = yearsTo(exp.date);
        for (const k of exp.strikes) {
          const away = (S - k.strike) / S;
          if (!(k.strike < S) || away < lo / 100 || away > hi / 100) continue;
          n0++;
          const opt = bw ? { type: 'C', strike: k.strike, qty: -1, streamer: k.callStreamer, symbol: k.call }
            : { type: 'P', strike: k.strike, qty: -1, streamer: k.putStreamer, symbol: k.put };
          rangeItems.push({ s, symbol: sym, expiry: exp.date, dte: exp.dte, S, prevClose: prices.get(sym)?.prevClose, iv, T, em: iv > 0 ? expectedMove(S, iv, T) : null,
            [bw ? 'itmPct' : 'otmPct']: away, legs: bw ? [{ type: 'S', strike: 0, qty: 1 }, opt] : [opt], fill: s.fill,
            ivRank: m?.ivRank ?? null, earnings: m?.earnings || null, multiplier: ch.multiplier || 100, chainSource: ch.source });
        }
      }
      if (!n0) skip(`no ${bw ? 'call' : 'put'} ${lo}-${hi}% ${bw ? 'in' : 'out of'} the money between ${s.dteMin} and ${s.dteMax} DTE`);
      continue;
    }
    const exp = pickExpiration(ch, s);
    if (!exp) { skip(`no expiration between ${s.dteMin} and ${s.dteMax} days`); continue; }
    const iv = ivForExpiry(m, exp.date);
    if (!(iv > 0)) { skip('no implied volatility'); continue; }
    const T = yearsTo(exp.date), em = expectedMove(S, iv, T);
    // delta: tastytrade's live delta when there is one, else Black-Scholes at the expiration's IV
    let deltaOf = null, deltaSrc = null;
    if (s.strikeMode === 'delta') {
      deltaSrc = new Set();
      deltaOf = (k, type) => {
        const g = greeks.get(type === 'C' ? k.callStreamer : k.putStreamer)?.delta;
        if (isFinite(g)) { deltaSrc.add('live'); return g; }
        deltaSrc.add('model'); return bsDelta(type, S, k.strike, T, iv);
      };
    }
    // delta range: one idea per short strike inside it; otherwise one idea
    const drivers = s.strikeMode === 'delta' ? deltaCandidates(s.template, exp, S, s, deltaOf) : [null];
    if (!drivers.length) { const r = deltaRange(s); skip(`no strike with delta ${r.lo.toFixed(2)}-${r.hi.toFixed(2)} in ${exp.date}`); continue; }
    const seen = new Set();
    for (const di of drivers) {
      const b = buildLegs(s.template, exp, S, em, s, deltaOf, di);
      if (b.error) { if (drivers.length === 1) skip(b.error); continue; }
      const key = b.legs.map((l) => l.type + l.strike + l.qty).join('/');
      if (seen.has(key)) continue; seen.add(key);
      // the short option's delta (the scanner's Delta column)
      const shortLeg = s.strikeMode === 'delta' ? b.legs.find((l) => l.type !== 'S' && l.qty < 0 && l.delta != null) : null;
      items.push({ delta: shortLeg?.delta ?? null, deltaSource: deltaSrc ? (deltaSrc.has('live') ? 'live' : 'model') : null, s, symbol: sym, expiry: exp.date, dte: exp.dte, S, prevClose: prices.get(sym)?.prevClose, iv, T, em, legs: b.legs, fill: s.fill,
        ivRank: m?.ivRank ?? null, earnings: m?.earnings || null, multiplier: ch.multiplier || 100, chainSource: ch.source });
    }
  }
  onProgress(`Pricing ${items.length + rangeItems.length} ideas…`);
  await priceLegs(items);
  const qe = await priceRange(rangeItems, onProgress);
  if (qe.missing) skipped.unshift({ strategy: 'Option quotes', symbol: '⚠', why: `${qe.missing} of ${qe.total} option quotes didn't come back from tastytrade`
    + (qe.last ? ` (${qe.last})` : ' (no quote for those options)') + ': those rows use model prices (no bid/ask, OI or volume filters)' });
  const all = [...items, ...rangeItems].filter((it) => !it.drop);
  let ideas = all.map((it) => ({ ...it, ...evaluate(it.s, it), strategyId: it.s.id, strategyName: it.s.name, template: it.s.template }));
  // "best per symbol" strategies keep one idea per symbol: the best passing one by return per year, else the best overall
  const best = new Map();
  for (const i of ideas) {
    if (!isRange(i.s) || i.s.listAll !== false) continue;
    const key = i.strategyId + '|' + i.symbol, cur = best.get(key);
    const better = !cur || (cur.fails.length > 0 && !i.fails.length) || (!!cur.fails.length === !!i.fails.length && (i.annual ?? -1) > (cur.annual ?? -1));
    if (better) best.set(key, i);
  }
  ideas = ideas.filter((i) => !(isRange(i.s) && i.s.listAll === false) || best.get(i.strategyId + '|' + i.symbol) === i);
  // RSB: one idea per symbol, the put strike whose credit is nearest the target share of the max profit
  // (at or under the 52-week low when "puts at support" is on); a passing one first
  const rsbBest = new Map();
  for (const i of ideas) {
    if (i.s.template !== 'put_financed_call_spread' || i.s.strikeMode !== 'pfcs') continue;
    const put = i.legs.find((l) => l.type === 'P');
    if (i.s.putsAtSupport && i.scr && put.strike > i.scr.low52) i.fails.push(`puts ${put.strike} over the 52w low ${i.scr.low52.toFixed(2)}`);
    const key = i.strategyId + '|' + i.symbol, cur = rsbBest.get(key), d = (x) => (x.share == null ? 9 : Math.abs(x.share - (x.s.creditShare ?? 0.2)));
    if (!cur || (cur.fails.length > 0 && !i.fails.length) || (!!cur.fails.length === !!i.fails.length && d(i) < d(cur))) rsbBest.set(key, i);
  }
  ideas = ideas.filter((i) => !(i.s.template === 'put_financed_call_spread' && i.s.strikeMode === 'pfcs') || rsbBest.get(i.strategyId + '|' + i.symbol) === i);
  return { ideas, skipped };
}

// Live deltas (DXLink Greeks) for every call and put within 50% of the price in each delta job's expiration.
// Returns Map(streamer -> { delta }); empty without a tastytrade login (the model's delta is used then).
async function strikeGreeks(jobs, chains, prices, onProgress) {
  const out = new Map();
  if (!live() || !jobs.length) return out;
  const want = new Set();
  for (const { s, sym } of jobs) {
    const ch = chains.get(sym), S = prices.get(sym)?.last;
    if (!ch || ch.error || !S) continue;
    const exp = pickExpiration(ch, s);
    for (const k of exp?.strikes || []) {
      if (Math.abs(k.strike - S) / S > 0.5) continue;
      if (k.callStreamer) want.add(k.callStreamer);
      if (k.putStreamer) want.add(k.putStreamer);
    }
  }
  const list = [...want];
  for (let i = 0; i < list.length; i += 400) {
    onProgress(`Loading deltas… ${Math.min(list.length, i + 400)}/${list.length}`);
    try {
      const part = await dx.snapshot(list.slice(i, i + 400).map((x) => ({ symbol: x, kind: 'option' })), 8000);
      for (const [k, v] of part) if (isFinite(v.delta)) out.set(k, { delta: v.delta });
    } catch (e) { console.warn('DXLink Greeks snapshot failed', e); break; }
  }
  return out;
}

const isRsb = (s) => s.template === 'put_financed_call_spread' && s.strikeMode === 'pfcs';
const isRange = (s) => !!RANGE_MODE[s.template] && s.strikeMode === RANGE_MODE[s.template];

// Price the range candidates (buy-write calls, short puts). With tastytrade: REST quotes (bid / ask / last / open interest /
// volume), 100 symbols a call; a call with no usable price at the strategy's price mode is dropped, like the
// dashboard. Without: Black-Scholes at the expiration's IV (no open interest or volume).
async function priceRange(items, onProgress, quoteErr = { failed: 0, missing: 0, total: 0, last: '' }) {
  if (!items.length) return quoteErr;
  const quotes = new Map();
  if (live()) {
    const syms = [...new Set(items.flatMap((it) => it.legs.filter((l) => l.type !== 'S').map((l) => l.symbol)).filter(Boolean))];
    let done = 0;
    // A big scan (hundreds of symbols) sends many quote calls: a failed call is retried with a pause (rate limits,
    // server hiccups), and a call tastytrade refuses is split in halves so one bad symbol can't cost the other 99.
    // Whatever still fails is reported, and those rows fall back to model prices.
    const fetchBatch = async (batch) => {
      for (let a = 0; ; a++) {
        try { return await getJSON('/api/option-quotes?symbols=' + encodeURIComponent(batch.join(','))); } catch (e) {
          // tastytrade refusing the request (a 4xx other than 429 "too many requests") won't change on a retry
          const refused = /-> 4(?!29)\d\d/.test(e.message);
          if (a < 3 && !refused) { await sleep(600 * 2 ** a); continue; }
          if (refused && batch.length > 1) { const h = Math.ceil(batch.length / 2); return [...await fetchBatch(batch.slice(0, h)), ...await fetchBatch(batch.slice(h))]; }
          quoteErr.failed += batch.length; quoteErr.last = e.message; return [];
        }
      }
    };
    await pool(Array.from({ length: Math.ceil(syms.length / 100) }, (_, i) => syms.slice(i * 100, i * 100 + 100)), 2, async (batch) => {
      for (const q of await fetchBatch(batch)) quotes.set(q.symbol, q);
      onProgress(`Quoting options… ${Math.min(syms.length, done += batch.length)}/${syms.length}`);
    });
    quoteErr.total = syms.length;
    quoteErr.missing = syms.filter((x) => !quotes.has(x)).length;
    if (quoteErr.missing) console.warn(`Option quotes: ${quoteErr.missing} of ${syms.length} missing`, quoteErr.last || '(tastytrade returned no quote)');
  }
  // fill price: mid; natural = buy at the ask, sell at the bid; or the bid / last
  const at = (l, q, fill) => {
    const mid = q.bid > 0 && q.ask > 0 ? (q.bid + q.ask) / 2 : null;
    return fill === 'natural' ? (l.qty > 0 ? q.ask : q.bid) : fill === 'bid' ? q.bid : fill === 'last' ? q.last : mid;
  };
  for (const it of items) {
    const opts = it.legs.filter((l) => l.type !== 'S'), conv = it.s.template === 'conversion';
    for (const l of it.legs) if (l.type === 'S') {
      // a conversion buys the shares at the stock's mid (natural: the ask), like the dashboard; others at the last price
      const sm = it.stockBid > 0 && it.stockAsk > 0 ? (it.stockBid + it.stockAsk) / 2 : it.S;
      l.price = !conv ? it.S : it.fill === 'natural' ? (it.stockAsk > 0 ? it.stockAsk : it.S) : sm;
    }
    const qs = opts.map((l) => quotes.get(l.symbol));
    if (qs.every(Boolean)) {
      if (conv) {  // the dashboard skips a put with no ask or a call with no bid
        const pq = qs[opts.findIndex((l) => l.type === 'P')], cq = qs[opts.findIndex((l) => l.type === 'C')];
        if (!(pq.ask > 0) || !(cq.bid > 0)) { it.drop = true; continue; }
      }
      let bad = false;
      opts.forEach((l, i) => { const q = qs[i], p = at(l, q, it.fill); if (!(p > 0)) bad = true; Object.assign(l, { price: p, bid: q.bid, ask: q.ask }); if (isFinite(q.delta) && q.delta != null) l.delta = q.delta; });
      if (bad) { it.drop = true; continue; }
      const one = opts.length === 1 ? qs[0] : null, mid = one && one.bid > 0 && one.ask > 0 ? (one.bid + one.ask) / 2 : null;
      Object.assign(it, {
        oi: qs.some((q) => q.oi == null) ? null : Math.min(...qs.map((q) => q.oi)), volume: qs.reduce((a, q) => a + (q.volume || 0), 0),
        delta: one ? one.delta : null, spreadPct: mid ? (one.ask - one.bid) / mid : null,
        spread: qs.reduce((a, q) => a + (q.ask - q.bid), 0) + (it.stockBid > 0 && it.stockAsk > 0 ? it.stockAsk - it.stockBid : 0),
        priceSource: 'live',
      });
    } else if (it.iv > 0) {
      for (const l of opts) l.price = bsPrice(l.type, it.S, l.strike, it.T, it.iv);
      it.priceSource = 'model';
    } else it.drop = true;
    // no live delta (or no login): Black-Scholes delta at the expiration's IV, for the Delta column and delta filters
    if (!it.drop && it.s.template === 'buy_write' && opts.length === 1 && !isFinite(it.delta ?? NaN) && it.iv > 0) {
      it.delta = bsDelta(opts[0].type, it.S, opts[0].strike, it.T, it.iv); it.deltaSource = 'model';
    }
  }
  return quoteErr;
}

// One symbol, one expiration, several templates (the Quick Ideas view)
export async function quickIdeas(symbol, date, templates, opts = {}) {
  symbol = symbol.toUpperCase();
  const [ch, metrics, prices] = await Promise.all([getChain(symbol), getMetrics([symbol]), underlyingPrices([symbol])]);
  const S = prices.get(symbol)?.last;
  if (!S) throw new Error(`No price for ${symbol}`);
  const m = metrics[symbol];
  const exps = ch.expirations.filter((e) => e.strikes.length && expiryTime(e.date) > Date.now());
  const exp = exps.find((e) => e.date === date) || exps.reduce((a, b) => (Math.abs(b.dte - 30) < Math.abs(a.dte - 30) ? b : a), exps[0]);
  if (!exp) throw new Error(`No option expirations for ${symbol}`);
  const iv = ivForExpiry(m, exp.date);
  if (!(iv > 0)) throw new Error(`No implied volatility for ${symbol}`);
  const T = yearsTo(exp.date), em = expectedMove(S, iv, T);
  const items = [];
  for (const t of templates) {
    const s = { id: 'quick-' + t, name: 'Quick Ideas ' + TEMPLATES[t].name, template: t, emMult: opts.emMult || TEMPLATES[t].quickEmMult || 1, wing: opts.wing || 1, fill: opts.fill || 'mid', earnings: 'any' };
    const b = buildLegs(t, exp, S, em, s);
    if (b.error) continue;
    items.push({ s, symbol, expiry: exp.date, dte: exp.dte, S, prevClose: prices.get(symbol)?.prevClose, iv, T, em, legs: b.legs, fill: s.fill,
      ivRank: m?.ivRank ?? null, earnings: m?.earnings || null, multiplier: ch.multiplier || 100, chainSource: ch.source });
  }
  await priceLegs(items);
  const ideas = items.map((it) => ({ ...it, ...evaluate(it.s, it), strategyId: it.s.id, strategyName: it.s.name, template: it.s.template }));
  const session = await sessionChange(symbol, S, prices.get(symbol)?.summary);
  return { symbol, S, prevClose: prices.get(symbol)?.prevClose, session, iv, em, expiry: exp.date, dte: exp.dte, expirations: exps.map((e) => ({ date: e.date, dte: e.dte })),
    ivRank: m?.ivRank ?? null, earnings: m?.earnings || null, chainSource: ch.source, ideas };
}

// ---------- tracker marks ----------
// Re-price open ideas; settle the ones past expiration at that day's close.
export async function markIdeas(ideas, onProgress = () => {}) {
  const now = Date.now();
  const open = ideas.filter((i) => i.status === 'open');
  const expired = open.filter((i) => expiryTime(i.expiry) <= now);
  const running = open.filter((i) => expiryTime(i.expiry) > now);
  for (const i of expired) {
    onProgress(`Settling ${i.symbol} ${i.expiry}…`);
    const c = await closeOn(i.symbol, i.expiry);
    if (!c?.close) continue;
    const pnl = payoffAt(i.legs, i.entry.net, c.close) * i.multiplier;
    i.status = 'closed';
    i.result = { date: c.date, settle: c.close, pnl, win: pnl > 0, how: 'expired' };
    i.marks.push({ at: new Date().toISOString(), S: c.close, pnl, settle: true });
  }
  if (running.length) {
    onProgress(`Marking ${running.length} open ideas…`);
    const syms = [...new Set(running.map((i) => i.symbol))];
    const [prices, metrics] = await Promise.all([underlyingPrices(syms), getMetrics(syms)]);
    const items = running.map((i) => {
      const S = prices.get(i.symbol)?.last, T = yearsTo(i.expiry);
      const iv = ivForExpiry(metrics[i.symbol], i.expiry) || i.entry.iv;
      return { idea: i, S, T, iv, fill: 'mid', legs: i.legs.map((l) => ({ ...l })) };
    }).filter((x) => x.S);
    await priceLegs(items);
    for (const x of items) {
      const value = x.legs.reduce((a, l) => a + l.qty * l.price, 0);
      const pnl = (value - x.idea.entry.net) * x.idea.multiplier;
      x.idea.marks.push({ at: new Date().toISOString(), S: x.S, value, pnl, source: x.priceSource });
      if (x.idea.marks.length > 400) x.idea.marks.splice(0, x.idea.marks.length - 400);
    }
  }
  return ideas;
}

// ---------- watchlist sidebar and Symbol Overview ----------
export const watchlistQuotes = (symbols) => getJSON('/api/wl-quotes?symbols=' + encodeURIComponent(symbols.join(',')));
export const publicWatchlist = (name) => getJSON('/api/public-watchlist?name=' + encodeURIComponent(name));
export const overview = (symbol) => getJSON('/api/overview?symbol=' + encodeURIComponent(symbol));
export const news = (symbol) => getJSON('/api/news?symbol=' + encodeURIComponent(symbol));
// Daily OHLC + volume for the Overview chart: tastytrade candles when logged in, else Yahoo.
// Returns { bars: [{ t, o, h, l, c, v }], source, error }
export async function ohlcHistory(symbol, days = 760) {
  let err = null;
  if (live()) {
    try { const bars = await dx.candles(symbol, days, 12000, true); if (bars.length) return { bars, source: 'tastytrade' }; err = 'tastytrade sent no candles'; }
    catch (e) { err = 'tastytrade: ' + e.message; }
  }
  try {
    const bars = await getJSON(`/api/ohlc?symbol=${encodeURIComponent(symbol)}&days=${days}`);
    if (bars?.length) return { bars, source: 'yahoo' };
    err = (err ? err + '; ' : '') + 'Yahoo sent no bars';
  } catch (e) { err = (err ? err + '; ' : '') + e.message; }
  return { bars: [], error: err };
}
