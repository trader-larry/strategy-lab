// Minimal tastytrade DXLink client for snapshots: subscribe to a set of symbols (stocks and options),
// wait until each has answered (or a timeout), then unsubscribe. Protocol as in desktop-charts/datafeed.js.
const FIELDS = {
  Quote: ['eventType', 'eventSymbol', 'bidPrice', 'askPrice'],
  Trade: ['eventType', 'eventSymbol', 'price'],
  Summary: ['eventType', 'eventSymbol', 'prevDayClosePrice', 'dayClosePrice', 'dayId', 'prevDayId'],
  Greeks: ['eventType', 'eventSymbol', 'price', 'volatility', 'delta', 'theta'],
  Candle: ['eventType', 'eventSymbol', 'time', 'eventFlags', 'open', 'high', 'low', 'close', 'volume'],
};
const CH = 1;
const num = (v) => (v === null || v === undefined || v === 'NaN' || v === '' ? NaN : Number(v));

export class DxLink {
  constructor() { this.ws = null; this.ready = null; this.listeners = new Set(); this.refs = new Map(); }

  connect(refresh = false) {
    if (this.ready) return this.ready;
    this.ready = new Promise(async (resolve, reject) => {
      let tok;
      try {
        const r = await fetch('/api/quote-token' + (refresh ? '?refresh' : ''));
        tok = await r.json();
        if (!r.ok) throw new Error(tok.error || 'quote token failed');
      } catch (e) { this.ready = null; return reject(e); }
      const ws = new WebSocket(tok.dxlinkUrl);
      this.ws = ws;
      let authFailures = 0;
      const timer = setTimeout(() => { reject(new Error('DXLink connection timed out')); ws.close(); }, 15000);
      ws.onopen = () => this.send({ type: 'SETUP', channel: 0, version: '0.1-DXF-JS/0.3.0', keepaliveTimeout: 60, acceptKeepaliveTimeout: 60 });
      ws.onmessage = (m) => {
        let msg; try { msg = JSON.parse(m.data); } catch { return; }
        if (msg.type === 'AUTH_STATE') {
          if (msg.state === 'UNAUTHORIZED') {
            if (authFailures++ > 0) { clearTimeout(timer); this.ready = null; ws.close(); this.connect(true).then(resolve, reject); return; }
            this.send({ type: 'AUTH', channel: 0, token: tok.token });
          } else if (msg.state === 'AUTHORIZED') {
            this.send({ type: 'CHANNEL_REQUEST', channel: CH, service: 'FEED', parameters: { contract: 'AUTO' } });
          }
        } else if (msg.type === 'CHANNEL_OPENED' && msg.channel === CH) {
          this.send({ type: 'FEED_SETUP', channel: CH, acceptAggregationPeriod: 0.1, acceptDataFormat: 'COMPACT', acceptEventFields: FIELDS });
          clearTimeout(timer); resolve();
        } else if (msg.type === 'FEED_DATA') {
          for (const e of decode(msg.data)) for (const fn of this.listeners) fn(e);
        } else if (msg.type === 'ERROR') console.warn('DXLink error', msg);
      };
      ws.onclose = () => { clearInterval(this.ka); if (this.ws === ws) { this.ws = null; this.ready = null; } };
      clearInterval(this.ka);
      this.ka = setInterval(() => this.send({ type: 'KEEPALIVE', channel: 0 }), 30000);
    });
    return this.ready;
  }
  send(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }

