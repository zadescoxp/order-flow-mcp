# Working on order-flow-mcp

- `src/lib/` is the order-flow engine and exchange adapters vendored from
  [order-flow-screener](https://github.com/zadescoxp/order-flow-screener). Node-specific changes made here:
  `net.ts` (HTTPS_PROXY + global WebSocket), KuCoin/HTX REST called directly instead of through the app's
  CORS routes, forex (Finnhub) removed (crypto and US stock perps only), the vanilla zustand store, `lastDataAt`/`getBooks()`/`getDepthSides()`/
  `tickSize` on the manager, HTX on its standard (non-AWS) hosts, one-line SDK error logs.
  Keep other engine changes upstream-compatible so fixes can be synced both ways. Last synced with upstream v2.8.0
  (US stock perps, spot/perp CVD, liquidation levels, surfaces); UI-only modules (render, layout, recording, logos) are not vendored.
- `src/market.ts`: `LiveMarket` (one per symbol × market type × venue selection, built at 1m; higher
  timeframes are merged on demand) and `MarketHub` (lazy start, idle close, pinning).
- `src/views.ts`: engine state → compact JSON. Tables are `{ columns, rows }`.
- `src/spotperp.ts`: spot vs perp CVD streams (hub-owned, idle-closed). `src/liqlevels.ts`: estimated liquidation
  levels from Binance REST history, cached until the next bar.
- `src/server.ts`: tool definitions. `src/index.ts`: CLI, stdio and Streamable HTTP transports.
- `src/screener.ts` + `src/screener-page.ts`: the live screener page (`/screener`, SSE at `/screener/stream`),
  served by the HTTP transport or its own loopback server in stdio mode. The page script avoids template
  literals because it lives inside one. `src/alerts.ts`: `wait_for` conditions. `src/tui.ts`: the `tui`
  subcommand, a full-screen ANSI board over the same screener rows (no dependencies; SDK logs are captured).
- stdout belongs to the stdio protocol: never write to it (console.log is redirected to stderr).
- `npm test` runs offline through the engine's replay path; `npm run smoke` hits the real exchanges.
- `dist/` is committed so `npx github:zadescoxp/order-flow-mcp` works without a build. Run `npm run build`
  before committing source changes; CI fails if `dist/` is stale.
- `site/` is the static website (plain HTML/CSS/JS), deployed by Vercel to mcp.order-flow.zadescoxp.com via `vercel.json`
  (no build step; a deploy is skipped unless `site/` or `vercel.json` changed).
  Logo sources and licenses are in `site/assets/CREDITS.md`.
