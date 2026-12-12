// Strategy templates, saved strategy definitions, and turning a template into concrete legs.
import { analyze } from './math.js';

// Strikes are picked from the edges of the expected move (EM) for the expiration:
//  atm  = strike nearest the price
//  up   = strike nearest price + EM x emMult      dn = strike nearest price - EM x emMult
//  wing = `wing` strikes further out than the short strike
// or, with strikeMode 'delta', one idea per short strike whose |delta| is inside deltaMin..deltaMax (the other side
// gets the strike whose delta is nearest that one's)
export const TEMPLATES = {
  long_call:        { name: 'Call', dir: 'bullish', legs: [['+', 'C', 'atm']] },
  call_debit_spread:{ name: 'Call Spread', dir: 'bullish', legs: [['+', 'C', 'atm'], ['-', 'C', 'up']] },
  bull_put_spread:  { name: 'Bull Put Spread', dir: 'bullish', legs: [['-', 'P', 'dn'], ['+', 'P', 'dn-wing']] },
  long_put:         { name: 'Put', dir: 'bearish', legs: [['+', 'P', 'atm']] },
  put_debit_spread: { name: 'Put Spread', dir: 'bearish', legs: [['+', 'P', 'atm'], ['-', 'P', 'dn']] },
  bear_call_spread: { name: 'Bear Call Spread', dir: 'bearish', legs: [['-', 'C', 'up'], ['+', 'C', 'up+wing']] },
  iron_condor:      { name: 'Iron Condor', dir: 'neutral', legs: [['+', 'P', 'dn-wing'], ['-', 'P', 'dn'], ['-', 'C', 'up'], ['+', 'C', 'up+wing']] },
  iron_fly:         { name: 'Iron Butterfly', dir: 'neutral', legs: [['+', 'P', 'dn'], ['-', 'P', 'atm'], ['-', 'C', 'atm'], ['+', 'C', 'up']] },
  long_straddle:    { name: 'Long Straddle', dir: 'volatile', legs: [['+', 'P', 'atm'], ['+', 'C', 'atm']] },
  // Buy 100 shares, sell a deep in-the-money call: the call's extrinsic value is the return if called away
  buy_write:        { name: 'DITM Buy-Write', dir: 'bullish', legs: [['+', 'S', 'stock'], ['-', 'C', 'dn']], quickEmMult: 1.5 },
  // Sell one put below the price (cash-secured): keep the premium if the stock stays above the strike
  short_put:        { name: 'Short Put', dir: 'bullish', legs: [['-', 'P', 'dn']] },
  // Long 100 shares + long put + short call, same strike and expiration: worth exactly the strike at expiration,
  // so the profit is locked in at entry (strike - net debit, plus any dividend)
  // Bullish LEAP: +1 call at the money, -1 call up at a recovery target (the 52-week high), -2 puts below
  // sized so the whole thing opens for about a target credit. Built for a beaten-down stock that has turned up.
  put_financed_call_spread: { name: 'RSB', dir: 'bullish', legs: [['+', 'C', 'atm'], ['-', 'C', 'up'], ['-', 'P', 'dn', 2]] },
  conversion:       { name: 'Conversion', dir: 'neutral', legs: [['+', 'S', 'stock'], ['+', 'P', 'atm'], ['-', 'C', 'atm']] },
};
// Templates whose scan can list every strike in a % range across every expiration in the DTE range
// (the Options Dashboard scanners): buy-write = calls % in the money, short put = puts % out of the money.
export const RANGE_MODE = { buy_write: 'itm', short_put: 'otm', conversion: 'conv' };
export const QUICK = { bullish: ['long_call', 'call_debit_spread', 'bull_put_spread', 'short_put', 'buy_write'], neutral: ['iron_condor', 'iron_fly'], bearish: ['long_put', 'put_debit_spread', 'bear_call_spread'] };

