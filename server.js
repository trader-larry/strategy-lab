// Strategy Lab local server.
// - Serves the web UI.
// - tastytrade REST (OAuth2): DXLink quote token, option chains and market metrics (IV, IV rank, earnings).
// - Without a tastytrade login: free delayed prices and volatility from Yahoo Finance, and options priced
//   from a model (Black-Scholes on that volatility), clearly marked as "model".
// - Saves strategies, settings, tracked ideas and optimization notes as JSON files in ./data (git-ignored).
// Credentials live ONLY in ./config.json (git-ignored). Read-only market data: no accounts, positions or orders.
// The tastytrade, Yahoo and expected-move code is copied from desktop-charts/server.js.

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'config.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const APP_VERSION = (() => { try { return require('./package.json').version || '?'; } catch { return '?'; } })();
const USER_AGENT = `strategy-lab/${APP_VERSION}`;
const FORCE_DEMO = false; // kept so the code copied from desktop-charts reads the same
const DATA_DIR = path.join(ROOT, 'data');

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return {}; }
}
function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}
function ttConfig() {
  const t = loadConfig().tastytrade || {};
  const ok = (v) => typeof v === 'string' && v.trim() && !v.startsWith('PASTE_');
  return {
    base: (t.apiBaseUrl || 'https://api.tastyworks.com').replace(/\/$/, ''),
    clientSecret: ok(t.clientSecret) ? t.clientSecret.trim() : null,
    refreshToken: ok(t.refreshToken) ? t.refreshToken.trim() : null,
  };
}
function isConfigured() {
  const c = ttConfig();
  return !FORCE_DEMO && !!(c.clientSecret && c.refreshToken);
}

// ---------------- tastytrade REST ----------------
let access = { token: null, exp: 0 };
let quote = { data: null, exp: 0 };
let lastError = null;

