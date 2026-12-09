// Stock screen for the put-financed call spread: where a stock sits against its 52-week range, its last 5 days,
// its 20-day EMA in ATRs, and whether it has turned up. From daily bars [{ t, c, h, l }], oldest first.
export function ema(values, n) {
  const k = 2 / (n + 1); let e = values[0];
  return values.map((v, i) => (i === 0 ? e : (e = v * k + e * (1 - k))));
}
export function stockStats(bars) {
  if (!bars || bars.length < 30) return null;
  const year = bars.slice(-252), c = bars.map((b) => b.c), last = c[c.length - 1];
  const high52 = Math.max(...year.map((b) => b.h || b.c)), low52 = Math.min(...year.map((b) => b.l || b.c));
  const high3m = Math.max(...bars.slice(-63).map((b) => b.h || b.c));
  // ATR 14 (Wilder), true range from high / low / previous close
  let atr = null;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], pc = bars[i - 1].c;
    const tr = Math.max((b.h || b.c) - (b.l || b.c), Math.abs((b.h || b.c) - pc), Math.abs((b.l || b.c) - pc));
    atr = atr == null ? tr : i <= 14 ? (atr * (i - 1) + tr) / i : (atr * 13 + tr) / 14;
  }
  const e20 = ema(c, 20), e5 = ema(c, 5), n = c.length;
  const chg5 = n > 5 ? last / c[n - 6] - 1 : null;
  // z of the 5-day move against every 5-day move over the last year
  const moves = []; for (let i = Math.max(5, n - 252); i < n; i++) moves.push(c[i] / c[i - 5] - 1);
  const mean = moves.reduce((a, b) => a + b, 0) / moves.length;
  const sd = Math.sqrt(moves.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, moves.length - 1));
  // "Turned up" (a daily stand-in for an intraday turn): up today, and back over the 5-day EMA within the last 2 sessions
  const crossed = [1, 2].some((k) => n > k + 1 && c[n - k] > e5[n - k] && c[n - k - 1] <= e5[n - k - 1]);
  const turnedUp = n > 2 && last > c[n - 2] && crossed;
  return {
    last, high52, low52, high3m, atr, ema20: e20[n - 1],
    offHigh: last / high52 - 1, chg5, z5: sd > 0 && chg5 != null ? (chg5 - mean) / sd : null,
    atrVsEma: atr > 0 ? (last - e20[n - 1]) / atr : null, turnedUp,
  };
}