export function newStrategy(over = {}) {
  return {
    id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: 'New strategy', template: 'bull_put_spread', enabled: true, symbols: '',
    dteMin: 21, dteMax: 45, dteTarget: 30, emMult: 1, wing: 1, fill: 'mid', strikeMode: 'em', strikePct: 10, deltaMin: 0.2, deltaMax: 0.3,
    ivRankMin: null, ivRankMax: null, minPop: null, minCredit: null, maxDebit: null, maxLoss: null, minRR: null,
    minAnnual: null, maxAnnual: null, minProtection: null, minExtrinsic: null, minOI: null, minVol: null, minDelta: null, maxDelta: null, maxSpreadExtr: null,
    minPrice: null, skipLeveraged: false, itmMin: 10, itmMax: 30, otmMin: 10, otmMax: 30, listAll: true,
    earnings: 'any', autoTrack: false, notes: '', ...over,
  };
}
export function defaultStrategies() {
  return [
    newStrategy({ id: 'sdef1', name: 'Bull put at the expected move', template: 'bull_put_spread', dteMin: 20, dteMax: 45, dteTarget: 30, minPop: 0.7, minCredit: 0.5,
      notes: 'Short put at the lower edge of the expected move, long put one strike below.' }),
    newStrategy({ id: 'sdef2', name: 'Bear call at the expected move', template: 'bear_call_spread', dteMin: 20, dteMax: 45, dteTarget: 30, minPop: 0.7, minCredit: 0.5 }),
    newStrategy({ id: 'sdef3', name: 'Iron condor, high IV', template: 'iron_condor', dteMin: 30, dteMax: 50, dteTarget: 45, wing: 2, ivRankMin: 0.3, minPop: 0.5, earnings: 'avoid' }),
    newStrategy({ id: 'sdef4', name: 'Call spread to the upper edge', template: 'call_debit_spread', dteMin: 20, dteMax: 45, dteTarget: 30, minRR: 1.2, ivRankMax: 0.5 }),
    defaultBuyWrite(),
    defaultOptimizedBuyWrite(),
    defaultShortPut(),
    defaultConversion(),
    defaultPfcs(),
  ];
}

// The Options Dashboard's buy-write scanner settings: every call 10-30% in the money, 20-60 DTE, mid price,
// open interest >= 50, volume >= 5, return per year >= 12%, every candidate listed, best return first.
export const BUY_WRITE_RULES = { strikeMode: 'itm', itmMin: 10, itmMax: 30, dteMin: 20, dteMax: 60, dteTarget: 40, fill: 'mid',
  minOI: 50, minVol: 5, minAnnual: 0.12, minProtection: null, earnings: 'any', listAll: true };
export function defaultBuyWrite() {
  return newStrategy({ id: 'sdef5', name: 'DITM Buy-Write', template: 'buy_write', emMult: 1.5, ...BUY_WRITE_RULES,
    notes: 'Buy 100 shares, sell a deep in-the-money call. Calls 10-30% in the money, 20-60 DTE, return/yr >= 12%.' });
}

// Optimized DITM Buy-Write: the same trade with tighter rules, from a review of Larry's 2025 buy-write trade log
// (see the Optimization Notes tab). Calls 15-40% in the money with delta 0.85 or more (no upper cap: a deeper call
// is safer, and the return/yr minimum already drops calls with too little time value), 21-35 DTE, return/yr 12-18%
// (higher yields came with the worst trades), stock $25 or more, no leveraged ETFs, no earnings before expiration,
// bid/ask spread no more than 25% of the call's extrinsic value.
export const OPT_BUY_WRITE_RULES = { strikeMode: 'itm', itmMin: 15, itmMax: 40, minDelta: 0.85, maxDelta: null, dteMin: 21, dteMax: 35, dteTarget: 30, fill: 'mid',
  minOI: 50, minVol: 5, minAnnual: 0.12, maxAnnual: 0.18, maxSpreadExtr: 0.25, minPrice: 25, skipLeveraged: true, minProtection: null, earnings: 'avoid', listAll: true };
export function defaultOptimizedBuyWrite() {
  return newStrategy({ id: 'sdef9', name: 'Optimized DITM Buy-Write', template: 'buy_write', emMult: 1.5, ...OPT_BUY_WRITE_RULES,
    notes: 'DITM buy-write with rules from the trade-log review: 15-40% ITM, delta >= 0.85, 21-35 DTE, return/yr 12-18%, stock >= $25, no leveraged ETFs, no earnings before expiry.' });
}