async function getAccessToken() {
  if (access.token && Date.now() < access.exp) return access.token;
  const c = ttConfig();
  if (!c.clientSecret || !c.refreshToken) throw new Error('tastytrade credentials are not configured');
  let r;
  try {
    r = await fetch(`${c.base}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT, Accept: 'application/json' },
      body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: c.refreshToken, client_secret: c.clientSecret }),
    });
  } catch (e) { throw new Error(`Could not reach ${c.base} (${e.cause?.code || e.message}). Check your internet connection.`); }
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.access_token) {
    throw new Error(`OAuth refresh failed (${r.status}): ${body.error_description || body.error || JSON.stringify(body).slice(0, 200)}`);
  }
  const ttl = Number(body.expires_in) > 0 ? Number(body.expires_in) : 900;
  access = { token: body.access_token, exp: Date.now() + (ttl - 60) * 1000 };
  return access.token;
}

async function tt(pathname, retry = true) {
  const c = ttConfig();
  const token = await getAccessToken();
  const r = await fetch(c.base + pathname, {
    headers: { Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT, Accept: 'application/json' },
  });
  if (r.status === 401 && retry) { access = { token: null, exp: 0 }; return tt(pathname, false); }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`tastytrade ${pathname} -> ${r.status}: ${body?.error?.message || JSON.stringify(body).slice(0, 200)}`);
  return body.data;
}

async function getQuoteToken(force) {
  if (!force && quote.data && Date.now() < quote.exp) return quote.data;
  const d = await tt('/api-quote-tokens');
  quote = { data: { token: d.token, dxlinkUrl: d['dxlink-url'], level: d.level }, exp: Date.now() + 20 * 3600 * 1000 };
  return quote.data;
}

const resolveCache = new Map();
async function resolveSymbol(sym) {
  sym = String(sym || '').trim().toUpperCase();
  if (!sym) throw new Error('empty symbol');
  if (resolveCache.has(sym)) return resolveCache.get(sym);
  let out;
  if (sym.startsWith('/')) {
    // Futures. "/ES" = product root -> front (active) month. "/ESZ6" = explicit contract.
    const root = sym.slice(1);
    let items = [];
    try { items = (await tt(`/instruments/futures?product-code[]=${encodeURIComponent(root)}`)).items || []; } catch { items = []; }
    let pick = null;
    if (items.length) {
      const live = items.filter((f) => !f['is-closing-only'] && new Date(f['expiration-date']) >= new Date(Date.now() - 864e5));
      pick = live.find((f) => f['active-month']) || live.find((f) => f['next-active-month'])
        || live.sort((a, b) => new Date(a['expiration-date']) - new Date(b['expiration-date']))[0];
    } else {
      pick = await tt(`/instruments/futures/${encodeURIComponent(sym)}`);
    }
    if (!pick || !pick['streamer-symbol']) throw new Error(`No futures contract found for ${sym}`);
    out = { symbol: sym, streamer: pick['streamer-symbol'], contract: pick.symbol,
      name: `${pick['product-code'] || root} futures ${pick.symbol} (exp ${pick['expiration-date']})`, kind: 'future',
      tick: Number(pick['tick-size']) || undefined };
  } else if (/^[A-Z]+\/[A-Z]+$/.test(sym)) {
    const c = await tt(`/instruments/cryptocurrencies/${encodeURIComponent(sym)}`);
    out = { symbol: sym, streamer: c['streamer-symbol'] || sym, name: c.description || sym, kind: 'crypto' };
  } else {
    let name = sym; let streamer = sym; let kind = 'equity';
    try {
      const e = await tt(`/instruments/equities/${encodeURIComponent(sym)}`);
      name = e.description || sym; streamer = e['streamer-symbol'] || sym;
      if (e['is-index']) kind = 'index';
    } catch { /* indexes like SPX aren't equities; stream the plain symbol */ kind = 'index'; }
    out = { symbol: sym, streamer, name, kind };
  }
  resolveCache.set(sym, out);
  return out;
}

async function searchSymbols(q) {
  const items = (await tt(`/symbols/search/${encodeURIComponent(q)}`)).items || [];
  return items.slice(0, 20).map((i) => ({ symbol: i.symbol, name: i.description, kind: i['instrument-type'] }));
}

// ---------------- Free delayed data (Yahoo Finance) ----------------
// Used when no tastytrade login is saved: futures, stocks, indexes and crypto from Yahoo
// Finance's public chart data. No account or key. Futures are the continuous front month
// and run about 10 minutes behind, stocks about 15 seconds to 15 minutes. Only symbols
// and timeframes are sent to Yahoo; nothing from config.json.
// config.json "dataSource": "demo" switches back to generated demo data.
const YF_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const YF_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', Accept: 'application/json' };
// Common futures, so search works for them and the chart title has a readable name.
const FUTURES = { // root: [name, tick size]
  ES: ['E-mini S&P 500', 0.25], MES: ['Micro E-mini S&P 500', 0.25], NQ: ['E-mini Nasdaq-100', 0.25], MNQ: ['Micro E-mini Nasdaq-100', 0.25],
  YM: ['E-mini Dow ($5)', 1], MYM: ['Micro E-mini Dow', 1], RTY: ['E-mini Russell 2000', 0.1], M2K: ['Micro E-mini Russell 2000', 0.1],
  GC: ['Gold', 0.1], MGC: ['Micro Gold', 0.1], SI: ['Silver', 0.005], SIL: ['Micro Silver', 0.005], HG: ['Copper', 0.0005], PL: ['Platinum', 0.1], PA: ['Palladium', 0.5],
  CL: ['Crude Oil WTI', 0.01], MCL: ['Micro WTI Crude Oil', 0.01], BZ: ['Brent Crude Oil', 0.01], NG: ['Natural Gas', 0.001], RB: ['RBOB Gasoline', 0.0001], HO: ['Heating Oil', 0.0001],
  ZB: ['30-Year T-Bond', 1 / 32], ZN: ['10-Year T-Note', 1 / 64], ZF: ['5-Year T-Note', 1 / 128], ZT: ['2-Year T-Note', 1 / 256],
  ZC: ['Corn', 0.25], ZS: ['Soybeans', 0.25], ZW: ['Wheat', 0.25], ZL: ['Soybean Oil', 0.01], ZM: ['Soybean Meal', 0.1], LE: ['Live Cattle', 0.025], HE: ['Lean Hogs', 0.025],
  '6E': ['Euro FX', 0.00005], '6J': ['Japanese Yen', 0.0000005], '6B': ['British Pound', 0.0001], '6A': ['Australian Dollar', 0.00005], '6C': ['Canadian Dollar', 0.00005], '6S': ['Swiss Franc', 0.00005],
  BTC: ['CME Bitcoin', 5], MBT: ['CME Micro Bitcoin', 5], ETH: ['CME Ether', 0.5],
};
const INDEXES = { SPX: '^GSPC', NDX: '^NDX', DJI: '^DJI', DJX: '^DJI', RUT: '^RUT', VIX: '^VIX', XSP: '^XSP', COMP: '^IXIC' };
const MONTH_CODES = 'FGHJKMNQUVXZ';

// App symbol -> { symbol (as the app shows it), yahoo (ticker), kind }
function yfMap(input) {
  let sym = String(input || '').trim().toUpperCase();
  if (!sym) throw new Error('empty symbol');
  const m = /^\/?([A-Z0-9]{1,4})=F$/.exec(sym); // typed the Yahoo way: NQ=F
  if (m) sym = '/' + m[1];
  if (sym.startsWith('/')) {
    let root = sym.slice(1); let note = '';
    // A specific contract like /ESZ6 or /NQH26: Yahoo only has the continuous front month, so show that.
    const c = /^([A-Z0-9]{1,3}?)([FGHJKMNQUVXZ])(\d{1,2})$/.exec(root);
    if (c && FUTURES[c[1]] && MONTH_CODES.includes(c[2])) { root = c[1]; note = '; front month only, free data has no single contracts'; }
    return { symbol: sym, yahoo: root + '=F', kind: 'future', root, note };
  }
  const cr = /^([A-Z]+)[/-](USD|USDT|EUR)$/.exec(sym);
  if (cr) return { symbol: `${cr[1]}/${cr[2]}`, yahoo: `${cr[1]}-${cr[2] === 'USDT' ? 'USD' : cr[2]}`, kind: 'crypto' };
  if (sym.startsWith('^')) return { symbol: sym, yahoo: sym, kind: 'index' };
  if (INDEXES[sym]) return { symbol: sym, yahoo: INDEXES[sym], kind: 'index' };
  return { symbol: sym, yahoo: sym.replace(/\./g, '-'), kind: 'equity' };
}

// App timeframe -> Yahoo interval and how far back it allows (Yahoo: 1m within 30 days and 8 days
// per request, 2m-30m within 60 days, 1h within 730 days). 4h is built from 1h bars.
const YF_TF = {
  '1m': { iv: '1m', sec: 60, days: 7 }, '2m': { iv: '2m', sec: 120, days: 15 }, '5m': { iv: '5m', sec: 300, days: 30 },
  '15m': { iv: '15m', sec: 900, days: 59 }, '30m': { iv: '30m', sec: 1800, days: 59 }, '1h': { iv: '60m', sec: 3600, days: 180 },
  '4h': { iv: '60m', sec: 14400, days: 365, group: 4 }, D: { iv: '1d', sec: 86400, days: 365 * 6, daily: true }, W: { iv: '1wk', sec: 604800, days: 365 * 20, daily: true },
};

const yfCache = new Map(); // url -> { at, data }
async function yfGet(pathAndQuery, maxAgeMs) {
  const hit = yfCache.get(pathAndQuery);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.data;
  let lastErr = null;
  for (const host of YF_HOSTS) {
    try {
      const r = await fetch(host + pathAndQuery, { headers: YF_HEADERS, signal: AbortSignal.timeout(12000) });
      const body = await r.json().catch(() => null);
      if (r.ok && body) {
        if (yfCache.size > 500) yfCache.clear();
        yfCache.set(pathAndQuery, { at: Date.now(), data: body });
        return body;
      }
      const msg = body?.chart?.error?.description || body?.finance?.error?.description || `HTTP ${r.status}`;
      lastErr = new Error(`Yahoo Finance: ${msg}`);
      if (r.status === 404) break; // unknown symbol: the other host says the same
    } catch (e) { lastErr = new Error(`Could not reach Yahoo Finance (${e.cause?.code || e.name || e.message}). Check your internet connection.`); }
  }
  throw lastErr;
}

// "Y-M-D" of a unix time in a time zone
const ymdFmt = new Map();
function ymd(sec, tz) {
  if (!ymdFmt.has(tz)) ymdFmt.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }));
  return ymdFmt.get(tz).format(new Date(sec * 1000));
}
const nyMin = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function nyMinuteOfDay(sec) { const [h, m] = nyMin.format(new Date(sec * 1000)).split(':').map(Number); return h * 60 + m; }

async function yfBars(appSymbol, tfId, opts = {}) {
  const map = yfMap(appSymbol);
  const tf = YF_TF[tfId] || YF_TF['5m'];
  const now = Math.floor(Date.now() / 1000);
  let p1 = now - tf.days * 86400;
  if (opts.since) p1 = Math.max(p1, Math.floor(Number(opts.since)) - (tf.daily ? 14 * 86400 : (tf.group ? 8 : 3) * tf.sec));
  const pre = map.kind === 'equity' && !opts.rth ? 'true' : 'false';
  const q = `/v8/finance/chart/${encodeURIComponent(map.yahoo)}?interval=${tf.iv}&period1=${p1}&period2=${now + 60}&includePrePost=${pre}&events=`;
  const body = await yfGet(q, opts.since ? 8000 : 30000);
  const res = body?.chart?.result?.[0];
  if (!res) throw new Error(`No data for ${map.symbol}`);
  const ts = res.timestamp || [], qd = res.indicators?.quote?.[0] || {};
  const tz = res.meta?.exchangeTimezoneName || 'America/New_York';
  let bars = [];
  for (let i = 0; i < ts.length; i++) {
    const o = qd.open?.[i], h = qd.high?.[i], l = qd.low?.[i], c = qd.close?.[i];
    if (c == null || o == null || !isFinite(c)) continue;
    let t = ts[i];
    // Daily and weekly bars: put them at noon UTC of their trading date, so the date reads right in any time zone.
    if (tf.daily) { const [y, mo, d] = ymd(t, tz).split('-').map(Number); t = Date.UTC(y, mo - 1, d, 12) / 1000; }
    // Intraday: Yahoo stamps the newest point with the time of the latest price (e.g. 15:05:15), not the
    // start of its bar, so it would draw as an extra bar. Put it on its bar's start time.
    else { const step = tf.group ? 3600 : tf.sec; t = Math.floor(t / step) * step; }
    bars.push({ time: t, open: o, high: h ?? Math.max(o, c), low: l ?? Math.min(o, c), close: c, volume: qd.volume?.[i] || 0 });
  }
  // Two points for the same bar (the latest price on top of its bar, or today's daily bar twice): merge them.
  const byTime = new Map();
  for (const b of bars) {
    const cur = byTime.get(b.time);
    if (!cur) { byTime.set(b.time, b); continue; }
    if (tf.daily) { byTime.set(b.time, b); continue; }
    cur.high = Math.max(cur.high, b.high); cur.low = Math.min(cur.low, b.low); cur.close = b.close; cur.volume = Math.max(cur.volume, b.volume);
  }
  bars = [...byTime.values()].sort((a, b) => a.time - b.time);
  if (tf.group) bars = groupBars(bars, tf.sec, map.kind);
  return { bars, meta: res.meta || {}, map };
}

// 1h bars -> 4h bars, starting at 18:00 New York for futures, 9:30 for stocks, midnight UTC for crypto.
function groupBars(bars, sec, kind) {
  const out = []; let cur = null;
  for (const b of bars) {
    let start;
    if (kind === 'crypto') start = Math.floor(b.time / sec) * sec;
    else {
      const anchor = kind === 'future' ? 18 * 60 : 9 * 60 + 30;
      const off = ((nyMinuteOfDay(b.time) - anchor) % 240 + 1440) % 240;
      start = b.time - off * 60;
    }
    if (!cur || cur.time !== start) { cur = { ...b, time: start }; out.push(cur); }
    else { cur.high = Math.max(cur.high, b.high); cur.low = Math.min(cur.low, b.low); cur.close = b.close; cur.volume += b.volume; }
  }
  return out;
}

function yfName(map, meta) {
  if (map.kind === 'future') return `${FUTURES[map.root]?.[0] || meta.shortName || map.root} futures (delayed${map.note || ''})`;
  return (meta.longName || meta.shortName || map.symbol) + ' (delayed)';
}

async function yfResolve(sym) {
  const map = yfMap(sym);
  let body;
  try { body = await yfGet(`/v8/finance/chart/${encodeURIComponent(map.yahoo)}?interval=1d&range=1d`, 60000); }
  catch (e) { if (/No data found|Not Found|HTTP 404/i.test(e.message)) throw new Error(`Symbol not found: ${map.symbol}`); throw e; }
  const meta = body?.chart?.result?.[0]?.meta;
  if (!meta) throw new Error(`Symbol not found: ${map.symbol}`);
  const tick = map.kind === 'future' ? FUTURES[map.root]?.[1] : undefined;
  return { symbol: map.symbol, streamer: map.symbol, name: yfName(map, meta), kind: map.kind, tick };
}

async function yfQuote(sym) {
  const map = yfMap(sym);
  const body = await yfGet(`/v8/finance/chart/${encodeURIComponent(map.yahoo)}?interval=1d&range=1d`, 15000);
  const meta = body?.chart?.result?.[0]?.meta;
  if (!meta) return { symbol: map.symbol };
  return { symbol: sym, last: meta.regularMarketPrice, prevClose: meta.previousClose ?? meta.chartPreviousClose,
    high: meta.regularMarketDayHigh, low: meta.regularMarketDayLow, volume: meta.regularMarketVolume };
}

async function yfSearch(q) {
  q = String(q || '').trim().toUpperCase().replace(/^\//, '');
  const out = [];
  for (const [root, [name]] of Object.entries(FUTURES)) {
    const rank = root === q ? 0 : root.startsWith(q) ? 1 : q.length > 1 && name.toUpperCase().split(/[\s-]+/).some((w) => w.startsWith(q)) ? 2 : -1;
    if (rank >= 0) out.push({ symbol: '/' + root, name: name + ' futures', kind: 'future', rank });
  }
  out.sort((a, b) => a.rank - b.rank).forEach((o) => delete o.rank);
  if (q.length >= 1) {
    try {
      const body = await yfGet(`/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=12&newsCount=0&listsCount=0`, 300000);
      for (const it of body?.quotes || []) {
        if (!it.symbol || /=F$/.test(it.symbol) || !['EQUITY', 'ETF', 'INDEX', 'CRYPTOCURRENCY', 'MUTUALFUND'].includes(it.quoteType)) continue;
        if (it.quoteType !== 'CRYPTOCURRENCY' && it.symbol.includes('.')) continue; // foreign listings
        const sym = it.quoteType === 'CRYPTOCURRENCY' ? it.symbol.replace('-', '/') : it.symbol;
        out.push({ symbol: sym, name: it.longname || it.shortname || '', kind: it.quoteType.toLowerCase() });
      }
    } catch { /* offline: just the futures list */ }
  }
  return out.slice(0, 20);
}

// ---------------- Expected move: implied volatility ----------------
// The Expected Move indicator asks for the market's implied volatility (IV) of a symbol:
//  - tastytrade login: the ATM IV of every listed option expiration (market metrics). Futures use the
//    futures options when tastytrade has them, else a matching ETF (/ES -> SPY ...).
//  - free data: Cboe volatility indexes from Yahoo (VIX family for the S&P 500, VXN Nasdaq, RVX Russell,
//    VXD Dow, GVZ gold, OVX oil), else the symbol's 20-day historical volatility.
// Answer: { source, label, expirations: [{ date, iv }], terms: [{ days, iv }], earnings? } with iv as a fraction (0.16 = 16%).
// earnings (tastytrade only): the next earnings report date, so the chart can mark it inside the range.
const EM_PROXY = { ES: 'SPY', MES: 'SPY', NQ: 'QQQ', MNQ: 'QQQ', RTY: 'IWM', M2K: 'IWM', YM: 'DIA', MYM: 'DIA',
  GC: 'GLD', MGC: 'GLD', SI: 'SLV', SIL: 'SLV', CL: 'USO', MCL: 'USO', NG: 'UNG', ZB: 'TLT', ZN: 'IEF', HG: 'CPER' };
const SPX_TERM = [['^VIX1D', 1], ['^VIX9D', 9], ['^VIX', 30], ['^VIX3M', 93], ['^VIX6M', 183], ['^VIX1Y', 365]];
const EM_VOLIDX = [
  [['ES', 'MES', 'SPY', 'SPX', 'XSP', '^GSPC', 'VOO', 'IVV', 'SPXW'], SPX_TERM, 'Cboe VIX indexes'],
  [['NQ', 'MNQ', 'QQQ', 'NDX', '^NDX', 'QQQM'], [['^VXN', 30]], 'Cboe VXN'],
  [['RTY', 'M2K', 'IWM', 'RUT', '^RUT'], [['^RVX', 30]], 'Cboe RVX'],
  [['YM', 'MYM', 'DIA', 'DJI', '^DJI'], [['^VXD', 30]], 'Cboe VXD'],
  [['GC', 'MGC', 'GLD', 'IAU'], [['^GVZ', 30]], 'Cboe GVZ'],
  [['CL', 'MCL', 'USO'], [['^OVX', 30]], 'Cboe OVX'],
];
const emCache = new Map(); // symbol -> { at, data }

async function ttExpectedMove(sym) {
  const root = sym.startsWith('/') ? (/^\/([A-Z0-9]{1,3}?)[FGHJKMNQUVXZ]\d{1,2}$/.exec(sym)?.[1] || sym.slice(1)) : null;
  const tries = root ? ['/' + root, EM_PROXY[root]].filter(Boolean) : [sym];
  for (const s of tries) {
    let it;
    try { it = ((await tt(`/market-metrics?symbols=${encodeURIComponent(s)}`)).items || [])[0]; } catch { continue; }
    if (!it) continue;
    const today = ymd(Math.floor(Date.now() / 1000), 'America/New_York');
    const byDate = new Map(); // several option series on one date (e.g. SPX and SPXW): keep the lowest IV
    for (const e of it['option-expiration-implied-volatilities'] || []) {
      const iv = Number(e['implied-volatility']), date = e['expiration-date'];
      if (!(iv > 0) || !date || date < today) continue;
      if (!byDate.has(date) || iv < byDate.get(date)) byDate.set(date, iv);
    }
    const expirations = [...byDate].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, iv]) => ({ date, iv }));
    const ivx = Number(it['implied-volatility-index']);
    if (!expirations.length && !(ivx > 0)) continue;
    const via = s === sym || s === '/' + root ? '' : ` (${s} options)`;
    // next earnings report (stocks): { date, when: 'BTO' before the open | 'AMC' after the close, estimated }
    const er = it.earnings, erDate = er?.['expected-report-date'];
    const earnings = !root && erDate && erDate >= today ? { date: erDate, when: er['time-of-day'] || null, estimated: !!er.estimated } : null;
    return { source: 'tastytrade', label: `tastytrade IV${via}`, expirations, terms: ivx > 0 ? [{ days: 30, iv: ivx }] : [], earnings };
  }
  return null;
}

async function yfLast(yahooSym) {
  const body = await yfGet(`/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=1d&range=5d`, 5 * 60000);
  const meta = body?.chart?.result?.[0]?.meta;
  return Number(meta?.regularMarketPrice) || null;
}
async function freeExpectedMove(sym) {
  const map = yfMap(sym);
  const key = map.kind === 'future' ? map.root : map.symbol;
  const grp = EM_VOLIDX.find(([keys]) => keys.includes(key));
  if (grp) {
    const terms = [];
    await Promise.all(grp[1].map(async ([idx, days]) => {
      const v = await yfLast(idx).catch(() => null);
      if (v > 0) terms.push({ days, iv: v / 100 });
    }));
    if (terms.length) return { source: 'volindex', label: `${grp[2]} (delayed)`, expirations: [], terms: terms.sort((a, b) => a.days - b.days) };
  }
  // historical volatility: annualized standard deviation of the last 20 daily log returns
  const body = await yfGet(`/v8/finance/chart/${encodeURIComponent(map.yahoo)}?interval=1d&range=3mo`, 30 * 60000);
  const closes = (body?.chart?.result?.[0]?.indicators?.quote?.[0]?.close || []).filter((c) => c > 0);
  const r = []; for (let i = Math.max(1, closes.length - 20); i < closes.length; i++) r.push(Math.log(closes[i] / closes[i - 1]));
  if (r.length < 10) return null;
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const sd = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1));
  const annual = map.kind === 'crypto' ? 365 : 252;
  return { source: 'hv', label: '20-day historical volatility (no options data)', expirations: [], terms: [{ days: 30, iv: sd * Math.sqrt(annual) }] };
}

async function expectedMove(sym) {
  sym = String(sym || '').trim().toUpperCase();
  if (!sym) throw new Error('empty symbol');
  const hit = emCache.get(sym);
  if (hit && Date.now() - hit.at < 5 * 60000) return hit.data;
  let out = null;
  if (isConfigured() && !lastError) out = await ttExpectedMove(sym).catch(() => null);
  if (!out && !FORCE_DEMO && dataSource() !== 'demo') out = await freeExpectedMove(sym).catch(() => null);
  out ||= { source: 'none', label: '', expirations: [], terms: [] };
  if (emCache.size > 200) emCache.clear();
  emCache.set(sym, { at: Date.now(), data: out });
  return out;
}

function dataSource() { return String(loadConfig().dataSource || 'free').toLowerCase() === 'demo' ? 'demo' : 'free'; }

// ---------------- Strategy Lab: market metrics ----------------
// IV rank, IV index, per-expiration ATM IV and next earnings for many symbols at once.
// Answer: { SYMBOL: { source, ivRank, ivPercentile, ivIndex, expirations: [{ date, iv }], terms, earnings } }
// ivRank / ivPercentile / iv are fractions (0.35 = 35%). Free data has no IV rank (null).
function frac(v) { const n = Number(v); if (!isFinite(n)) return null; return n > 1.5 ? n / 100 : n; }

// Next dividend: the announced ex-date if it's still ahead, else tastytrade's projected next date (the dashboard's rule)
function divOf(it, today) {
  const ex = it['dividend-ex-date'], nx = it['dividend-next-date'];
  const amount = Number(it['dividend-rate-per-share']) || (Number(it['annual-dividend-per-share']) || 0) / 4 || 0;
  if (ex && ex >= today) return { exDate: ex, estimated: false, amount };
  if (nx && nx >= today) return { exDate: nx, estimated: true, amount };
  return null;
}
async function ttMetrics(symbols) {
  const out = {};
  for (let i = 0; i < symbols.length; i += 50) {
    const batch = symbols.slice(i, i + 50);
    const items = (await tt(`/market-metrics?symbols=${batch.map(encodeURIComponent).join(',')}`)).items || [];
    const today = ymd(Math.floor(Date.now() / 1000), 'America/New_York');
    for (const it of items) {
      const sym = String(it.symbol || '').toUpperCase();
      const byDate = new Map();
      for (const e of it['option-expiration-implied-volatilities'] || []) {
        const iv = Number(e['implied-volatility']), date = e['expiration-date'];
        if (!(iv > 0) || !date || date < today) continue;
        if (!byDate.has(date) || iv < byDate.get(date)) byDate.set(date, iv);
      }
      const ivx = Number(it['implied-volatility-index']);
      const er = it.earnings, erDate = er?.['expected-report-date'];
      out[sym] = {
        source: 'tastytrade',
        ivRank: frac(it['implied-volatility-index-rank'] ?? it['tw-implied-volatility-index-rank']),
        ivPercentile: frac(it['implied-volatility-percentile']),
        ivIndex: ivx > 0 ? ivx : null,
        expirations: [...byDate].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, iv]) => ({ date, iv })),
        terms: ivx > 0 ? [{ days: 30, iv: ivx }] : [],
        earnings: erDate && erDate >= today ? { date: erDate, when: er['time-of-day'] || null, estimated: !!er.estimated } : null,
        dividend: divOf(it, today),
      };
    }
  }
  return out;
}

async function metrics(symbols) {
  symbols = [...new Set(symbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean))].slice(0, 300);
  let out = {};
  if (isConfigured() && !lastError) out = await ttMetrics(symbols).catch(() => ({}));
  await Promise.all(symbols.filter((s) => !out[s] || (!out[s].expirations.length && !out[s].terms.length)).map(async (s) => {
    const em = await freeExpectedMove(s).catch(() => null);
    out[s] = { source: em?.source || 'none', label: em?.label || '', ivRank: null, ivPercentile: null, ivIndex: em?.terms?.[0]?.iv ?? null,
      expirations: [], terms: em?.terms || [], earnings: out[s]?.earnings || null };
  }));
  return out;
}

// ---------------- Strategy Lab: watchlist sidebar and Symbol Overview ----------------
const isLive = () => isConfigured() && !lastError;
const numOrNull = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return isFinite(n) ? n : null; };
const firstNum = (o, ...keys) => { for (const k of keys) { const v = numOrNull(o?.[k]); if (v !== null) return v; } return null; };

// A tastytrade public watchlist (e.g. "Tasty Hourly Top Equities"), matched by name ignoring case and spaces.
// The list changes hourly, so it is cached 5 minutes. Answer: { name, symbols: [...] }
const publicCache = new Map(); // wanted name -> { at, data }
const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
async function publicWatchlist(name) {
  if (!isLive()) throw new Error('Needs your tastytrade login (Settings)');
  const hit = publicCache.get(name);
  if (hit && Date.now() - hit.at < 300e3) return hit.data;
  const want = normName(name);
  const items = (await tt('/public-watchlists')).items || [];
  const match = items.find((w) => normName(w.name) === want) || items.find((w) => normName(w.name).includes(want));
  if (!match) throw new Error(`tastytrade has no public watchlist named "${name}"`);
  let entries = match['watchlist-entries'];
  if (!entries?.length) entries = (await tt(`/public-watchlists/${encodeURIComponent(match.name)}`))['watchlist-entries'] || [];
  const data = { name: match.name, symbols: entries.map((e) => String(e.symbol || '').toUpperCase()).filter(Boolean) };
  publicCache.set(name, { at: Date.now(), data });
  return data;
}

// Raw tastytrade market-metrics items, cached 5 minutes (IV rank barely moves intraday)
const rawMetricsCache = new Map(); // symbol -> { at, item }
async function rawMetrics(symbols) {
  const stale = symbols.filter((s) => !(Date.now() - (rawMetricsCache.get(s)?.at || 0) < 300e3));
  for (let i = 0; i < stale.length; i += 50) {
    const batch = stale.slice(i, i + 50);
    const items = (await tt(`/market-metrics?symbols=${batch.map(encodeURIComponent).join(',')}`)).items || [];
    for (const s of batch) rawMetricsCache.set(s, { at: Date.now(), item: {} });
    for (const it of items) rawMetricsCache.set(String(it.symbol || '').toUpperCase(), { at: Date.now(), item: it });
  }
  return Object.fromEntries(symbols.map((s) => [s, rawMetricsCache.get(s)?.item || {}]));
}
// Raw tastytrade quotes (market-data/by-type), 100 symbols a call. Symbols it doesn't know as stocks are tried as indexes.
async function rawQuotes(symbols) {
  const out = {};
  const ask = async (type, list) => {
    for (let i = 0; i < list.length; i += 100) {
      const batch = list.slice(i, i + 100);
      const items = (await tt(`/market-data/by-type?${type}=${batch.map(encodeURIComponent).join(',')}`)).items || [];
      for (const it of items) out[String(it.symbol || '').toUpperCase()] = it;
    }
  };
  await ask('equity', symbols);
  const missing = symbols.filter((s) => !out[s]);
  if (missing.length) await ask('index', missing).catch(() => {});
  return out;
}

// IV of the expiration nearest 30 days out (at least 7 days), from the per-expiration IVs
function iv30Of(m) {
  const today = ymd(Math.floor(Date.now() / 1000), 'America/New_York');
  let best = null, iv = null;
  for (const e of m['option-expiration-implied-volatilities'] || []) {
    const v = Number(e['implied-volatility']), d = e['expiration-date'];
    if (!(v > 0) || !d || d < today) continue;
    const dte = Math.round((Date.parse(d) - Date.parse(today)) / 864e5);
    if (dte < 7) continue;
    if (best === null || Math.abs(dte - 30) < best) { best = Math.abs(dte - 30); iv = v; }
  }
  return iv;
}

// Watchlist rows: last, change %, volume, IV rank, IVX, IV30, liquidity and market cap.
// Without a login: Yahoo prices only (no IV numbers).
async function watchlistQuotes(symbols) {
  symbols = [...new Set(symbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean))].slice(0, 500);
  if (isLive()) {
    const [q, m] = await Promise.all([rawQuotes(symbols), rawMetrics(symbols).catch(() => ({}))]);
    const rows = symbols.map((s) => {
      const Q = q[s] || {}, M = m[s] || {};
      const last = firstNum(Q, 'last', 'mark', 'mid'), prev = firstNum(Q, 'prev-close', 'previous-close');
      const ivx = firstNum(M, 'implied-volatility-index'), iv30 = iv30Of(M);
      return { symbol: s, last, prevClose: prev, changePct: last && prev ? (last - prev) / prev * 100 : null, volume: firstNum(Q, 'volume', 'day-volume'),
        ivr: (() => { const v = firstNum(M, 'implied-volatility-index-rank', 'tw-implied-volatility-index-rank'); return v == null ? null : v > 1.5 ? v : v * 100; })(),
        ivx: ivx == null ? null : ivx * 100, iv30: iv30 == null ? null : iv30 * 100,
        liquidity: firstNum(M, 'liquidity-rating'), marketCap: firstNum(M, 'market-cap') };
    });
    return { source: 'tastytrade', rows };
  }
  const rows = [];
  for (let i = 0; i < symbols.length; i += 6) {
    rows.push(...await Promise.all(symbols.slice(i, i + 6).map(async (s) => {
      const y = await yfQuote(s).catch(() => ({}));
      const last = y.last ?? null, prev = y.prevClose ?? null;
      return { symbol: s, last, prevClose: prev, changePct: last && prev ? (last - prev) / prev * 100 : null, volume: y.volume ?? null,
        ivr: null, ivx: null, iv30: null, liquidity: null, marketCap: null };
    })));
  }
  return { source: 'yahoo', rows };
}

// Symbol Overview: the raw tastytrade quote, market metrics and instrument for one symbol (or Yahoo's price without a login)
async function overview(sym) {
  sym = String(sym || '').trim().toUpperCase();
  if (!sym) throw new Error('empty symbol');
  if (isLive()) {
    const [q, m, ins] = await Promise.allSettled([
      rawQuotes([sym]).then((x) => x[sym] || {}),
      tt(`/market-metrics?symbols=${encodeURIComponent(sym)}`).then((d) => d.items?.[0] || {}),
      tt(`/instruments/equities/${encodeURIComponent(sym)}`),
    ]);
    const errors = [q, m].filter((x) => x.status === 'rejected').map((x) => x.reason.message);
    return { symbol: sym, source: 'tastytrade', quote: q.value || {}, metrics: m.value || {}, instrument: ins.value || {}, errors };
  }
  const map = yfMap(sym);
  const body = await yfGet(`/v8/finance/chart/${encodeURIComponent(map.yahoo)}?interval=1d&range=1d`, 15000);
  const meta = body?.chart?.result?.[0]?.meta || {};
  return { symbol: sym, source: 'yahoo', quote: { last: meta.regularMarketPrice, 'prev-close': meta.previousClose ?? meta.chartPreviousClose,
    'day-high-price': meta.regularMarketDayHigh, 'day-low-price': meta.regularMarketDayLow, volume: meta.regularMarketVolume,
    'year-high-price': meta.fiftyTwoWeekHigh, 'year-low-price': meta.fiftyTwoWeekLow },
    metrics: {}, instrument: { description: meta.longName || meta.shortName || '' }, errors: [] };
}

// Headlines from Yahoo Finance (tastytrade has no news): its search API, then its RSS feed. Cached 10 minutes.
const newsCache = new Map();
async function news(sym, n = 10) {
  sym = String(sym || '').trim().toUpperCase();
  const hit = newsCache.get(sym);
  if (hit && Date.now() - hit.at < 600e3) return hit.data;
  const errs = [];
  const sources = [
    async () => {
      const r = await fetch(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(sym)}&quotesCount=0&newsCount=${n}`, { headers: YF_HEADERS, signal: AbortSignal.timeout(12000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      return (d.news || []).filter((x) => x.title && x.link).map((x) => ({ title: x.title, url: x.link, publisher: x.publisher || '', time: x.providerPublishTime || null,
        related: !x.relatedTickers || x.relatedTickers.includes(sym) }));
    },
    async () => {
      const r = await fetch(`https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(sym)}&region=US&lang=en-US`, { headers: { ...YF_HEADERS, Accept: 'application/rss+xml' }, signal: AbortSignal.timeout(12000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const xml = await r.text();
      const tag = (s, t) => { const m = new RegExp(`<${t}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${t}>`).exec(s); return m ? m[1].trim() : ''; };
      const unesc = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
      return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
        const t = Date.parse(tag(m[1], 'pubDate'));
        return { title: unesc(tag(m[1], 'title')), url: unesc(tag(m[1], 'link')), publisher: '', time: isFinite(t) ? Math.floor(t / 1000) : null, related: true };
      }).filter((x) => x.title && /^https?:/.test(x.url)).slice(0, n);
    },
  ];
  for (const fn of sources) {
    try {
      let items = await fn();
      items = items.filter((x) => x.related).length ? items.filter((x) => x.related) : items;
      items.sort((a, b) => (b.time || 0) - (a.time || 0));
      if (items.length) { const data = { symbol: sym, items: items.slice(0, n) }; newsCache.set(sym, { at: Date.now(), data }); return data; }
      errs.push('no headlines');
    } catch (e) { errs.push(e.message); }
  }
  throw new Error('Yahoo Finance news: ' + errs.join('; '));
}

// ---------------- Strategy Lab: option chains ----------------
// Answer: { symbol, source: 'tastytrade'|'model', multiplier, expirations: [{ date, dte, type, settlement,
//   strikes: [{ strike, call, put, callStreamer, putStreamer }] }] }
const chainCache = new Map(); // symbol -> { at, data }

async function ttChain(sym) {
  const items = (await tt(`/option-chains/${encodeURIComponent(sym)}/nested`)).items || [];
  if (!items.length) throw new Error(`No option chain for ${sym}`);
  // Several roots can list the same date (SPX monthly AM-settled and SPXW PM-settled): keep the PM one,
  // else the root with the most strikes.
  const byDate = new Map();
  for (const it of items) {
    for (const e of it.expirations || []) {
      const strikes = (e.strikes || []).map((k) => ({ strike: Number(k['strike-price']), call: k.call, put: k.put,
        callStreamer: k['call-streamer-symbol'], putStreamer: k['put-streamer-symbol'] })).filter((k) => k.strike > 0).sort((a, b) => a.strike - b.strike);
      const exp = { date: e['expiration-date'], dte: Number(e['days-to-expiration']), type: e['expiration-type'], settlement: e['settlement-type'],
        root: it['root-symbol'], strikes, multiplier: Number(it['shares-per-contract']) || 100 };
      const cur = byDate.get(exp.date);
      const better = !cur || (cur.settlement === 'AM' && exp.settlement === 'PM') || (cur.settlement === exp.settlement && strikes.length > cur.strikes.length);
      if (better) byDate.set(exp.date, exp);
    }
  }
  const expirations = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  return { symbol: sym, source: 'tastytrade', multiplier: expirations[0]?.multiplier || 100, expirations };
}

// Without tastytrade: listed-looking Friday expirations (weeklies for 8 weeks, then monthlies) and a
// strike ladder around the price. Prices come from the model in the browser.
function strikeStep(p) { return p < 5 ? 0.5 : p < 25 ? 1 : p < 100 ? 1 : p < 250 ? 2.5 : p < 1000 ? 5 : p < 3000 ? 10 : 25; }
async function modelChain(sym) {
  const q = await yfQuote(sym);
  const price = Number(q.last);
  if (!(price > 0)) throw new Error(`No price for ${sym}`);
  const step = strikeStep(price);
  const strikes = [];
  for (let k = Math.max(step, Math.floor(price * 0.5 / step) * step); k <= price * 1.5; k += step) strikes.push({ strike: +k.toFixed(4) });
  const today = new Date(ymd(Math.floor(Date.now() / 1000), 'America/New_York') + 'T12:00:00Z');
  const dates = new Set();
  for (let d = 0; d <= 400; d++) {
    const t = new Date(today.getTime() + d * 864e5);
    if (t.getUTCDay() !== 5) continue;
    const third = t.getUTCDate() >= 15 && t.getUTCDate() <= 21;
    if (d <= 56 || third) dates.add(t.toISOString().slice(0, 10));
  }
  const expirations = [...dates].map((date) => ({ date, dte: Math.round((Date.parse(date + 'T12:00:00Z') - today) / 864e5), type: 'Model', settlement: 'PM', strikes }));
  return { symbol: sym, source: 'model', multiplier: 100, price, expirations };
}

async function chain(sym) {
  sym = String(sym || '').trim().toUpperCase();
  if (!sym) throw new Error('empty symbol');
  const hit = chainCache.get(sym);
  if (hit && Date.now() - hit.at < 10 * 60000) return hit.data;
  let out = null;
  if (isConfigured() && !lastError) out = await ttChain(sym).catch(() => null);
  out ||= await modelChain(sym);
  if (chainCache.size > 300) chainCache.clear();
  chainCache.set(sym, { at: Date.now(), data: out });
  return out;
}

// Closing price of a symbol on a date (Yahoo daily bars), for settling ideas at expiration.
async function closeOn(sym, date) {
  const map = yfMap(sym);
  const t0 = Math.floor(Date.parse(date + 'T00:00:00Z') / 1000) - 5 * 86400, t1 = t0 + 12 * 86400;
  const body = await yfGet(`/v8/finance/chart/${encodeURIComponent(map.yahoo)}?interval=1d&period1=${t0}&period2=${t1}&events=`, 3600000);
  const res = body?.chart?.result?.[0];
  const ts = res?.timestamp || [], cl = res?.indicators?.quote?.[0]?.close || [];
  const tz = res?.meta?.exchangeTimezoneName || 'America/New_York';
  let best = null;
  for (let i = 0; i < ts.length; i++) { const d = ymd(ts[i], tz); if (d <= date && cl[i] > 0) best = { date: d, close: cl[i] }; }
  if (!best || best.date !== date) {
    // the market was closed that day: use the last close before it, but only once the date has passed
    if (!best || date >= ymd(Math.floor(Date.now() / 1000), 'America/New_York')) return null;
  }
  return best;
}

// ---------------- Strategy Lab: saved data ----------------
const STORES = new Set(['strategies', 'ideas', 'settings', 'notes']);
function readStore(name) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name + '.json'), 'utf8')); } catch { return null; }
}
function writeStore(name, value) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = path.join(DATA_DIR, name + '.json');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, file);
}