  // symbols: [{ symbol (streamer), kind: 'stock'|'option' }] -> Map(streamer -> { bid, ask, mid, last, prevClose, theo, iv, delta })
  async snapshot(list, timeoutMs = 6000) {
    await this.connect();
    const want = new Map(list.map((x) => [x.symbol, x.kind]));
    const out = new Map([...want.keys()].map((s) => [s, {}]));
    const done = new Set();
    const isDone = (s, q) => (want.get(s) === 'option' ? q.bid !== undefined && q.theo !== undefined : (q.last !== undefined || q.bid !== undefined) && q.prevClose !== undefined);
    return new Promise((resolve) => {
      let quietTimer = null;
      const finish = () => {
        clearTimeout(hard); clearTimeout(quietTimer); this.listeners.delete(onEvent);
        this.subscribe([...want.keys()], false);
        for (const q of out.values()) {
          if (isFinite(q.bid) && isFinite(q.ask) && q.ask > 0) q.mid = (q.bid + q.ask) / 2;
        }
        resolve(out);
      };
      const onEvent = (e) => {
        const q = out.get(e.eventSymbol); if (!q) return;
        if (e.eventType === 'Quote') { q.bid = num(e.bidPrice); q.ask = num(e.askPrice); }
        else if (e.eventType === 'Trade') { const p = num(e.price); if (p > 0) q.last = p; }
        else if (e.eventType === 'Summary') { q.prevClose = num(e.prevDayClosePrice); const c = num(e.dayClosePrice); if (c > 0) q.dayClose = c; q.dayId = num(e.dayId); q.prevDayId = num(e.prevDayId); }
        else if (e.eventType === 'Greeks') { q.theo = num(e.price); q.iv = num(e.volatility); q.delta = num(e.delta); q.theta = num(e.theta); }
        if (!done.has(e.eventSymbol) && isDone(e.eventSymbol, q)) done.add(e.eventSymbol);
        if (done.size >= want.size) { clearTimeout(quietTimer); quietTimer = setTimeout(finish, 150); }
      };
      this.listeners.add(onEvent);
      const hard = setTimeout(finish, timeoutMs);
      this.subscribe([...want.keys()], true, want);
    });
  }
  // Daily candles for the last `days` days: [{ t (unix s), o, h, l, c, v }] oldest first.
  // rth: regular trading hours only (9:30-4:00 for US stocks), so the close is the official session close.
  async candles(streamer, days = 200, timeoutMs = 8000, rth = false) {
    await this.connect();
    const sym = `${streamer}{=1d${rth ? ',tho=true' : ''}}`, base = streamer + '{';
    const bars = new Map();
    return new Promise((resolve) => {
      let quiet = null;
      const finish = () => {
        clearTimeout(hard); clearTimeout(quiet); this.listeners.delete(onEvent);
        this.send({ type: 'FEED_SUBSCRIPTION', channel: CH, remove: [{ type: 'Candle', symbol: sym }] });
        resolve([...bars.values()].sort((a, b) => a.t - b.t));
      };
      const onEvent = (e) => {
        if (e.eventType !== 'Candle' || typeof e.eventSymbol !== 'string' || !e.eventSymbol.startsWith(base)) return;
        const flags = num(e.eventFlags) || 0, t = Math.floor(num(e.time) / 1000), c = num(e.close);
        if (flags & 0x02 || !(t > 0) || !(c > 0)) { if (t > 0) bars.delete(t); }
        else bars.set(t, { t, c, h: num(e.high) > 0 ? num(e.high) : c, l: num(e.low) > 0 ? num(e.low) : c, o: num(e.open) > 0 ? num(e.open) : c, v: num(e.volume) > 0 ? num(e.volume) : 0 });
        clearTimeout(quiet);
        quiet = setTimeout(finish, flags & 0x08 || flags & 0x10 ? 50 : 1200);
      };
      this.listeners.add(onEvent);
      const hard = setTimeout(finish, timeoutMs);
      this.send({ type: 'FEED_SUBSCRIPTION', channel: CH, add: [{ type: 'Candle', symbol: sym, fromTime: Date.now() - days * 864e5 }] });
    });
  }

  // Reference-counted, so overlapping snapshots of the same symbol don't cancel each other.
  subscribe(symbols, add, kinds) {
    const changes = [];
    for (const s of symbols) {
      const n = this.refs.get(s) || 0;
      if (add) { this.refs.set(s, n + 1); if (n === 0) changes.push(s); }
      else if (n <= 1) { this.refs.delete(s); changes.push(s); } else this.refs.set(s, n - 1);
    }
    if (!changes.length) return;
    const items = [];
    for (const s of changes) {
      const types = (kinds?.get(s) || (s.startsWith('.') ? 'option' : 'stock')) === 'option' ? ['Quote', 'Greeks'] : ['Quote', 'Trade', 'Summary'];
      for (const type of types) items.push({ type, symbol: s });
    }
    for (let i = 0; i < items.length; i += 500) {
      this.send({ type: 'FEED_SUBSCRIPTION', channel: CH, [add ? 'add' : 'remove']: items.slice(i, i + 500) });
    }
  }
}

// COMPACT: ["Type", [v, v, v, ...], ...] (values repeat in FEED_SETUP field order). FULL: [{...}, ...]
function decode(data) {
  const out = [];
  if (!Array.isArray(data)) return out;
  if (data.length && typeof data[0] === 'object' && !Array.isArray(data[0])) return data;
  for (let i = 0; i < data.length; i++) {
    let type = data[i], vals = data[i + 1];
    if (Array.isArray(type)) { [type, vals] = type; } else i++;
    const fields = FIELDS[type]; if (!fields || !Array.isArray(vals)) continue;
    for (let j = 0; j + fields.length <= vals.length; j += fields.length) {
      const e = {}; fields.forEach((f, k) => { e[f] = vals[j + k]; }); out.push(e);
    }
  }
  return out;
}
