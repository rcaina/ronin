import { TransactionType } from "@prisma/client";
import { describe, expect, it } from "vitest";
import type { TransactionWithRelations } from "@/lib/types/transaction";
import {
  ALL_TRANSACTION_TYPES,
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