// ---------------- HTTP ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function serveFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}
function readBody(req, limit = 1e5) {
  return new Promise((resolve, reject) => {
    let s = ''; req.on('data', (c) => { s += c; if (s.length > limit) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch (e) { reject(e); } });
  });
}
// Only accept state-changing requests from this app's own page (blocks other websites from poking the local server).
function sameOrigin(req) {
  const host = req.headers.host || '';
  const origin = req.headers.origin;
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return false;
  return !origin || origin === `http://${host}`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) { res.writeHead(403); return res.end(); }

    if (p === '/api/status') {
      const configured = isConfigured();
      let level = null;
      if (configured) {
        try { level = (await getQuoteToken()).level; lastError = null; } catch (e) { lastError = e.message; }
      }
      return send(res, 200, { mode: configured && !lastError ? 'live' : 'free', configured, level, error: lastError });
    }
    if (p === '/api/quote-token') {
      if (!isConfigured()) return send(res, 400, { error: 'not configured' });
      return send(res, 200, await getQuoteToken(url.searchParams.has('refresh')));
    }
    if (p === '/api/public-watchlist') return send(res, 200, await publicWatchlist(url.searchParams.get('name') || ''));
    if (p === '/api/wl-quotes') return send(res, 200, await watchlistQuotes((url.searchParams.get('symbols') || '').split(',')));
    if (p === '/api/overview') return send(res, 200, await overview(url.searchParams.get('symbol')));
    if (p === '/api/news') return send(res, 200, await news(url.searchParams.get('symbol')));
    if (p === '/api/ohlc') {
      // Daily OHLC + volume for the Overview chart (Yahoo, delayed); the page uses tastytrade candles when logged in
      const out = await yfBars(url.searchParams.get('symbol'), 'D', { rth: true });
      const days = Math.min(3000, Number(url.searchParams.get('days')) || 760);
      const cut = Date.now() / 1000 - days * 86400;
      return send(res, 200, out.bars.filter((b) => b.time >= cut).map((b) => ({ t: b.time, o: b.open, h: b.high, l: b.low, c: b.close, v: b.volume })));
    }
    if (p === '/api/metrics') return send(res, 200, await metrics((url.searchParams.get('symbols') || '').split(',')));
    if (p === '/api/chain') return send(res, 200, await chain(url.searchParams.get('symbol')));
    if (p === '/api/option-quotes') {
      // REST quotes for option symbols (OCC, as the chain lists them): bid / ask / last / open interest / volume.
      // The same tastytrade endpoint the Options Dashboard's buy-write scanner reads.
      if (!isConfigured() || lastError) return send(res, 200, []);
      const syms = (url.searchParams.get('symbols') || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 100);
      if (!syms.length) return send(res, 200, []);
      const items = (await tt(`/market-data/by-type?equity-option=${syms.map(encodeURIComponent).join(',')}`)).items || [];
      const n = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
      return send(res, 200, items.map((q) => ({ symbol: q.symbol, bid: n(q.bid), ask: n(q.ask), last: n(q.last), oi: n(q['open-interest']),
        volume: n(q['day-volume'] ?? q.volume), delta: n(q.delta ?? q.greeks?.delta) })));
    }
    if (p === '/api/expected-move') return send(res, 200, await expectedMove(url.searchParams.get('symbol')));
    if (p === '/api/free/quotes') {
      const syms = (url.searchParams.get('symbols') || '').split(',').filter(Boolean).slice(0, 100);
      const out = [];
      for (let i = 0; i < syms.length; i += 6) {
        out.push(...await Promise.all(syms.slice(i, i + 6).map((s) => yfQuote(s).catch(() => ({ symbol: s })))));
      }
      return send(res, 200, out);
    }
    if (p === '/api/bars') {
      // Daily bars for the idea chart (Yahoo Finance, delayed; works with or without a tastytrade login)
      const out = await yfBars(url.searchParams.get('symbol'), 'D', { rth: true });
      const days = Math.min(1500, Number(url.searchParams.get('days')) || 180);
      const cut = Date.now() / 1000 - days * 86400;
      return send(res, 200, out.bars.filter((b) => b.time >= cut).map((b) => ({ t: b.time, c: b.close, h: b.high, l: b.low })));
    }
    if (p === '/api/close') return send(res, 200, await closeOn(url.searchParams.get('symbol'), url.searchParams.get('date')));
    if (p === '/api/search') {
      if (isConfigured() && !lastError) { try { return send(res, 200, await searchSymbols(url.searchParams.get('q') || '')); } catch { /* fall through */ } }
      return send(res, 200, await yfSearch(url.searchParams.get('q')));
    }
    const store = /^\/api\/store\/([a-z]+)$/.exec(p);
    if (store && STORES.has(store[1])) {
      if (req.method === 'GET') return send(res, 200, readStore(store[1]));
      if (req.method === 'PUT') {
        if (!sameOrigin(req)) return send(res, 403, { error: 'forbidden' });
        writeStore(store[1], await readBody(req, 20e6));
        return send(res, 200, { ok: true });
      }
    }
    if (p === '/api/config' && req.method === 'POST') {
      if (!sameOrigin(req)) return send(res, 403, { error: 'forbidden' });
      const body = await readBody(req);
      const cfg = loadConfig();
      cfg.tastytrade = cfg.tastytrade || {};
      if (body.clear) { delete cfg.tastytrade.clientSecret; delete cfg.tastytrade.refreshToken; }
      else {
        if (body.clientSecret) cfg.tastytrade.clientSecret = String(body.clientSecret).trim();
        if (body.refreshToken) cfg.tastytrade.refreshToken = String(body.refreshToken).trim();
      }
      saveConfig(cfg);
      access = { token: null, exp: 0 }; quote = { data: null, exp: 0 }; resolveCache.clear(); chainCache.clear(); emCache.clear(); lastError = null;
      if (!body.clear && isConfigured()) {
        try { await getQuoteToken(true); } catch (e) { lastError = e.message; return send(res, 200, { ok: false, error: e.message }); }
      }
      return send(res, 200, { ok: true });
    }

    const file = path.normalize(path.join(PUBLIC_DIR, p === '/' ? 'index.html' : p));
    if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
    return serveFile(res, file);
  } catch (e) {
    return send(res, 500, { error: e.message });
  }
});

