# Strategy Lab

Options **trade idea generation** and **paper tracking**. Strategy Lab never places or tracks real trades;
it reads market data only.

- **QuickStrike**: pick a symbol, an expiration and Bullish / Neutral / Bearish. Strategy Lab picks strikes
  from the expected move for that expiration and shows each trade's max loss, max gain, PoP, breakeven and
  price (like options.ai's QuickStrike).
- **Strategies**: saved sets of criteria: the trade (call, call spread, bull put spread, put, put spread,
  bear call spread, iron condor, iron butterfly, long straddle), DTE range, short strike as a multiple of the
  expected move, wing width, IV rank range, minimum PoP, credit, reward/risk, max loss and earnings rules.
- **Scanner**: runs every enabled strategy over a watchlist and lists the ideas that pass (and, if you like,
  the ones that missed and why).
- **Idea Tracker**: every idea you track is logged with its entry prices, re-priced when you update marks
  (automatically once a day when the app opens), and settled at the close on expiration day. The summary
  shows each strategy's win rate, P&L, and average PoP at entry, so you can see which strategies hold up.
  Strategies can auto-track every idea that passes a scan.

## Run it

You need **Node.js 18 or newer** ([nodejs.org](https://nodejs.org), the LTS version). There are no npm packages.

- Windows: double-click `start-windows.bat`
- Mac: right-click `start-mac.command` → Open (first time), then double-click
- Anything: `node server.js`, then open http://localhost:8790

Desktop Charts uses port 8787, so both apps can run at the same time.

## Data

Add your tastytrade login under **Settings** (the same Client Secret and Refresh Token as Desktop Charts).
It is saved only in `config.json` next to the app and used only to read market data:

| | With tastytrade | Without a login |
|---|---|---|
| Underlying price | DXLink (real time) | Yahoo Finance (delayed) |
| Option chain | tastytrade chain (real strikes and expirations) | Generated Friday expirations and strike ladder |
| Option prices | Mid of live bid/ask (tastytrade theoretical price if a leg has no market) | **Model** (Black-Scholes on the volatility below) |
| IV | Each expiration's ATM IV | Cboe volatility indexes or 20-day historical volatility |
| IV rank, earnings | tastytrade market metrics | Not available (IV rank filters don't pass) |

Every idea shows where its prices came from: `live`, `theo`, `partial` or `model`.

Saved strategies, the watchlist and tracked ideas are JSON files in `data/` (git-ignored). Back that folder up
if you care about your idea history.

## How the numbers are worked out

- **Expected move** = price × the expiration's IV × √(calendar days ÷ 365), one standard deviation (same as the
  Desktop Charts Expected Move indicator).
- **Strikes**: `atm` is the strike nearest the price; `up` / `dn` are the strikes nearest price ± expected move ×
  the strategy's multiplier; wings are N strikes further out. For example the Bull Put Spread sells the `dn`
  put and buys the put one strike below; the Call Spread buys the `atm` call and sells the `up` call.
- **Max loss / max gain** per contract (×100), held to expiration. Long calls and straddles show "Uncapped".
- **PoP**: probability the underlying finishes where the trade makes money at expiration, lognormal with the
  expiration's IV (no drift). The same breakevens drive both.

## Code

- `server.js`: local server. tastytrade OAuth, quote token, Yahoo and expected-move code copied from
  Desktop Charts, plus `/api/metrics`, `/api/chain`, `/api/close` and `/api/store/*`.
- `public/js/dxlink.js`: DXLink snapshot client (stock and option quotes, Greeks).
- `public/js/math.js`: Black-Scholes, expected move, payoff, breakevens, PoP.
- `public/js/strategies.js`: trade templates, strike picking and filters.
- `public/js/data.js`: scanner, QuickStrike and tracker marking.
- `public/js/app.js`: the UI.

Planned next: an expected-move cone chart with P&L zones and a draggable payoff point.
