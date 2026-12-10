// Option math: normal distribution, Black-Scholes, expected move, payoff, breakevens and PoP.

// Standard normal CDF (Abramowitz-Stegun 7.1.26 via erf, error < 1.5e-7)
export function ncdf(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

// Black-Scholes price of a call or put (no rates or dividends: close enough for idea screening).
export function bsPrice(type, S, K, T, iv) {
  if (!(T > 0) || !(iv > 0)) return Math.max(0, type === 'C' ? S - K : K - S);
  const v = iv * Math.sqrt(T);
  const d1 = (Math.log(S / K) + v * v / 2) / v, d2 = d1 - v;
  return type === 'C' ? S * ncdf(d1) - K * ncdf(d2) : K * ncdf(-d2) - S * ncdf(-d1);
}

// Black-Scholes delta (no rates or dividends): call 0..1, put -1..0
export function bsDelta(type, S, K, T, iv) {
  if (!(T > 0) || !(iv > 0)) return type === 'C' ? (S > K ? 1 : 0) : (S < K ? -1 : 0);
  const v = iv * Math.sqrt(T), d1 = (Math.log(S / K) + v * v / 2) / v;
  return type === 'C' ? ncdf(d1) : ncdf(d1) - 1;
}

// "2026-12-31" -> unix ms of 4:00 PM New York that day (when most options stop trading)
export function expiryTime(date) {
  const [y, m, d] = date.split('-').map(Number);
  for (const off of [5, 4]) { // EST is UTC-5, EDT UTC-4
    const t = Date.UTC(y, m - 1, d, 16 + off);
    const hh = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date(t));
    if (Number(hh) === 16) return t;
  }
  return Date.UTC(y, m - 1, d, 21);
}
// Years until expiration (calendar time), at least ~1 hour
export function yearsTo(date, now = Date.now()) { return Math.max(1 / (365 * 24), (expiryTime(date) - now) / (365 * 864e5)); }
export function daysTo(date, now = Date.now()) { return (expiryTime(date) - now) / 864e5; }

// IV at `days` from a term structure [{ days, iv }]: total variance interpolated linearly (as in desktop-charts).
export function ivAt(terms, days) {
  if (!terms?.length) return null;
  terms = [...terms].sort((a, b) => a.days - b.days);
  if (days <= terms[0].days || terms.length === 1) return days <= terms[0].days ? terms[0].iv : terms[terms.length - 1].iv;
  for (let i = 1; i < terms.length; i++) {
    const a = terms[i - 1], b = terms[i];
    if (days <= b.days) {
      const w = a.iv ** 2 * a.days + (b.iv ** 2 * b.days - a.iv ** 2 * a.days) * (days - a.days) / (b.days - a.days);
      return Math.sqrt(Math.max(0, w) / days);
    }
  }
  return terms[terms.length - 1].iv;
}

// IV for an expiration date from market metrics: its own listed IV, else interpolated.
export function ivForExpiry(m, date, now = Date.now()) {
  if (!m) return null;
  const hit = (m.expirations || []).find((e) => e.date === date);
  if (hit) return hit.iv;
  const days = daysTo(date, now);
  const terms = (m.expirations || []).length ? m.expirations.map((e) => ({ days: daysTo(e.date, now), iv: e.iv })).filter((t) => t.days > 0) : m.terms;
  return ivAt(terms, days);
}

// Expected move (1 standard deviation) by expiration
export function expectedMove(S, iv, T) { return S * iv * Math.sqrt(T); }

// ---------- payoff ----------
// legs: [{ type: 'C'|'P'|'S', strike, qty (+ long, - short), price (per share) }]
// type 'S' is 100 shares of the stock per qty (no strike), so one buy-write is +1 S and -1 C.
// net = sum(qty * price): > 0 is a debit you pay, < 0 a credit you receive. Values per share; x multiplier for $.
export function payoffAt(legs, net, S) {
  let v = -net;
  for (const l of legs) v += l.qty * (l.type === 'S' ? S : Math.max(0, l.type === 'C' ? S - l.strike : l.strike - S));
  return v;
}

// Max gain, max loss, breakevens and PoP of a position held to expiration.
// PoP: chance the underlying finishes where the payoff is above zero, lognormal with the expiration's IV.
export function analyze(legs, net, S, iv, T) {
  const ks = [...new Set(legs.filter((l) => l.type !== 'S').map((l) => l.strike))].sort((a, b) => a - b);
  const pts = [0, ...ks];
  const vals = pts.map((x) => payoffAt(legs, net, x));
  const callQty = legs.filter((l) => l.type === 'C' || l.type === 'S').reduce((a, l) => a + l.qty, 0);
  const slopeUp = callQty; // payoff slope above the highest strike
  const hi = ks[ks.length - 1] || S;
  let maxGain = Math.max(...vals, payoffAt(legs, net, hi));
  let maxLoss = Math.min(...vals, payoffAt(legs, net, hi));
  const uncappedGain = slopeUp > 0, uncappedLoss = slopeUp < 0;
  // breakevens on each straight piece
  const bes = [];
  const seg = [...pts, hi * 10];
  const segVals = seg.map((x) => payoffAt(legs, net, x));
  for (let i = 0; i < seg.length - 1; i++) {
    const a = segVals[i], b = segVals[i + 1];
    if (a === 0 && i > 0) { if (!bes.includes(seg[i])) bes.push(seg[i]); continue; }
    if ((a < 0 && b > 0) || (a > 0 && b < 0)) bes.push(seg[i] + (seg[i + 1] - seg[i]) * (-a) / (b - a));
  }
  // PoP: sum the probability of every interval where the payoff is positive
  const P = (x) => { // P(S_T <= x)
    if (x <= 0) return 0;
    if (!(iv > 0) || !(T > 0)) return S <= x ? 1 : 0;
    const v = iv * Math.sqrt(T);
    return ncdf((Math.log(x / S) + v * v / 2) / v);
  };
  const edges = [0, ...bes.sort((a, b) => a - b), Infinity];
  let pop = 0;
  for (let i = 0; i < edges.length - 1; i++) {
    const a = edges[i], b = edges[i + 1];
    const mid = b === Infinity ? a * 2 + 1 : (a + b) / 2;
    if (payoffAt(legs, net, mid) > 1e-9) pop += (b === Infinity ? 1 : P(b)) - P(a);
  }
  return { maxGain: uncappedGain ? Infinity : maxGain, maxLoss: uncappedLoss ? -Infinity : maxLoss, breakevens: bes.sort((a, b) => a - b), pop };
}
