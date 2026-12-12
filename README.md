# Strategy Lab

Options **trade idea generation** and **paper tracking**. Strategy Lab never places or tracks real trades;
it reads market data only.

> **Not financial advice.** Strategy Lab is a personal research tool. Its ideas, prices and probabilities
> can be wrong or out of date. Check everything yourself before you trade. Use at your own risk.

- **Quick Ideas**: pick a symbol, an expiration and Bullish / Neutral / Bearish. Strategy Lab picks strikes
  from the expected move for that expiration and shows each trade's max loss, max gain, PoP, breakeven and
  price.
- **DITM Buy-Write**: buy 100 shares and sell a deep in-the-money call. Shows return if called (and per year),
  downside protection and the call's extrinsic value, with filters for each. The starter scan lists
  every call 10-30% in the money in every expiration 20-60 DTE, priced at mid,
  open interest >= 50, volume >= 5, return/yr >= 12%, best return/yr first (all editable on the Strategies tab).
- **Optimized DITM Buy-Write**: the same trade with tighter starter rules: calls 15-40% in the money with delta
  0.85 or more, 21-35 DTE, return/yr 12-18%, stock $25 or more, no 2x/3x leveraged ETFs, no earnings before expiration,
  OI >= 50, volume >= 5 and a bid/ask spread no more than 25% of the call's extrinsic value. The original DITM
  Buy-Write is unchanged.
- **Short Put (Cash-Secured Put)**: sell one put below the price. The starter strategy lists
  every put 10-30% out of the money, 20-60 DTE, mid price, OI >= 50, volume >= 5,
  |delta| <= 0.50, return/yr >= 12%, best return/yr first. ROR = premium / (strike - premium).
- **Conversion**: long 100 shares + long put + short call at the same strike, a locked-in return. The starter strategy
  checks every strike within 15% of the price (ITM only), 7-60 DTE,
  mid price, cash funded, $2 fees, OI >= 10 on both options, return/yr >= 12% and above the risk-free rate (3.7%),
  dividends counted when the ex-date is before expiration (EA flags early assignment risk). Margin funding,
  risk-free and margin rates are editable on the Strategies tab.
- **RSB (Ratio Super Bull)**: +1 call at the money, -1 call at the 52-week high, -2 puts below, LEAP expiration,
  opened for about a target credit (20% of the max profit by default). The scan screens each stock first: % off the
  52-week high (3-30%), 5-day move and its z-score, 5-day move vs a benchmark (SPY), ATR vs the 20-day EMA, and
  "turned up" (up today and back over the 5-day EMA, a daily stand-in for an intraday turn). Kill = a close more than
  2 ATR under entry. Every rule is editable; the defaults are guesses until the exact criteria are known.
- **Calculator**: Buy-Write and Conversion calculators (same formulas as the scans): load a ticker, pick an expiration
  and strike (or type the numbers from your order ticket) to see return if called, annualized, downside protection, the
  target net debit, a put comparison and, with an entry date, what closing early earns. "Track idea" adds it to the Idea Tracker.
- **Optimization Notes**: notes and documents about strategy optimization changes. Write a note (Markdown: headings,
  bold, bullets, tables), tag it with a strategy, attach files, or import a Markdown / text document as a note.
  Saved in `data/notes.json` with your other data.
- **Strategies**: saved sets of criteria: the trade (call, call spread, bull put spread, put, put spread,
  bear call spread, iron condor, iron butterfly, long straddle, DITM buy-write), DTE range, short strike as a multiple of the
  expected move, wing width, IV rank range, minimum PoP, credit, reward/risk, max loss and earnings rules.
- **Watchlist sidebar**: on every tab. Your own lists (add symbols, × to remove, rename, delete) plus tastytrade's
  public lists (**Tasty Hourly Top Equities**, **tasty IVR**, **tasty default**, **A.I. Stocks**, **52 Week Near High**,
  **tasty Fast Movers**), with a filter for liquidity, volume, price and market cap. Columns:
  last, change %, IV rank and IVX, sortable by clicking a header. Click a symbol to load it into the tab you're on
  (the Scanner's one-symbol box, Overview, Quick Ideas or the calculator); Ctrl+click on the Scanner also runs the scan.
  Drag the sidebar's right edge to resize it (double-click resets), « or Ctrl+B hides it.
  Each strategy scans its own watchlist, or custom symbols.
- **Overview**: one symbol at a glance: daily chart (SMA 50/200, volume, MACD, RSI, volume profile), next earnings and
  dividend, IV and expected move by expiration, volatility, price and 52-week range, company data, headlines,
  and your open tracked ideas on it. "Scan with" runs any strategy on the symbol.
- **Scanner**: runs every enabled strategy (or one strategy you pick, even if it's turned off) over each
  strategy's own watchlist, a watchlist you pick, the tastytrade hourly list (after the sidebar's filter), or a single
  symbol. With one strategy picked, its criteria show read-only above the results. Lists the ideas that pass and,
  if you like, the ones that missed and why.
- **Chart**: click any idea (Quick Ideas card, scanner row or tracked idea) to see it on a chart: price
  history, the expected-move cone to expiration, green/red profit and loss zones, breakevens, strikes and
  earnings. Drag the point on the right to read the profit or loss at expiration for any price.
- **Idea Tracker**: every idea you track is logged with its entry prices, re-priced when you update marks
  (automatically once a day when the app opens), and settled at the close on expiration day. The summary
  shows each strategy's win rate, P&L, and average PoP at entry, so you can see which strategies hold up.
  Strategies can auto-track every idea that passes a scan. Open / Closed / All buttons filter the list;
  Close marks an idea at today's prices and moves it to Closed (Reopen undoes it), so nothing has to be deleted.

## Run it

You need **Node.js 18 or newer** ([nodejs.org](https://nodejs.org), the LTS version). There are no npm packages.

- Windows: before you extract the ZIP, right-click it → Properties → tick **Unblock** → OK (otherwise Smart App
  Control may block `start-windows.bat`). Then extract it and double-click `start-windows.bat`.
- Mac: right-click `start-mac.command` → Open (first time), then double-click
- Anything: `node server.js`, then open http://localhost:8790

It runs on port 8790 and listens on this computer only (127.0.0.1).

## Data

Add your tastytrade login under **Settings** (a tastytrade OAuth Client Secret and Refresh Token,
created under tastytrade's API access / OAuth applications settings).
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

## License

MIT, see [LICENSE](LICENSE).

The Overview chart uses TradingView Lightweight Charts™ (Apache 2.0, copyright TradingView, Inc.), kept in
`public/vendor/` with its license so it works offline.

## Code

- `server.js`: local server. tastytrade OAuth, quote token, Yahoo and expected-move code copied from
  Desktop Charts, plus `/api/metrics`, `/api/chain`, `/api/bars`, `/api/close` and `/api/store/*`.
- `public/js/dxlink.js`: DXLink snapshot client (stock and option quotes, Greeks).
- `public/js/math.js`: Black-Scholes, expected move, payoff, breakevens, PoP.
- `public/js/strategies.js`: trade templates, strike picking and filters.
- `public/js/data.js`: scanner, Quick Ideas and tracker marking.
- `public/js/chart.js`: the idea chart (SVG).
- `public/js/sidebar.js`: the watchlist sidebar (`/api/wl-quotes`, `/api/public-watchlist`).
- `public/js/overview.js`: the Overview tab (`/api/overview`, `/api/ohlc`, `/api/news`).
- `public/js/notes.js`: the Optimization Notes tab.
- `public/js/app.js`: the UI.

