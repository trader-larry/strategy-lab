// Strategy templates, saved strategy definitions, and turning a template into concrete legs.
import { analyze } from './math.js';

// Strikes are picked from the expected move (EM) for the expiration, the way options.ai's QuickStrike does:
//  atm  = strike nearest the price
//  up   = strike nearest price + EM x emMult      dn = strike nearest price - EM x emMult
//  wing = `wing` strikes further out than the short strike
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
};
export const QUICK = { bullish: ['long_call', 'call_debit_spread', 'bull_put_spread'], neutral: ['iron_condor', 'iron_fly'], bearish: ['long_put', 'put_debit_spread', 'bear_call_spread'] };

export function newStrategy(over = {}) {
  return {
    id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: 'New strategy', template: 'bull_put_spread', enabled: true, symbols: '',
    dteMin: 21, dteMax: 45, dteTarget: 30, emMult: 1, wing: 1, fill: 'mid',
    ivRankMin: null, ivRankMax: null, minPop: null, minCredit: null, maxDebit: null, maxLoss: null, minRR: null,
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
  ];
}

// Pick the expiration with DTE in [min, max] closest to target.
export function pickExpiration(chain, s) {
  const ok = chain.expirations.filter((e) => e.dte >= s.dteMin && e.dte <= s.dteMax && e.strikes.length);
  if (!ok.length) return null;
  return ok.reduce((a, b) => (Math.abs(b.dte - s.dteTarget) < Math.abs(a.dte - s.dteTarget) ? b : a));
}

// Concrete legs for a template: [{ type, strike, qty, streamer }] or { error }
export function buildLegs(templateId, exp, S, em, { emMult = 1, wing = 1 } = {}) {
  const t = TEMPLATES[templateId];
  if (!t) return { error: 'unknown template' };
  const ks = exp.strikes;
  const nearest = (x) => ks.reduce((bi, k, i) => (Math.abs(k.strike - x) < Math.abs(ks[bi].strike - x) ? i : bi), 0);
  const atm = nearest(S);
  let up = nearest(S + em * emMult), dn = nearest(S - em * emMult);
  if (up <= atm) up = Math.min(ks.length - 1, atm + 1);
  if (dn >= atm) dn = Math.max(0, atm - 1);
  const w = Math.max(1, Math.round(wing));
  const idx = { atm, up, dn, 'up+wing': up + w, 'dn-wing': dn - w };
  const legs = [];
  for (const [side, type, where] of t.legs) {
    const i = idx[where];
    if (i < 0 || i >= ks.length) return { error: 'not enough strikes' };
    const k = ks[i];
    legs.push({ type, strike: k.strike, qty: side === '+' ? 1 : -1, streamer: type === 'C' ? k.callStreamer : k.putStreamer, symbol: type === 'C' ? k.call : k.put });
  }
  if (new Set(legs.map((l) => l.type + l.strike + l.qty)).size !== legs.length) return { error: 'strikes overlap' };
  return { legs };
}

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
  idea.rr = idea.maxGain != null && idea.maxLoss > 0 ? idea.maxGain / idea.maxLoss : null;
  const fails = [];
  const ivr = ctx.ivRank;
  if (s.ivRankMin != null && !(ivr >= s.ivRankMin)) fails.push(ivr == null ? 'no IV rank' : `IV rank ${(ivr * 100).toFixed(0)} < ${(s.ivRankMin * 100).toFixed(0)}`);
  if (s.ivRankMax != null && !(ivr <= s.ivRankMax)) fails.push(ivr == null ? 'no IV rank' : `IV rank ${(ivr * 100).toFixed(0)} > ${(s.ivRankMax * 100).toFixed(0)}`);
  if (s.minPop != null && !(idea.pop >= s.minPop)) fails.push(`PoP ${(idea.pop * 100).toFixed(0)}% < ${(s.minPop * 100).toFixed(0)}%`);
  if (s.minCredit != null && !(idea.credit >= s.minCredit)) fails.push(`credit ${idea.credit.toFixed(2)} < ${s.minCredit}`);
  if (s.maxDebit != null && idea.debit > s.maxDebit) fails.push(`debit ${idea.debit.toFixed(2)} > ${s.maxDebit}`);
  if (s.maxLoss != null && (idea.maxLoss == null || idea.maxLoss > s.maxLoss)) fails.push(`max loss ${idea.maxLoss == null ? 'uncapped' : Math.round(idea.maxLoss)} > ${s.maxLoss}`);
  if (s.minRR != null && !(idea.rr >= s.minRR)) fails.push(`reward/risk ${idea.rr == null ? '-' : idea.rr.toFixed(2)} < ${s.minRR}`);
  if (s.earnings !== 'any') {
    const e = ctx.earnings?.date, inside = !!e && e <= ctx.expiry;
    if (s.earnings === 'avoid' && inside) fails.push(`earnings ${e} before expiration`);
    if (s.earnings === 'only' && !inside) fails.push('no earnings before expiration');
  }
  if (legs.some((l) => !(l.price >= 0))) fails.push('missing option prices');
  idea.fails = fails;
  return idea;
}

export function legsText(legs) {
  const f = (k) => (Number.isInteger(k) ? k : k.toFixed(k * 2 % 1 === 0 ? 1 : 2));
  return legs.map((l) => `${l.qty > 0 ? '+' : '-'}${f(l.strike)}${l.type}`).join('/');
}