// 2x / 3x leveraged and inverse ETFs (skipped when a strategy's "Skip leveraged ETFs" is on)
export const LEVERAGED_ETFS = new Set(('TQQQ SQQQ QLD QID UPRO SPXU SPXL SPXS SSO SDS SOXL SOXS TECL TECS TNA TZA UDOW SDOW FAS FAZ LABU LABD '
  + 'TSLL TSLQ TSLR TSLT NVDL NVDU NVDD NVDS AMZU AAPU GGLL MSFU METU CONL MSTU MSTX MSTZ BITX BITU SBIT ETHU ETHT YINN YANG FNGU FNGD BULZ '
  + 'GUSH DRIP NUGT DUST JNUG JDST ERX ERY UCO SCO BOIL KOLD TMF TMV TYD TYO UVXY SVXY UVIX SVIX DPST NAIL CURE HIBL WEBL WEBS DFEN RETL UTSL MIDU '
  + 'URTY SRTY ROM USD CWEB EDC EDZ AGQ ZSL UGL GLL').split(' '));

// The Options Dashboard's cash-secured put scanner settings: every put 10-30% out of the money, 20-60 DTE,
// mid price, open interest >= 50, volume >= 5, |delta| <= 0.50, return per year >= 12%, best return first.
export const SHORT_PUT_RULES = { strikeMode: 'otm', otmMin: 10, otmMax: 30, dteMin: 20, dteMax: 60, dteTarget: 40, fill: 'mid',
  minOI: 50, minVol: 5, maxDelta: 0.5, minAnnual: 0.12, earnings: 'any', listAll: true };
export function defaultShortPut() {
  return newStrategy({ id: 'sdef6', name: 'Cash-Secured Put', template: 'short_put', ...SHORT_PUT_RULES,
    notes: 'Sell one put below the price, cash secured. Puts 10-30% out of the money, 20-60 DTE, |delta| <= 0.50, return/yr >= 12%.' });
}

// The Options Dashboard's conversion scanner settings: every strike within 15% of the price (in the money only),
// 7-60 DTE, mid price, cash funded, $2 fees per conversion, OI >= 10 on both options, return/yr >= 12%,
// at or above the risk-free rate (3.7%), dividends counted when the ex-date is before expiration.
export const CONVERSION_RULES = { strikeMode: 'conv', convPct: 15, itmOnly: true, dteMin: 7, dteMax: 60, dteTarget: 30, fill: 'mid',
  funding: 'cash', rf: 3.7, marginRate: 8, fees: 2, minOI: 10, minAnnual: 0.12, minExcess: 0, inclDiv: true, earnings: 'any', listAll: true };
export function defaultConversion() {
  return newStrategy({ id: 'sdef7', name: 'Conversion', template: 'conversion', ...CONVERSION_RULES,
    notes: 'Long 100 shares + long put + short call at the same strike: a locked-in return. Strikes within 15% (in the money), 7-60 DTE, return/yr >= 12% and above the risk-free rate.' });
}

// RSB (Ratio Super Bull) starter rules. The screen: 3-30% off the 52-week high, up over the last 5 days, within
// -1..+2.5 ATR of the 20-day EMA, turned up. The trade: 250-800 DTE (nearest 450), long call at the money, short call
// at the 52-week high, 2 puts at the strike whose credit is nearest 20% of the max profit. Kill: a close 2 ATR under entry.
export const PFCS_RULES = { strikeMode: 'pfcs', dteMin: 250, dteMax: 800, dteTarget: 450, fill: 'mid',
  offHighMin: 3, offHighMax: 30, min5d: 0, vsBenchMin: null, benchmark: 'SPY', atrEmaMin: -1, atrEmaMax: 2.5, requireTurnUp: true,
  shortCallAt: 'high52', creditShare: 0.2, putsAtSupport: false, deltaMin: 0.5, deltaMax: 0.6, ivRankMin: null, ivRankMax: null, maxDebit: 1, killAtr: 2, earnings: 'any', listAll: false };
