import { describe, expect, it } from "vitest";
import { HyperliquidAdapter } from "../src/lib/adapters/hyperliquid";

// topics() and bookTopics() are protected, so read them through a narrow view of the adapter.
type Topics = { topics(): unknown[]; bookTopics(): unknown[] };

describe("HyperliquidAdapter subscriptions", () => {
  it("asks for the fast l2Book feed", () => {
    const a = new HyperliquidAdapter("BTCUSDT") as unknown as Topics;
    expect(a.topics()).toContainEqual({ type: "l2Book", coin: "BTC", fast: true });
    expect(a.bookTopics()).toEqual([{ type: "l2Book", coin: "BTC", fast: true }]);
  });

  it("keeps the builder dex prefix on HIP-3 markets", () => {
    const a = new HyperliquidAdapter("xyz:tsla") as unknown as Topics;
    expect(a.bookTopics()).toEqual([{ type: "l2Book", coin: "xyz:TSLA", fast: true }]);
  });
});
