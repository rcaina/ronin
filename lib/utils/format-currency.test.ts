import { describe, expect, it } from "vitest";
import { formatMetricCurrency } from "@/lib/utils";

describe("formatMetricCurrency", () => {
  it("keeps amounts in full while the whole strip is under $10k", () => {
    expect(formatMetricCurrency(12.34)).toBe("$12.34");
    expect(formatMetricCurrency(9999.99, [9999.99, 120])).toBe("$9,999.99");
  });

  it("compacts amounts from $10k", () => {
    expect(formatMetricCurrency(12_000)).toBe("$12k");
    expect(formatMetricCurrency(12_345.67)).toBe("$12.3k");
    expect(formatMetricCurrency(1_250_000)).toBe("$1.3M");
    expect(formatMetricCurrency(-12_345)).toBe("-$12.3k");
  });

  it("compacts every figure in a strip once one reaches $10k", () => {
    const strip = [12_345.67, 8_456.78, 456.78];
    expect(strip.map((amount) => formatMetricCurrency(amount, strip))).toEqual([
      "$12.3k",
      "$8.5k",
      "$457",
    ]);
  });
});