export function defaultPfcs() {
  return newStrategy({ id: 'sdef8', name: 'RSB (Ratio Super Bull)', template: 'put_financed_call_spread', ...PFCS_RULES,
    notes: 'Stocks off their highs that have turned up: +1 ATM call, -1 call at the 52-week high, -2 puts for about a 20% credit, LEAP expiration.' });
}

// Conversion math, per contract (100 shares), the dashboard's formulas. D = net debit per share (stock + put - call).
export function conversionMath({ K, D, d, div = 0, fees = 0, funding = 'cash', marginRate = 0, rf = 0 }) {
  const gross = (K - D + div) * 100 - fees;
  const cost = D * 100;
  const bp = cost * 0.5, interest = (cost - bp) * marginRate / 100 * d / 360;   // Reg T ~50% borrowed, 360-day year
  const annCash = gross / cost * 365 / d * 100;
  const annBp = (gross - interest) / bp * 365 / d * 100;
  const margin = funding === 'margin';
  const profit = margin ? gross - interest : gross;
  const ror = profit / (margin ? bp : cost) * 100;
  const ann = margin ? annBp : annCash;
  return { gross, cost, bp, interest, annCash, annBp, profit, ror, ann, excess: ann - rf };
}

// Pick the expiration with DTE in [min, max] closest to target.
export function pickExpiration(chain, s) {
  const ok = chain.expirations.filter((e) => e.dte >= s.dteMin && e.dte <= s.dteMax && e.strikes.length);
  if (!ok.length) return null;
  return ok.reduce((a, b) => (Math.abs(b.dte - s.dteTarget) < Math.abs(a.dte - s.dteTarget) ? b : a));
}

// Delta range for strikeMode 'delta' (a blank end, or an older saved strategy's one target delta: target ±0.05)
export function deltaRange(s) {
  const t = s.targetDelta ?? 0.25;
  let lo = s.deltaMin ?? Math.max(0, t - 0.05), hi = s.deltaMax ?? Math.min(1, t + 0.05);
  lo = Math.abs(lo); hi = Math.abs(hi);
  return lo <= hi ? { lo, hi } : { lo: hi, hi: lo };
}
// The side whose strikes the delta range walks: the first short leg at 'up' / 'dn', else the first leg there
export function deltaDriver(templateId) {
  const legs = TEMPLATES[templateId]?.legs || [];
  const at = (l) => l[2] === 'up' || l[2] === 'dn';
  const l = legs.find((x) => x[0] === '-' && at(x)) || legs.find(at);
  return l ? { side: l[2], type: l[1] } : null;
}
// Strike indexes on the driver side whose |delta| is inside the range
export function deltaCandidates(templateId, exp, S, s, deltaOf) {
  const dr = deltaDriver(templateId);
  if (!dr) return [null];
  const ks = exp.strikes, { lo, hi } = deltaRange(s);
  const atm = ks.reduce((bi, k, i) => (Math.abs(k.strike - S) < Math.abs(ks[bi].strike - S) ? i : bi), 0);
  const out = [];
  ks.forEach((k, i) => {
    if (dr.side === 'up' ? i <= atm : i >= atm) return;
    const d = Math.abs(deltaOf(k, dr.type));
    if (isFinite(d) && d >= lo - 1e-9 && d <= hi + 1e-9) out.push(i);
  });
  return out;
}

