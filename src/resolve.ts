// Normalizes the loose market names agents send ("btc", "ETH-PERP",
// "sol/usdt", "XBTUSD", "TSLA.US") into the screener's symbol / venue / market type.

import { venueSupports, venuesForSelection } from "@/lib/adapters/capabilities";
import { assetFor, ALL_ASSETS } from "@/lib/config/instruments";
import { isStockSymbol, stockFor, stockSymbol, STOCK_SYMBOLS } from "@/lib/config/stocks";
import type { MarketType, Timeframe, Venue, VenueSelection } from "@/lib/types/market";

export const PERP_VENUES: Venue[] = ["binance-futures", "bybit-futures", "okx-futures", "hyperliquid", "bitget-futures", "deribit", "gate-futures", "kucoin-futures", "kraken-futures", "htx-futures"];
export const SPOT_VENUES: Venue[] = ["binance-spot", "coinbase-spot", "okx-spot", "bybit-spot", "bitget-spot", "gate-spot", "kucoin-spot", "kraken-spot", "htx-spot"];
export const TIMEFRAMES: Timeframe[] = ["1m", "5m", "15m", "30m", "1h", "4h"];

export interface MarketSpec {
  symbol: string; // BTCUSDT, or TSLA.US for a US stock perpetual
  marketType: MarketType;
  selection: VenueSelection;
  venues: Venue[];
  key: string;
}

export class MarketError extends Error {}

/** "TSLA.US", "tsla us", "NVDA-STOCK" → the stock namespace; null for anything else. */
function explicitStock(raw: string): string | null {
  const m = /^([A-Z0-9]+)[\s._\-/:]*(US|STOCK)$/.exec(raw.trim().toUpperCase());
  return m && m[1] ? stockSymbol(m[1].replace(/(USDT|USD)$/, "") || m[1]) : null;
}

/**
 * "btc", "BTC-PERP", "btc/usdt", "XBTUSD" → "BTCUSDT"; "TSLA.US" → "TSLA.US".
 * A bare stock ticker ("TSLA") is resolved by resolveMarket, since a crypto
 * asset with the same ticker takes precedence.
 */
export function normalizeSymbol(raw: string): string {
  const stock = explicitStock(raw);
  if (stock) return stock;
  const cleaned = raw.trim().toUpperCase().replace(/[\s_\-/:.]/g, "");
  let base = cleaned.replace(/(PERPETUAL|PERP|SWAP|SPOT)$/, "").replace(/(USDT|USDC|USD)$/, "");
  if (base === "XBT") base = "BTC";
  if (!base) throw new MarketError(`Cannot read a symbol from "${raw}"`);
  return `${base}USDT`;
}

/** Venue aliases: "binance" + perpetual → binance-futures, "all" → every venue listing the market. */
function resolveVenue(raw: string | undefined, marketType: MarketType): VenueSelection {
  const v = (raw ?? "all").trim().toLowerCase();
  if (["all", "aggregate", "aggregated", "all-perps", "all-spot", "*", ""].includes(v)) {
    return marketType === "perpetual" ? "all-perps" : "all-spot";
  }
  const pool = marketType === "perpetual" ? PERP_VENUES : SPOT_VENUES;
  const exact = pool.find((venue) => venue === v);
  if (exact) return exact;
  const brand = v.replace(/[-_ ]?(futures|perp|perps|perpetual|swap|spot)$/, "");
  const match = pool.find((venue) => venue.replace(/-(futures|spot)$/, "") === brand);
  if (match) return match;
  throw new MarketError(`Unknown ${marketType} venue "${raw}". Use one of: all, ${pool.join(", ")}`);
}

export function resolveMarket(rawSymbol: string, rawVenue?: string, rawMarketType?: string): MarketSpec {
  let symbol = normalizeSymbol(rawSymbol);
  const marketType: MarketType = (rawMarketType ?? "").toLowerCase() === "spot" ? "spot" : "perpetual";
  // A ticker that is not a crypto asset may be a US stock perpetual ("TSLA" → "TSLA.US").
  if (!isStockSymbol(symbol) && !assetFor(symbol)) {
    const stock = stockSymbol(symbol.replace(/USDT$/, ""));
    if (stockFor(stock)) symbol = stock;
  }
  if (isStockSymbol(symbol)) {
    if (!stockFor(symbol)) {
      throw new MarketError(`${symbol} is not a listed US stock perpetual. Call list_markets with kind "stocks" to see the ${STOCK_SYMBOLS.length} supported stocks and ETFs.`);
    }
    if (marketType === "spot") {
      throw new MarketError(`${symbol} trades only as a perpetual (US stock perps have no spot market). Use market_type "perp".`);
    }
  } else if (!assetFor(symbol)) {
    throw new MarketError(`${symbol} is not in the instrument catalog. Call list_markets to see the ${ALL_ASSETS.length} supported crypto assets and ${STOCK_SYMBOLS.length} US stock perpetuals.`);
  }
  const selection = resolveVenue(rawVenue, marketType);
  const venues = venuesForSelection(selection, marketType, symbol);
  if (!venues.length || venues.some((venue) => !venueSupports(venue, symbol, marketType))) {
    const listed = venuesForSelection(marketType === "perpetual" ? "all-perps" : "all-spot", marketType, symbol);
    throw new MarketError(
      `${selection} has no ${marketType} market for ${symbol}.` + (listed.length ? ` Venues that do: ${listed.join(", ")}` : ` No venue lists a ${marketType} market for it.`)
    );
  }
  return { symbol, marketType, selection, venues, key: `${symbol}|${marketType}|${selection}` };
}
