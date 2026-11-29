// Offline: replays the exact payload shapes the venues put on the wire and
// checks that each adapter turns a forced close into a liquidation event.
//
// This exists because a liquidation is a rare event: two 12-15 min live
// captures on 2026-11-29 saw 26 and 3 BTC liquidations respectively, none of
// them on Kraken or Deribit. Waiting for one proves nothing, and the failure
// mode is silent — an equality test on the wrong literal never throws, it
// just never fires. A scan of 1200 PF_XBTUSD trades that day returned the
// types "fill" and "partial liquidation", never "liquidation".
import { describe, expect, it } from "vitest";
import { KrakenFuturesAdapter } from "../src/lib/adapters/kraken";
import type { NormalizedLiquidation } from "@/lib/types/market";

/** Drive handleMessage directly; it is protected, and no socket is involved. */
function replay(adapter: KrakenFuturesAdapter, messages: unknown[]): NormalizedLiquidation[] {
  const got: NormalizedLiquidation[] = [];
  adapter.on("liquidation", (l) => got.push(l as NormalizedLiquidation));
  const sink = adapter as unknown as { handleMessage(raw: unknown): void };
  for (const m of messages) sink.handleMessage(m);
  return got;
}

function krakenTrade(type: string, side: "buy" | "sell", qty: number, price: number) {
  return { feed: "trade", product_id: "PF_XBTUSD", uid: `${type}-${side}-${qty}`, side, type, time: Date.UTC(2026, 10, 29, 19, 20, 0), qty, price };
}

describe("kraken futures liquidation tag", () => {
  it("fires on the type actually emitted, not only the literal \"liquidation\"", () => {
    const a = new KrakenFuturesAdapter("BTC");
    const got = replay(a, [
      krakenTrade("fill", "buy", 0.5, 60_000),               // ordinary trade
      krakenTrade("partial liquidation", "sell", 0.023, 60_770), // the real tag
      krakenTrade("liquidation", "buy", 0.1, 60_800),         // documented tag
    ]);
    expect(got.map((l) => l.quantity)).toEqual([0.023, 0.1]);
    expect(got.every((l) => l.venue === "kraken-futures")).toBe(true);
  });

  it("reads the liquidated side from the taker side", () => {
    const a = new KrakenFuturesAdapter("BTC");
    const got = replay(a, [
      krakenTrade("partial liquidation", "sell", 0.02, 60_770), // forced sell = a long was closed
      krakenTrade("partial liquidation", "buy", 0.03, 60_900),  // forced buy = a short was closed
    ]);
    expect(got.map((l) => l.side)).toEqual(["long", "short"]);
  });

  it("ignores another contract on the same socket", () => {
    const a = new KrakenFuturesAdapter("BTC");
    const got = replay(a, [{ ...krakenTrade("partial liquidation", "sell", 1, 3_000), product_id: "PF_ETHUSD" }]);
    expect(got).toHaveLength(0);
  });
});