// The git commit and branch this copy runs, read straight from .git (no git program needed).
// A release ZIP has no .git folder, so then only the version from package.json is shown.
function gitInfo() {
  try {
    const gitDir = path.join(ROOT, '.git');
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return { commit: head.slice(0, 7) };
    const ref = head.slice(5);
    let sha = '';
    try { sha = fs.readFileSync(path.join(gitDir, ref), 'utf8').trim(); } catch {
      const line = fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(' ' + ref));
      if (line) sha = line.split(' ')[0];
    }
    return { commit: sha.slice(0, 7), branch: ref.replace(/^refs\/heads\//, '') };
  } catch { return null; }
}
function versionLine() {
  const g = gitInfo();
  let s = `Strategy Lab v${APP_VERSION}`;
  if (g && g.commit) s += ` (commit ${g.commit}${g.branch && g.branch !== 'main' ? `, branch ${g.branch}` : ''})`;
  return s;
}
const VERSION_LINE = versionLine();
process.title = VERSION_LINE; // the cmd window's title on Windows

const PORT = Number(process.env.PORT) || loadConfig().port || 8790;
server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  ${VERSION_LINE}`);
  console.log(`  Running at  http://localhost:${PORT}\n`);
  console.log(isConfigured() ? '  Data: tastytrade (option chains, IV rank, live bid/ask over DXLink)\n'
    : '  Data: free delayed prices from Yahoo Finance; option prices are MODEL estimates.\n  For real option prices, add your tastytrade login under Settings.\n');
  console.log('  Keep this window open while you use the app. Ctrl+C stops it.\n');
});
process.on('SIGINT', () => { console.log('\n  Strategy Lab stopped.\n'); process.exit(0); });
