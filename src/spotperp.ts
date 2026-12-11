// Spot vs perp cumulative delta for one coin: trades from every spot venue
// and every perpetual venue that lists it, whatever market the agent asked
// about, split into two CVDs (the screener's useSpotPerpFlow, headless).
// Sockets are shared with the LiveMarkets through the adapter pool.

import type { BaseExchangeAdapter } from "@/lib/adapters/base";
import { assetFor, venuesWithData } from "@/lib/config/instruments";
import { isStockSymbol, stockFor, stockSymbol } from "@/lib/config/stocks";
import { SpotPerpCvd } from "@/lib/engine/spotPerpCvd";
import { acquireAdapter, releaseAdapter } from "@/lib/session/adapterPool";
import type { MarketType, NormalizedTrade, Venue, VenueConnection } from "@/lib/types/market";
import { MarketError, normalizeSymbol } from "./resolve";

interface Held {
  adapter: BaseExchangeAdapter;
  venue: Venue;
  marketType: MarketType;
  listener: (trade: NormalizedTrade) => void;
}

export class SpotPerpStream {
  readonly tracker = new SpotPerpCvd();
  readonly startedAt = Date.now();
  readonly spotVenues: readonly Venue[];
  readonly perpVenues: readonly Venue[];
  lastAccess = Date.now();
  lastTradeAt = 0;
  private held: Held[] = [];

  /** `connect: false` builds the tracker without opening sockets (tests). */
  constructor(readonly symbol: string, connect = true) {
    this.spotVenues = venuesWithData(symbol, "spot");
    this.perpVenues = venuesWithData(symbol, "perpetual");
    if (!connect) return;
    const markets: [readonly Venue[], MarketType][] = [[this.spotVenues, "spot"], [this.perpVenues, "perpetual"]];
    for (const [venues, marketType] of markets) {
      for (const venue of venues) {
        const adapter = acquireAdapter(venue, symbol, marketType);
        if (!adapter) continue;
        // Stamp the market from the venue rather than trusting each parser.
        const listener = (trade: NormalizedTrade) => this.add({ ...trade, marketType });
        adapter.on("trade", listener);
        this.held.push({ adapter, venue, marketType, listener });
      }
    }
  }

  add(trade: NormalizedTrade): void {
    this.lastTradeAt = Date.now();
    this.tracker.add(trade);
  }

  get ageMs(): number {
    return Date.now() - this.startedAt;
  }

  touch(): this {
    this.lastAccess = Date.now();
    return this;
  }

  connections(): (VenueConnection & { market_type: MarketType })[] {
    return this.held.map(({ adapter, marketType }) => ({ ...adapter.getStatus(), market_type: marketType }));
  }

  /** Wait until both markets have printed, or every venue failed, up to `timeoutMs`. */
  async waitReady(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const points = this.tracker.points(3600);
      const last = points[points.length - 1];
      if (last && last.spotVolume > 0 && last.perpVolume > 0) return;
      const conns = this.connections();
      if (conns.length && conns.every((c) => c.status === "error" || c.status === "offline")) return;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  dispose(): void {
    for (const { adapter, venue, marketType, listener } of this.held) {
      adapter.removeListener("trade", listener);
      releaseAdapter(venue, this.symbol, marketType);
    }
    this.held = [];
  }
}

/** Crypto symbol for a spot/perp split, or a MarketError explaining why there is none. */
export function spotPerpSymbol(raw: string): string {
  const symbol = normalizeSymbol(raw);
  const crypto = !isStockSymbol(symbol) && assetFor(symbol);
  if (!crypto) {
    const stock = isStockSymbol(symbol) || stockFor(stockSymbol(symbol.replace(/USDT$/, "")));
    throw new MarketError(
      stock
        ? `${raw} is a US stock perpetual: it has no spot market, so there is no spot/perp split.`
        : `${symbol} is not in the instrument catalog. Call list_markets to see the supported assets.`
    );
  }
  const spot = venuesWithData(symbol, "spot");
  const perp = venuesWithData(symbol, "perpetual");
  if (!spot.length || !perp.length) {
    throw new MarketError(`${symbol} trades only as ${spot.length ? "spot" : "a perpetual"}, so there is no spot/perp split.`);
  }
  return symbol;
}
