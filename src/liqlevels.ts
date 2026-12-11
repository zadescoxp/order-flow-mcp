// Estimated liquidation levels (the screener's liquidation heatmap): Binance
// USDⓈ-M klines with taker buy volume plus open interest history, run through
// the engine's leverage-tier model. Binance is the reference because it
// publishes open interest history for every perp it lists. Results are
// cached per symbol and window until the next bar closes.

import { venuesWithData } from "@/lib/config/instruments";
import { isStockSymbol, stockNativeSymbol } from "@/lib/config/stocks";
import {
  attachOpenInterest,
  buildLiquidationMap,
  LEVERAGE_TIERS,
  liquidationPriceRange,
  MAINTENANCE_MARGIN,
  parseLevelKlines,
  priceOfBin,
  summarizeClusters,
  type LevelBar,
  type LiquidationMap,
} from "@/lib/engine/liquidationLevels";
import { MarketError } from "./resolve";
import { iso, sig, usd } from "./views";

export const LIQUIDATION_WINDOWS = {
  "12h": { period: "5m", periodMs: 5 * 60_000, bars: 144 },
  "24h": { period: "5m", periodMs: 5 * 60_000, bars: 288 },
  "3d": { period: "15m", periodMs: 15 * 60_000, bars: 288 },
  "7d": { period: "1h", periodMs: 60 * 60_000, bars: 168 },
} as const;
export type LiquidationWindow = keyof typeof LIQUIDATION_WINDOWS;

const FAPI = "https://fapi.binance.com";
const BINS = 200;

interface Cached { bars: LevelBar[]; fetchedAt: number; expires: number }
const cache = new Map<string, Promise<Cached>>();

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (response.status === 451 || response.status === 403) {
    throw new Error(`Binance futures REST refused this server's location (HTTP ${response.status}); estimated liquidation levels need fapi.binance.com. Run the server from a region Binance serves, or set HTTPS_PROXY.`);
  }
  if (!response.ok) throw new Error(`Binance request failed (${response.status}): ${url.replace(FAPI, "").split("?")[0]}`);
  return response.json();
}

async function fetchHistory(native: string, windowKey: LiquidationWindow): Promise<Cached> {
  const win = LIQUIDATION_WINDOWS[windowKey];
  const s = encodeURIComponent(native);
  // One extra bar so the first column already has an open interest change.
  const limit = win.bars + 1;
  const [klines, oi] = await Promise.all([
    getJson(`${FAPI}/fapi/v1/klines?symbol=${s}&interval=${win.period}&limit=${limit}`),
    getJson(`${FAPI}/futures/data/openInterestHist?symbol=${s}&period=${win.period}&limit=${Math.min(500, limit)}`),
  ]);
  if (!Array.isArray(klines) || !Array.isArray(oi)) throw new Error("Unexpected Binance response");
  const bars = attachOpenInterest(parseLevelKlines(klines as unknown[][]), oi as { timestamp: number; sumOpenInterest: string }[], win.periodMs);
  const now = Date.now();
  // Refetch just after the next bar closes (Binance publishes open interest a little late).
  return { bars, fetchedAt: now, expires: Math.ceil(now / win.periodMs) * win.periodMs + 20_000 };
}

async function history(native: string, windowKey: LiquidationWindow): Promise<Cached> {
  const key = `${native}:${windowKey}`;
  const hit = cache.get(key);
  if (hit) {
    const value = await hit.catch(() => null);
    if (value && Date.now() < value.expires) return value;
  }
  const pending = fetchHistory(native, windowKey);
  cache.set(key, pending);
  pending.catch(() => cache.delete(key));
  return pending;
}

/** Binance's contract symbol for a resolved symbol ("TSLA.US" → "TSLAUSDT"), or a MarketError. */
export function binanceContract(symbol: string): string {
  if (!venuesWithData(symbol, "perpetual").includes("binance-futures")) {
    throw new MarketError(`Estimated liquidation levels use Binance USDⓈ-M open interest history, and Binance lists no ${symbol} perpetual.`);
  }
  return isStockSymbol(symbol) ? stockNativeSymbol("binance-futures", symbol) ?? symbol : symbol;
}

