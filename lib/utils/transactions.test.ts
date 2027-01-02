import { CardPaymentLeg, CardType, TransactionType } from "@prisma/client";
import { describe, expect, it } from "vitest";
import type { TransactionWithRelations } from "@/lib/types/transaction";
import {
  ALL_TRANSACTION_TYPES,
  combineSplits,
  getCardTransactionDisplay,
  idsToDelete,
  isEveryTransactionType,
  matchesTransactionFilters,
  parseTransactionTypesParam,
  toggleTransactionType,
  type TransactionFilters,
} from "@/lib/utils/transactions";

const { REGULAR, RETURN, INCOME, CARD_PAYMENT } = TransactionType;

describe("parseTransactionTypesParam", () => {
  it("defaults to every type", () => {
    expect(parseTransactionTypesParam(null)).toEqual(ALL_TRANSACTION_TYPES);
    expect(parseTransactionTypesParam("")).toEqual(ALL_TRANSACTION_TYPES);
    expect(parseTransactionTypesParam("BOGUS")).toEqual(ALL_TRANSACTION_TYPES);
  });

  it("keeps known types in list order, once each", () => {
    expect(parseTransactionTypesParam("INCOME,REGULAR,INCOME,BOGUS")).toEqual([
      REGULAR,
      INCOME,
    ]);
  });
});

describe("toggleTransactionType", () => {
  it("removes a selected type", () => {
    expect(toggleTransactionType(ALL_TRANSACTION_TYPES, INCOME)).toEqual([
      REGULAR,
      RETURN,
      CARD_PAYMENT,
    ]);
  });

  it("adds an unselected type back in list order", () => {
    expect(toggleTransactionType([REGULAR, CARD_PAYMENT], INCOME)).toEqual([
      REGULAR,
      INCOME,
      CARD_PAYMENT,
    ]);
  });

  it("never leaves the selection empty", () => {
    expect(toggleTransactionType([INCOME], INCOME)).toEqual([INCOME]);
  });
});

describe("isEveryTransactionType", () => {
  it("is true only when all four types are selected", () => {
    expect(isEveryTransactionType(ALL_TRANSACTION_TYPES)).toBe(true);
    expect(isEveryTransactionType([REGULAR, RETURN, INCOME])).toBe(false);
  });
});

describe("matchesTransactionFilters by type", () => {
  const filters: TransactionFilters = {
    searchTerm: "",
    selectedCategory: "all",
    selectedBudget: "all",
    selectedCard: "all",
    startDate: "",
    endDate: "",
    transactionTypes: ALL_TRANSACTION_TYPES,
  };
  const transaction = (transactionType: TransactionType) =>
    ({
      transactionType,
      amount: 10,
      name: "Row",
      createdAt: "2026-12-01T00:00:00.000Z",
    }) as unknown as TransactionWithRelations;

  it("hides deselected types", () => {
    const withoutIncome = {
      ...filters,
      transactionTypes: [REGULAR, RETURN, CARD_PAYMENT],
    };
    expect(matchesTransactionFilters(transaction(INCOME), withoutIncome)).toBe(
      false,
    );
    expect(matchesTransactionFilters(transaction(REGULAR), withoutIncome)).toBe(
      true,
    );
  });

  it("shows only the selected types", () => {
    const onlyPayments = { ...filters, transactionTypes: [CARD_PAYMENT] };
    expect(
      matchesTransactionFilters(transaction(CARD_PAYMENT), onlyPayments),
    ).toBe(true);
    expect(matchesTransactionFilters(transaction(RETURN), onlyPayments)).toBe(
      false,
    );
  });
});

describe("getCardTransactionDisplay", () => {
  const green = { prefix: "+", colorClass: "text-green-600" };
  const red = { prefix: "-", colorClass: "text-red-600" };

  it.each([
    [REGULAR, CardType.CREDIT, red],
    [REGULAR, CardType.BUSINESS_CREDIT, red],
    [CARD_PAYMENT, CardType.CREDIT, green],
    [RETURN, CardType.CREDIT, green],
    [INCOME, CardType.CREDIT, green],
    [REGULAR, CardType.DEBIT, red],
    [REGULAR, CardType.CASH, red],
    [CARD_PAYMENT, CardType.DEBIT, red],
    [RETURN, CardType.DEBIT, green],
    [INCOME, CardType.BUSINESS_DEBIT, green],
    [REGULAR, null, red],
    [INCOME, undefined, green],
  ])("%s on %s", (type, cardType, expected) => {
    expect(getCardTransactionDisplay(type, cardType, 25)).toEqual(expected);
  });

  it("colors a transfer by its leg, whatever the card type", () => {
    expect(
      getCardTransactionDisplay(
        CARD_PAYMENT,
        CardType.DEBIT,
        25,
        CardPaymentLeg.TO,
      ),
    ).toEqual(green);
    expect(
      getCardTransactionDisplay(
        CARD_PAYMENT,
        CardType.DEBIT,
        25,
        CardPaymentLeg.FROM,
      ),
    ).toEqual(red);
  });

  it("flips direction for a negative stored amount", () => {
    expect(getCardTransactionDisplay(REGULAR, CardType.CREDIT, -25)).toEqual(
      green,
    );
    expect(getCardTransactionDisplay(RETURN, CardType.CREDIT, -25)).toEqual(
      red,
    );
  });
});

describe("idsToDelete", () => {
  const rows = [
    { id: "a", transactionType: CARD_PAYMENT, linkedTransactionId: "b" },
    { id: "b", transactionType: CARD_PAYMENT, linkedTransactionId: "a" },
    { id: "c", transactionType: REGULAR, linkedTransactionId: null },
  ];

  it("sends one id per card payment when both halves are selected", () => {
    expect(idsToDelete(["b", "a", "c"], rows)).toEqual(["a", "c"]);
  });

  it("keeps a lone half", () => {
    expect(idsToDelete(["b", "c"], rows)).toEqual(["b", "c"]);
  });

  it("pairs halves when only one side carries the link", () => {
    const oneWay = [
      { id: "a", transactionType: CARD_PAYMENT, linkedTransactionId: "b" },
      { id: "b", transactionType: CARD_PAYMENT, linkedTransactionId: null },
    ];
    expect(idsToDelete(["b", "a"], oneWay)).toEqual(["a"]);
    const reversed = [
      { id: "a", transactionType: CARD_PAYMENT, linkedTransactionId: null },
      { id: "b", transactionType: CARD_PAYMENT, linkedTransactionId: "a" },
    ];
    expect(idsToDelete(["b", "a"], reversed)).toEqual(["a"]);
  });

  it("sends both ids when a linked half is no longer a card payment", () => {
    const retyped = [
      { id: "a", transactionType: CARD_PAYMENT, linkedTransactionId: "b" },
      { id: "b", transactionType: REGULAR, linkedTransactionId: "a" },
    ];
    expect(idsToDelete(["b", "a"], retyped)).toEqual(["b", "a"]);
  });
});

describe("combineSplits", () => {
  it("adds up fractional cents without rounding them", () => {
    const legs = Array.from({ length: 4 }, () => ({
      categoryId: "a",
      amount: 0.006,
    }));

    const combined = combineSplits([
      ...legs,
      { categoryId: "b", amount: 0.976 },
    ]);

    expect(combined).toHaveLength(2);
    expect(combined[0]!.amount).toBeCloseTo(0.024, 10);
  });
});