// Concrete legs for a template: [{ type, strike, qty, streamer }] or { error }
// deltaOf(strikeRow, 'C'|'P') -> delta, needed for strikeMode 'delta'
export function buildLegs(templateId, exp, S, em, { emMult = 1, wing = 1, strikeMode = 'em', strikePct = 10, itmMin = 10, itmMax = 30, otmMin = 10, otmMax = 30, targetDelta = 0.25 } = {}, deltaOf = null, driverIdx = null) {
  const t = TEMPLATES[templateId];
  if (!t) return { error: 'unknown template' };
  const ks = exp.strikes;
  const nearest = (x) => ks.reduce((bi, k, i) => (Math.abs(k.strike - x) < Math.abs(ks[bi].strike - x) ? i : bi), 0);
  const atm = nearest(S);
  // short strikes: price ± expected move × multiplier, or price ± a percent
  // ('itm' = a % in-the-money range: the scanner lists every strike in it; one idea uses its middle)
  const dist = strikeMode === 'pct' ? S * (strikePct || 0) / 100 : strikeMode === 'itm' ? S * ((itmMin ?? 10) + (itmMax ?? 30)) / 200
    : strikeMode === 'otm' ? S * ((otmMin ?? 10) + (otmMax ?? 30)) / 200 : em * emMult;
  let up = nearest(S + dist), dn = nearest(S - dist);
  if (strikeMode === 'delta') {
    if (!deltaOf) return { error: 'no deltas' };
    // the option type the template uses at each side (a buy-write's short call sits on the low side)
    const typeAt = (side) => t.legs.find((l) => l[2] === side || l[2].startsWith(side))?.[1];
    // a given driver strike (delta range scan): the other side matches its delta
    const dr = driverIdx != null ? deltaDriver(templateId) : null;
    const want = dr ? Math.abs(deltaOf(ks[driverIdx], dr.type)) : Math.abs(targetDelta ?? 0.25);
    const pick = (side) => {
      if (dr && dr.side === side) return driverIdx;
      const type = typeAt(side); if (!type) return side === 'up' ? up : dn;
      let best = -1, bd = Infinity;
      ks.forEach((k, i) => {
        if (side === 'up' ? i <= atm : i >= atm) return;
        const d = deltaOf(k, type);
        if (d == null || !isFinite(d)) return;
        const off = Math.abs(Math.abs(d) - want);
        if (off < bd) { bd = off; best = i; }
      });
      return best < 0 ? (side === 'up' ? up : dn) : best;
    };
    up = pick('up'); dn = pick('dn');
  }
  if (up <= atm) up = Math.min(ks.length - 1, atm + 1);
  if (dn >= atm) dn = Math.max(0, atm - 1);
  const w = Math.max(1, Math.round(wing));
  const idx = { atm, up, dn, 'up+wing': up + w, 'dn-wing': dn - w };
  const legs = [];
  for (const [side, type, where, mult = 1] of t.legs) {
    if (type === 'S') { legs.push({ type: 'S', strike: 0, qty: side === '+' ? 1 : -1 }); continue; }
    const i = idx[where];
    if (i < 0 || i >= ks.length) return { error: 'not enough strikes' };
    const k = ks[i];
    const leg = { type, strike: k.strike, qty: (side === '+' ? 1 : -1) * mult, streamer: type === 'C' ? k.callStreamer : k.putStreamer, symbol: type === 'C' ? k.call : k.put };
    if (deltaOf) { const d = deltaOf(k, type); if (d != null && isFinite(d)) leg.delta = d; }
    legs.push(leg);
  }
  if (new Set(legs.map((l) => l.type + l.strike + l.qty)).size !== legs.length) return { error: 'strikes overlap' };
  return { legs };
}

// A conversion (+stock +put -call, same strike) locks its result at expiration whatever the price does.
export const isLocked = (it) => it?.template === 'conversion';
// Breakevens to show: none for a locked trade (older saved conversions stored the net cost here)
export const shownBreakevens = (it) => (isLocked(it) ? [] : it.breakevens || []);
// "2.10 credit", "3.40 debit", or "net cost 298.88" for a locked trade
export const priceText = (it, fmt = (v) => v.toFixed(2)) => (isLocked(it) ? `net cost ${fmt(it.net)}` : it.net < 0 ? `${fmt(-it.net)} credit` : `${fmt(it.net)} debit`);

// Fill price for one leg: mid (default) or natural (pay the ask, receive the bid)
export function legPrice(leg, q, fill) {
  if (!q) return NaN;
  if (fill === 'natural' && isFinite(q.bid) && isFinite(q.ask) && q.ask > 0) return leg.qty > 0 ? q.ask : q.bid;
  return q.price;
}

