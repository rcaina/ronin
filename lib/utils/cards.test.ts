import { describe, expect, it } from "vitest";
import { isCardInUse } from "./cards";

describe("isCardInUse", () => {
  it("keeps a credit card that still owes a balance", () => {
    expect(isCardInUse({ type: "credit", balance: 42.1 })).toBe(true);
    expect(isCardInUse({ type: "business_credit", balance: 0.01 })).toBe(true);
  });

  it("drops a paid-off or overpaid credit card", () => {
    expect(isCardInUse({ type: "credit", balance: 0 })).toBe(false);
    expect(isCardInUse({ type: "credit", balance: 0.004 })).toBe(false);
    expect(isCardInUse({ type: "credit", balance: -15 })).toBe(false);
  });

  it("always keeps debit and cash cards", () => {
    expect(isCardInUse({ type: "debit", balance: 0 })).toBe(true);
    expect(isCardInUse({ type: "business_debit", balance: 0 })).toBe(true);
    expect(isCardInUse({ type: "cash", balance: 0 })).toBe(true);
  });
});