/** Strongest bands in the last column, merged from adjacent bins. */
function topBands(map: LiquidationMap, side: "long" | "short", price: number, count: number, decimals: (p: number) => number | null) {
  const cols = map.times.length;
  const offset = (cols - 1) * map.bins;
  const arr = side === "long" ? map.long : map.short;
  const range = { min: map.priceMin, max: map.priceMax };
  const half = (map.priceMax - map.priceMin) / map.bins / 2;
  const bands: { price: number; peak: number; low: number; high: number; notional: number }[] = [];
  let cur: (typeof bands)[number] | null = null;
  for (let b = 0; b < map.bins; b++) {
    const v = arr[offset + b];
    const p = priceOfBin(b, range, map.bins);
    if (v > 0 && (side === "long" ? p < price : p > price)) {
      // Adjacent non-empty bins read as one band, priced at its heaviest bin.
      if (!cur) bands.push((cur = { price: p, peak: v, low: p - half, high: p + half, notional: 0 }));
      if (v > cur.peak) { cur.peak = v; cur.price = p; }
      cur.high = p + half;
      cur.notional += v;
    } else cur = null;
  }
  return bands
    .sort((a, b) => b.notional - a.notional)
    .slice(0, count)
    .map((band) => ({
      price: decimals(band.price),
      from: decimals(band.low),
      to: decimals(band.high),
      distance_pct: sig(((band.price - price) / price) * 100, 3),
      notional_usd: Math.round(band.notional),
      notional: usd(band.notional),
    }));
}

export async function liquidationLevelsView(symbol: string, windowKey: LiquidationWindow, levels: number, columns: number) {
  const native = binanceContract(symbol);
  const { bars, fetchedAt, expires } = await history(native, windowKey);
  if (bars.length < 3) throw new MarketError(`Binance returned too little history for ${native}.`);
  const range = liquidationPriceRange(bars);
  if (!range) throw new MarketError(`No usable price range for ${native}.`);
  const map = buildLiquidationMap(bars, range, BINS);
  const price = bars[bars.length - 1].close;
  const digits = Math.max(2, Math.min(10, 5 - Math.floor(Math.log10(price))));
  const p = (x: number) => (Number.isFinite(x) ? Number(x.toFixed(digits)) : null);
  const clusters = summarizeClusters(map, price);
  const win = LIQUIDATION_WINDOWS[windowKey];

  // A coarse price × time grid of the waiting notional (long + short), newest column last.
  const cols = Math.min(columns, map.times.length);
  const step = map.times.length / cols;
  const rows = 20;
  const grid: number[][] = [];
  const times: (string | null)[] = [];
  for (let c = 0; c < cols; c++) {
    const col = Math.min(map.times.length - 1, Math.round((c + 1) * step) - 1);
    times.push(iso(map.times[col]));
    const row: number[] = new Array(rows).fill(0);
    for (let b = 0; b < map.bins; b++) {
      const r = Math.min(rows - 1, Math.floor((b / map.bins) * rows));
      row[r] += map.long[col * map.bins + b] + map.short[col * map.bins + b];
    }
    grid.push(row.map((v) => Math.round(v)));
  }
  const rowPrices = Array.from({ length: rows }, (_, r) => p(range.min + ((r + 0.5) / rows) * (range.max - range.min)));

  return {
    symbol,
    source: `Binance USDⓈ-M ${native}: ${win.period} klines (taker buy volume) and open interest history`,
    window: windowKey,
    bar: win.period,
    bars: bars.length,
    as_of: iso(bars[bars.length - 1].time + win.periodMs),
    fetched_at: iso(fetchedAt),
    next_refresh: iso(expires),
    last: p(price),
    model: {
      leverage_tiers: LEVERAGE_TIERS.map((t) => ({ leverage: t.leverage, weight: t.weight })),
      maintenance_margin: MAINTENANCE_MARGIN,
      note: "An estimate, not exchange data: rising open interest adds positions at the bar's typical price, split long/short by taker buy share and spread over the leverage tiers; a level is cleared once price trades through it and shrinks when open interest falls.",
    },
    totals: {
      longs_at_risk_usd: Math.round(clusters.longTotal),
      longs_at_risk: usd(clusters.longTotal),
      shorts_at_risk_usd: Math.round(clusters.shortTotal),
      shorts_at_risk: usd(clusters.shortTotal),
    },
    magnet_above: clusters.above
      ? { price: p(clusters.above.price), distance_pct: sig(((clusters.above.price - price) / price) * 100, 3), notional: usd(clusters.above.notional), side: "short liquidations (forced buys)" }
      : null,
    magnet_below: clusters.below
      ? { price: p(clusters.below.price), distance_pct: sig(((clusters.below.price - price) / price) * 100, 3), notional: usd(clusters.below.notional), side: "long liquidations (forced sells)" }
      : null,
    short_levels_above: topBands(map, "short", price, levels, p),
    long_levels_below: topBands(map, "long", price, levels, p),
    heatmap: {
      note: "Estimated liquidation notional (USD, long + short) still waiting in each price row at each time; rows ascend in price.",
      row_prices: rowPrices,
      columns: times,
      values: grid,
    },
  };
}
