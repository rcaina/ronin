import {
  CardPaymentLeg,
  CardType,
  TransactionType,
  type User,
} from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClientTx } from "../prisma";
import {
  deleteTransaction,
  getCardPaymentPair,
  updateCardPayment,
} from "./transactions";

const leg = (
  id: string,
  linkedTransactionId: string,
  cardType: CardType,
  paymentLeg: CardPaymentLeg | null = null,
) => ({
  id,
  linkedTransactionId,
  budgetId: "budget-1",
  cardId: `card-${id}`,
  card: { cardType },
  paymentLeg,
});

const fakeTx = (first: unknown, second: unknown) =>
  ({
    transaction: {
      findFirst: vi
        .fn()
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(second),
    },
  }) as unknown as PrismaClientTx;

describe("getCardPaymentPair", () => {
  it("puts the credit card leg on `to` whichever leg is opened", async () => {
    const debit = leg("a", "b", CardType.DEBIT);
    const credit = leg("b", "a", CardType.CREDIT);

    await expect(
      getCardPaymentPair(fakeTx(debit, credit), "acct", "a"),
    ).resolves.toEqual({ from: debit, to: credit });
    await expect(
      getCardPaymentPair(fakeTx(credit, debit), "acct", "b"),
    ).resolves.toEqual({ from: debit, to: credit });
  });

  it("pairs a transfer between debit cards by its stored legs", async () => {
    const sender = leg("a", "b", CardType.DEBIT, CardPaymentLeg.FROM);
    const receiver = leg("b", "a", CardType.CASH, CardPaymentLeg.TO);

    await expect(
      getCardPaymentPair(fakeTx(receiver, sender), "acct", "b"),
    ).resolves.toEqual({ from: sender, to: receiver });
  });

  it("404s for a missing payment and 409s for a broken pair", async () => {
    await expect(
      getCardPaymentPair(fakeTx(null, null), "acct", "a"),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      getCardPaymentPair(
        fakeTx(leg("a", "b", CardType.DEBIT), null),
        "acct",
        "a",
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
    await expect(
      getCardPaymentPair(
        fakeTx(leg("a", "b", CardType.DEBIT), leg("b", "a", CardType.CASH)),
        "acct",
        "a",
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe("updateCardPayment", () => {
  it("stores both legs, so a legacy payment can be edited into a transfer", async () => {
    const update = vi.fn().mockResolvedValue({});
    const cardTypes: Record<string, CardType> = {
      "card-a": CardType.DEBIT,
      "card-c": CardType.DEBIT,
    };
    const tx = {
      $queryRaw: vi.fn(),
      budget: { findFirst: vi.fn().mockResolvedValue({ status: "ACTIVE" }) },
      card: {
        findFirst: vi.fn(({ where }: { where: { id: string } }) => ({
          id: where.id,
          cardType: cardTypes[where.id],
        })),
      },
      transaction: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(leg("a", "b", CardType.DEBIT))
          .mockResolvedValueOnce(leg("b", "a", CardType.CREDIT)),
        update,
      },
    } as unknown as PrismaClientTx;

    await updateCardPayment(
      tx,
      "a",
      { amount: 50, fromCardId: "card-a", toCardId: "card-c" },
      { id: "user-1", accountId: "acct" } as User & { accountId: string },
    );

    const written = (
      update.mock.calls as [
        {
          where: { id: string };
          data: { cardId: string; paymentLeg: CardPaymentLeg };
        },
      ][]
    ).map(([{ where, data }]) => [where.id, data.cardId, data.paymentLeg]);
    expect(written).toEqual([
      ["a", "card-a", CardPaymentLeg.FROM],
      ["b", "card-c", CardPaymentLeg.TO],
    ]);
  });
});

describe("deleteTransaction", () => {
  const user = { id: "u", accountId: "acct" } as User & { accountId: string };
  const fakeDeleteTx = (transactionType: TransactionType) => {
    const updateMany = vi.fn();
    const tx = {
      transaction: {
        update: vi.fn().mockResolvedValue({
          id: "a",
          transactionType,
          linkedTransactionId: "b",
        }),
        updateMany,
      },
    } as unknown as PrismaClientTx;
    return { tx, updateMany };
  };

  it("also deletes the other half of a card payment", async () => {
    const { tx, updateMany } = fakeDeleteTx(TransactionType.CARD_PAYMENT);
    await deleteTransaction(tx, "a", user);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          accountId: "acct",
          deleted: null,
          id: { not: "a" },
          OR: [{ id: "b" }, { linkedTransactionId: "a" }],
        }) as unknown,
      }),
    );
  });

  it("leaves other transaction types alone", async () => {
    const { tx, updateMany } = fakeDeleteTx(TransactionType.REGULAR);
    await deleteTransaction(tx, "a", user);
    expect(updateMany).not.toHaveBeenCalled();
  });
});
