// Offline: feeds the liquidation-level model synthetic Binance klines and
// open interest history through a stubbed fetch.
import { afterEach, describe, expect, it, vi } from "vitest";
import { binanceContract, liquidationLevelsView } from "../src/liqlevels";

afterEach(() => vi.unstubAllGlobals());

const PERIOD = 5 * 60_000;
const START = Math.floor(Date.UTC(2026, 0, 1) / PERIOD) * PERIOD;

function stubBinance(seen: string[]) {
  const klines: unknown[][] = [];
  const oi: { timestamp: number; sumOpenInterest: string }[] = [];
  for (let i = 0; i < 289; i++) {
    const t = START + i * PERIOD;
    const close = 100 + Math.sin(i / 20);
    // Columns: openTime, open, high, low, close, volume, closeTime, quoteVolume, trades, takerBuyBase.
    klines.push([t, close, close + 0.2, close - 0.2, close, 1000, t + PERIOD - 1, 100_000, 10, 600]);
    oi.push({ timestamp: t + PERIOD, sumOpenInterest: String(50_000 + i * 100) });
  }
  vi.stubGlobal("fetch", async (url: string) => {
    seen.push(url);
    return new Response(JSON.stringify(url.includes("klines") ? klines : oi), { status: 200 });
  });
}

describe("get_liquidation_levels", () => {
  it("maps stocks to Binance's contract and rejects coins Binance does not list", () => {
    expect(binanceContract("TSLA.US")).toBe("TSLAUSDT");
    expect(binanceContract("BTCUSDT")).toBe("BTCUSDT");
    expect(() => binanceContract("HYPE.US")).toThrow(/Binance/);
  });

  it("finds short clusters above and long clusters below price", async () => {
    const seen: string[] = [];
    stubBinance(seen);
    const v = await liquidationLevelsView("SOLUSDT", "24h", 3, 6);
    expect(seen.some((u) => u.includes("symbol=SOLUSDT") && u.includes("interval=5m"))).toBe(true);
    expect(v.short_levels_above.length).toBeGreaterThan(0);
    expect(v.long_levels_below.length).toBeGreaterThan(0);
    for (const l of v.short_levels_above) expect(l.distance_pct!).toBeGreaterThan(0);
    for (const l of v.long_levels_below) expect(l.distance_pct!).toBeLessThan(0);
    expect(v.totals.longs_at_risk_usd).toBeGreaterThan(0);
    expect(v.heatmap.columns).toHaveLength(6);
    expect(v.heatmap.values[0]).toHaveLength(v.heatmap.row_prices.length);
  });
});