// Price, analyze and filter one idea. quotes: Map(key -> { price, bid, ask }) where key = leg streamer or a model key.
export function evaluate(s, ctx) {
  const { legs, S, iv, T, multiplier = 100 } = ctx;
  const net = legs.reduce((a, l) => a + l.qty * l.price, 0);
  const a = analyze(legs, net, S, iv, T);
  const m = multiplier;
  const idea = {
    net, credit: net < 0 ? -net : 0, debit: net > 0 ? net : 0,
    maxGain: a.maxGain === Infinity ? null : a.maxGain * m, maxLoss: a.maxLoss === -Infinity ? null : -a.maxLoss * m,
    breakevens: a.breakevens, pop: a.pop,
  };
  idea.rr = idea.maxGain != null && idea.maxLoss >= 1 ? idea.maxGain / idea.maxLoss : null;
  // return on the money at risk, per year (for a buy-write: the return if called away, annualized)
  idea.annual = idea.rr != null && ctx.dte > 0 ? idea.rr * 365 / ctx.dte : null;
  const call = legs.find((l) => l.type === 'C' && l.qty < 0);
  if (legs.some((l) => l.type === 'S') && call) {
    idea.protection = (S - net) / S;                          // how far the stock can fall before a loss
    idea.extrinsic = call.price - Math.max(0, S - call.strike); // time value of the short call
    idea.ifCalled = idea.rr;
  }
  const put = legs.length === 1 && legs[0].type === 'P' && legs[0].qty < 0 ? legs[0] : null;
  if (put) {
    const be = put.strike - put.price;
    idea.protection = (S - be) / S;                            // how far the stock can fall before a loss
    idea.extrinsic = put.price - Math.max(0, put.strike - S);  // time value of the short put
  }
  if (s.template === 'conversion' && legs.length === 3) {
    const put = legs.find((l) => l.type === 'P'), K = put?.strike, d = ctx.dte;
    const div = s.inclDiv === false ? 0 : (ctx.div || 0);
    if (K && d > 0 && net > 0) {
      const c = conversionMath({ K, D: net, d, div, fees: s.fees || 0, funding: s.funding, marginRate: s.marginRate || 0, rf: s.rf || 0 });
      Object.assign(idea, { conv: { ...c, div }, rr: c.ror / 100, annual: c.ann / 100, maxGain: c.profit, maxLoss: c.profit < 0 ? -c.profit : 0, pop: c.profit > 0 ? 1 : 0,
        breakevens: [] });   // the profit is locked at any price, so there is no breakeven (net is just the cost per share)
      delete idea.protection; delete idea.extrinsic; delete idea.ifCalled;   // buy-write measures; the put already protects the stock
      const call = legs.find((l) => l.type === 'C');
      if (div > 0 && call) idea.earlyRisk = call.price - Math.max(0, S - K) < div;   // the call's time value is under the dividend
    } else { idea.conv = null; idea.rr = null; idea.annual = null; }
  }
  if (s.template === 'put_financed_call_spread') {
    const calls = legs.filter((l) => l.type === 'C').map((l) => l.strike).sort((a, b) => a - b);
    const width = calls.length === 2 ? calls[1] - calls[0] : null;
    if (width) {
      const credit = -net, maxProfit = width + credit;        // per share, at the short call or above
      idea.share = maxProfit > 0 ? credit / maxProfit : null;  // credit as a share of the max profit (negative = a debit)
      idea.annual = null; idea.rr = idea.maxLoss >= 1 && idea.maxGain != null ? idea.maxGain / idea.maxLoss : null;
    }
  }
  const fails = [];
  if (s.template === 'conversion' && s.minExcess != null && s.minExcess !== '' && !(idea.conv?.excess >= s.minExcess))
    fails.push(`vs risk-free ${idea.conv ? idea.conv.excess.toFixed(2) : '-'} < ${s.minExcess} pts`);
  const ivr = ctx.ivRank;
  const noIvr = s.template === 'put_financed_call_spread' && s.strikeMode === 'pfcs';   // RSB picks its long call by delta instead
  if (!noIvr && s.ivRankMin != null && !(ivr >= s.ivRankMin)) fails.push(ivr == null ? 'no IV rank' : `IV rank ${(ivr * 100).toFixed(0)} < ${(s.ivRankMin * 100).toFixed(0)}`);
  if (!noIvr && s.ivRankMax != null && !(ivr <= s.ivRankMax)) fails.push(ivr == null ? 'no IV rank' : `IV rank ${(ivr * 100).toFixed(0)} > ${(s.ivRankMax * 100).toFixed(0)}`);
  if (s.minPop != null && !(idea.pop >= s.minPop)) fails.push(`PoP ${(idea.pop * 100).toFixed(0)}% < ${(s.minPop * 100).toFixed(0)}%`);
  if (s.minCredit != null && !(idea.credit >= s.minCredit)) fails.push(`credit ${idea.credit.toFixed(2)} < ${s.minCredit}`);
  if (s.maxDebit != null && idea.debit > s.maxDebit) fails.push(`debit ${idea.debit.toFixed(2)} > ${s.maxDebit}`);
  if (s.maxLoss != null && (idea.maxLoss == null || idea.maxLoss > s.maxLoss)) fails.push(`max loss ${idea.maxLoss == null ? 'uncapped' : Math.round(idea.maxLoss)} > ${s.maxLoss}`);
  if (s.minAnnual != null && !(idea.annual >= s.minAnnual)) fails.push(`return/yr ${idea.annual == null ? '-' : (idea.annual * 100).toFixed(1) + '%'} < ${(s.minAnnual * 100).toFixed(1)}%`);
  if (s.maxAnnual != null && idea.annual > s.maxAnnual) fails.push(`return/yr ${(idea.annual * 100).toFixed(1)}% > ${(s.maxAnnual * 100).toFixed(1)}%`);
  if (s.maxSpreadExtr != null && ctx.spread != null && idea.extrinsic != null) {
    const r = idea.extrinsic > 0 ? ctx.spread / idea.extrinsic : Infinity;
    if (r > s.maxSpreadExtr) fails.push(`bid/ask spread ${isFinite(r) ? (r * 100).toFixed(0) + '%' : 'over all'} of extrinsic > ${(s.maxSpreadExtr * 100).toFixed(0)}%`);
  }
  if (s.minProtection != null && !(idea.protection >= s.minProtection)) fails.push(`protection ${idea.protection == null ? '-' : (idea.protection * 100).toFixed(1) + '%'} < ${(s.minProtection * 100).toFixed(1)}%`);
  if (s.minExtrinsic != null && !(idea.extrinsic >= s.minExtrinsic)) fails.push(`extrinsic ${idea.extrinsic == null ? '-' : idea.extrinsic.toFixed(2)} < ${s.minExtrinsic}`);
  if (s.minRR != null && !(idea.rr >= s.minRR)) fails.push(`reward/risk ${idea.rr == null ? '-' : idea.rr.toFixed(2)} < ${s.minRR}`);
  if (s.earnings !== 'any') {
    const e = ctx.earnings?.date, inside = !!e && e <= ctx.expiry;
    if (s.earnings === 'avoid' && inside) fails.push(`earnings ${e} before expiration`);
    if (s.earnings === 'only' && !inside) fails.push('no earnings before expiration');
  }
  if (s.minOI != null && ctx.oi != null && ctx.oi < s.minOI) fails.push(`OI ${ctx.oi} < ${s.minOI}`);
  if (s.minVol != null && ctx.volume != null && ctx.volume < s.minVol) fails.push(`volume ${ctx.volume} < ${s.minVol}`);
  if (s.minDelta != null && ctx.delta != null && s.strikeMode !== 'delta' && Math.abs(ctx.delta) < s.minDelta) fails.push(`delta ${Math.abs(ctx.delta).toFixed(2)} < ${s.minDelta}`);
  if (s.maxDelta != null && ctx.delta != null && Math.abs(ctx.delta) > s.maxDelta) fails.push(`delta ${Math.abs(ctx.delta).toFixed(2)} > ${s.maxDelta}`);
  if (legs.some((l) => !(l.price >= 0))) fails.push('missing option prices');
  idea.fails = fails;
  return idea;
}

export function legsText(legs) {
  const f = (k) => (Number.isInteger(k) ? k : k.toFixed(k * 2 % 1 === 0 ? 1 : 2));
  return legs.map((l) => (l.type === 'S' ? `${l.qty > 0 ? '+' : '-'}${Math.abs(l.qty) * 100}sh`
    : `${l.qty > 0 ? '+' : '-'}${Math.abs(l.qty) > 1 ? Math.abs(l.qty) + '×' : ''}${f(l.strike)}${l.type}`)).join('/');
}
