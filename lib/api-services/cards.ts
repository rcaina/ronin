import {
  type User,
  type Card,
  type CardType,
  Prisma,
  TransactionType,
} from "@prisma/client";
import type { PrismaClientTx } from "../prisma";
import type {
  createCardSchema,
  updateCardSchema,
  mergeCardsSchema,
} from "../api-schemas/cards";
import type { z } from "zod";
import { HttpError } from "../errors";
import {
  calculateCardFinancials,
  calculateGeneralCardFinancials,
  withoutCardPayments,
} from "./card-financials";
import { assertOwnedBudget, splitsInclude } from "./transactions";
import {
  cardTransactionsInWindow,
  resolveMonthWindow,
} from "../utils/budget-month";
import { isWithinWindow } from "../utils/spending";
import { notScheduledWhere, parseScheduledBefore } from "../utils/scheduled";

export async function getCards(
  tx: PrismaClientTx,
  params: URLSearchParams,
  user: User & { accountId: string },
) {
  const excludeCardPayments = params.get("excludeCardPayments") === "true";
  const budgetId = params.get("budgetId");
  const general = params.get("general") === "true";
  const scheduledBefore = parseScheduledBefore(params.get("scheduledBefore"));

  // Get all users in the same account
  const accountUsers = await tx.accountUser.findMany({
    where: {
      accountId: user.accountId,
    },
    select: {
      userId: true,
    },
  });

  const userIds = accountUsers.map((au) => au.userId);

  const transactionsFilter = {
    where: {
      deleted: null,
      ...notScheduledWhere(scheduledBefore),
    },
    select: {
      amount: true,
      transactionType: true,
      paymentLeg: true,
    },
  };

  if (general) {
    // General (template) cards have no budgetId of their own — their
    // amountSpent is rolled up from every budget card linked to them.
    const generalCards = await tx.card.findMany({
      where: {
        userId: {
          in: userIds,
        },
        deleted: null,
        budgetId: null,
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            firstName: true,
            lastName: true,
          },
        },
        transactions: transactionsFilter,
        budgetCards: {
          where: { deleted: null },
          include: {
            transactions: transactionsFilter,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    return generalCards.map((card) =>
      calculateGeneralCardFinancials(card, excludeCardPayments),
    );
  }

  const cards = await tx.card.findMany({
    where: {
      userId: {
        in: userIds,
      },
      deleted: null,
      // Never mix general (template) cards into budget-card lists — callers
      // attach transactions/payments to these, which templates can't take.
      budgetId: budgetId ?? { not: null },
    },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          firstName: true,
          lastName: true,
        },
      },
      transactions: transactionsFilter,
    },
    orderBy: { createdAt: "desc" },
  });

  // Calculate amountSpent for each card by summing related transactions
  return cards.map((card) =>
    calculateCardFinancials(
      card,
      excludeCardPayments
        ? withoutCardPayments(card.transactions)
        : card.transactions,
    ),
  );
}

export async function getCardById(
  tx: PrismaClientTx,
  id: string,
  accountId: string,
  excludeCardPayments = false,
  month?: string | null,
  scheduledBefore: Date | null = null,
) {
  const transactionsFilter = {
    where: {
      deleted: null,
      ...notScheduledWhere(scheduledBefore),
    },
    select: {
      amount: true,
      transactionType: true,
      paymentLeg: true,
      occurredAt: true,
      createdAt: true,
    },
  };

  const card = await tx.card.findFirst({
    where: {
      id,
      deleted: null,
      user: {
        accountUsers: {
          some: {
            accountId: accountId,
          },
        },
        deleted: null,
      },
    },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          firstName: true,
          lastName: true,
        },
      },
      transactions: transactionsFilter,
      budgetCards: {
        where: { deleted: null },
        include: {
          transactions: transactionsFilter,
        },
      },
      budget: { select: { kind: true } },
    },
  });

  if (!card) {
    throw new HttpError("Card not found", 404);
  }

  // A general (template) card's financials roll up its linked budget cards;
  // a budget card's come from its own transactions.
  if (card.budget === null) {
    return calculateGeneralCardFinancials(card, excludeCardPayments);
  }
  const monthWindow = resolveMonthWindow(card.budget.kind, month);
  return calculateCardFinancials(
    card,
    cardTransactionsInWindow(
      excludeCardPayments
        ? withoutCardPayments(card.transactions)
        : card.transactions,
      monthWindow,
    ),
  );
}

// Find the user's general (template) card matching the given identity —
// preferring the last-four-digits match when available, otherwise a
// case-insensitive trimmed name match, always scoped to the same cardType so
// debit and credit cards never share a template — lazily creating one if
// none exists. Mirrors the default-category resolution in createBudgetCategory.
export async function resolveDefaultCard(
  tx: PrismaClientTx,
  params: {
    name: string;
    lastFourDigits?: string | null;
    cardType: CardType;
    spendingLimit?: number | null;
    userId: string;
  },
): Promise<Card> {
  const trimmedName = params.name.trim();
  const lastFourDigits = params.lastFourDigits?.length
    ? params.lastFourDigits
    : null;

  let generalCard = lastFourDigits
    ? await tx.card.findFirst({
        where: {
          budgetId: null,
          userId: params.userId,
          lastFourDigits,
          cardType: params.cardType,
          deleted: null,
        },
      })
    : await tx.card.findFirst({
        where: {
          budgetId: null,
          userId: params.userId,
          name: { equals: trimmedName, mode: "insensitive" },
          cardType: params.cardType,
          deleted: null,
        },
      });

  // No matching general card yet — create one so future budget cards with
  // this identity can link back to it too
  generalCard ??= await tx.card.create({
    data: {
      name: trimmedName,
      lastFourDigits,
      cardType: params.cardType,
      spendingLimit: params.spendingLimit,
      userId: params.userId,
    },
  });

  return generalCard;
}

/** Takes the account row lock that card merges and recurring posting both take before any card lock, so the two can't deadlock on card lock order. */
export const lockAccountCards = (tx: PrismaClientTx, accountId: string) =>
  tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId} FOR NO KEY UPDATE`;

/** The card to use on `budgetId` for `cardId`: itself, the budget's copy of its general card, a new copy, or null when it (on this budget) or its general card was deleted. Callers must hold lockAccountCards. */
export async function resolveBudgetCard(
  tx: PrismaClientTx,
  cardId: string,
  budgetId: string,
): Promise<{
  cardId: string | null;
  cardType: CardType | null;
  created: boolean;
}> {
  const card = await tx.card.findUniqueOrThrow({ where: { id: cardId } });
  if (card.budgetId === budgetId)
    return card.deleted
      ? { cardId: null, cardType: null, created: false }
      : { cardId, cardType: card.cardType, created: false };

  const general =
    card.budgetId === null
      ? card
      : card.defaultCardId
        ? await tx.card.findUniqueOrThrow({ where: { id: card.defaultCardId } })
        : await resolveDefaultCard(tx, card);
  // Never revive a card the user deleted or merged away, and copy the identity as of the lock. The share lock holds off a concurrent edit, delete or merge until the copy is made.
  const [locked] = await tx.$queryRaw<
    Pick<
      Card,
      | "deleted"
      | "name"
      | "lastFourDigits"
      | "cardType"
      | "spendingLimit"
      | "userId"
    >[]
  >`
    SELECT deleted, name, "lastFourDigits", "cardType", "spendingLimit", "userId"
    FROM card WHERE id = ${general.id} FOR SHARE`;
  if (!locked || locked.deleted)
    return { cardId: null, cardType: null, created: false };

  // Serializes concurrent posts so they can't each create a copy for this budget.
  await tx.$queryRaw`SELECT id FROM budgets WHERE id = ${budgetId} FOR NO KEY UPDATE`;
  const copy = await tx.card.findFirst({
    where: { budgetId, defaultCardId: general.id, deleted: null },
    orderBy: { createdAt: "asc" },
    select: { id: true, cardType: true },
  });
  if (copy) return { cardId: copy.id, cardType: copy.cardType, created: false };

  const { id } = await tx.card.create({
    data: {
      budgetId,
      defaultCardId: general.id,
      name: locked.name,
      lastFourDigits: locked.lastFourDigits,
      cardType: locked.cardType,
      spendingLimit: locked.spendingLimit,
      userId: locked.userId,
      amountSpent: 0,
    },
    select: { id: true },
  });
  return { cardId: id, cardType: locked.cardType, created: true };
}

export async function createCard(
  tx: PrismaClientTx,
  data: z.infer<typeof createCardSchema>,
  user: User & { accountId: string },
) {
  // Verify that the requested userId belongs to the same account
  const accountUser = await tx.accountUser.findFirst({
    where: {
      accountId: user.accountId,
      userId: data.userId,
    },
  });

  if (!accountUser) {
    throw new HttpError("User not found in account", 400);
  }

  const lastFourDigits = data.lastFourDigits?.length
    ? data.lastFourDigits
    : null;

  if (!data.budgetId) {
    // Creating a general (template) card directly — guard against creating a
    // duplicate of one that already exists for this user with the same cardType.
    const trimmedName = data.name.trim();

    const existingGeneralCard = await tx.card.findFirst({
      where: {
        budgetId: null,
        userId: data.userId,
        cardType: data.cardType,
        deleted: null,
        OR: [
          { name: { equals: trimmedName, mode: "insensitive" } },
          ...(lastFourDigits ? [{ lastFourDigits }] : []),
        ],
      },
    });

    if (existingGeneralCard) {
      throw new HttpError("A card with this name already exists", 409);
    }

    return await tx.card.create({
      data: {
        name: trimmedName,
        lastFourDigits,
        cardType: data.cardType,
        spendingLimit: data.spendingLimit,
        userId: data.userId,
      },
    });
  }

  await assertOwnedBudget(tx, user.accountId, data.budgetId);

  // Creating a budget card — link it to (and lazily create) its general card
  const defaultCard = await resolveDefaultCard(tx, {
    name: data.name,
    lastFourDigits,
    cardType: data.cardType,
    spendingLimit: data.spendingLimit,
    userId: data.userId,
  });

  return await tx.card.create({
    data: {
      name: defaultCard.name,
      lastFourDigits,
      cardType: data.cardType,
      spendingLimit: data.spendingLimit,
      userId: data.userId,
      budgetId: data.budgetId,
      defaultCardId: defaultCard.id,
    },
  });
}

export async function updateCard(
  tx: PrismaClientTx,
  id: string,
  data: z.infer<typeof updateCardSchema>,
  user: User & { accountId: string },
) {
  // If we're changing the userId, verify the new user belongs to the same account
  if (data.userId) {
    const accountUser = await tx.accountUser.findFirst({
      where: {
        accountId: user.accountId,
        userId: data.userId,
      },
    });
    if (!accountUser) {
      throw new HttpError("User not found in account", 400);
    }
  }

  if (data.budgetId) {
    await assertOwnedBudget(tx, user.accountId, data.budgetId);
  }

  // Find the card first to get its current userId/budgetId for the where clause
  const existingCard = await tx.card.findFirst({
    where: {
      id,
      deleted: null,
      user: {
        accountUsers: { some: { accountId: user.accountId } },
        deleted: null,
      },
    },
    select: {
      userId: true,
      budgetId: true,
      name: true,
      lastFourDigits: true,
      cardType: true,
      spendingLimit: true,
    },
  });

  if (!existingCard) {
    throw new HttpError("Card not found", 404);
  }

  const lastFourDigits = data.lastFourDigits?.length
    ? data.lastFourDigits
    : null;

  // A budget card whose identity is changing needs to be relinked to the
  // general card matching its new identity, not the one matching its old one.
  const isBudgetCard = existingCard.budgetId !== null;
  const isChangingIdentity =
    Boolean(data.name) ||
    data.lastFourDigits !== undefined ||
    Boolean(data.cardType);
  const relinkedDefaultCard =
    isBudgetCard && isChangingIdentity
      ? await resolveDefaultCard(tx, {
          name: data.name ?? existingCard.name,
          lastFourDigits:
            data.lastFourDigits !== undefined
              ? lastFourDigits
              : existingCard.lastFourDigits,
          cardType: data.cardType ?? existingCard.cardType,
          spendingLimit: data.spendingLimit ?? existingCard.spendingLimit,
          userId: data.userId ?? existingCard.userId,
        })
      : null;

  const updatedCard = await tx.card.update({
    where: {
      id,
      userId: existingCard.userId, // Use the existing userId to find the card
      deleted: null,
    },
    data: {
      ...(data.name && { name: data.name }),
      ...(data.lastFourDigits !== undefined && { lastFourDigits }),
      ...(data.cardType && { cardType: data.cardType }),
      ...(data.spendingLimit !== undefined && {
        spendingLimit: data.spendingLimit,
      }),
      ...(data.budgetId && { budgetId: data.budgetId }),
      ...(data.userId && { userId: data.userId }),
      ...(relinkedDefaultCard && { defaultCardId: relinkedDefaultCard.id }),
    },
  });

  // General (template) cards propagate name/last-four-digits changes to
  // every budget card linked to them so both stay in sync.
  const isGeneralCard = existingCard.budgetId === null;
  const isChangingNameOrLastFourDigits =
    Boolean(data.name) || data.lastFourDigits !== undefined;
  if (isGeneralCard && isChangingNameOrLastFourDigits) {
    await tx.card.updateMany({
      where: {
        defaultCardId: id,
        deleted: null,
      },
      data: {
        ...(data.name && { name: data.name }),
        ...(data.lastFourDigits !== undefined && { lastFourDigits }),
      },
    });
  }

  return updatedCard;
}

/**
 * Folds every budget's extra live copies of each general card into its oldest
 * copy (the one resolveBudgetCard picks), moving their transactions and
 * recurring templates over. Returns how many copies were folded away.
 */
export async function collapseBudgetCopies(
  tx: PrismaClientTx,
  generalIds: string[],
): Promise<number> {
  const copies = await tx.card.findMany({
    where: {
      defaultCardId: { in: generalIds },
      budgetId: { not: null },
      deleted: null,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, budgetId: true, defaultCardId: true },
  });

  const groups = new Map<string, string[]>();
  for (const copy of copies) {
    const key = `${copy.budgetId}|${copy.defaultCardId}`;
    groups.set(key, [...(groups.get(key) ?? []), copy.id]);
  }

  let folded = 0;
  for (const [keepId, ...extraIds] of groups.values()) {
    if (extraIds.length === 0) continue;
    const fromExtras = { cardId: { in: extraIds } };
    await tx.transaction.updateMany({
      where: fromExtras,
      data: { cardId: keepId },
    });
    await tx.recurringTransaction.updateMany({
      where: fromExtras,
      data: { cardId: keepId },
    });
    await tx.card.updateMany({
      where: { id: { in: extraIds } },
      data: { deleted: new Date() },
    });
    folded += extraIds.length;
  }
  return folded;
}

/** Each card payment or transfer, as its two leg ids, that merging `mergeIds` would put on one card. */
async function findCollapsedCardPayments(
  tx: PrismaClientTx,
  accountId: string,
  mergeIds: string[],
): Promise<[string, string][]> {
  const legs = await tx.transaction.findMany({
    where: {
      accountId,
      deleted: null,
      transactionType: TransactionType.CARD_PAYMENT,
      card: {
        OR: [
          { id: { in: mergeIds } },
          { defaultCardId: { in: mergeIds }, deleted: null },
        ],
      },
    },
    select: {
      id: true,
      linkedTransactionId: true,
      card: { select: { budgetId: true } },
    },
  });

  // After the merge the general cards are one card, and each budget's copies fold into one.
  const cardAfterMerge = new Map(
    legs.map((leg) => [leg.id, leg.card?.budgetId ?? "general"]),
  );
  // Keyed by the sorted pair, since both legs usually link to each other.
  const collapsed = new Map<string, [string, string]>();
  for (const leg of legs) {
    const partnerId = leg.linkedTransactionId;
    if (
      partnerId &&
      cardAfterMerge.get(partnerId) === cardAfterMerge.get(leg.id)
    ) {
      const pair = [leg.id, partnerId].sort() as [string, string];
      collapsed.set(pair.join("|"), pair);
    }
  }
  return [...collapsed.values()];
}

// Merge two or more of the requesting user's own general (template) cards
// into one they explicitly choose as the survivor. Any budget cards or
// transactions linked to the sources are repointed at the survivor (mirroring
// the identity-sync that updateCard already does when a general card is
// renamed), then the sources are soft-deleted.
export async function mergeCards(
  tx: PrismaClientTx,
  {
    sourceIds,
    targetId,
    deleteCollapsedTransfers,
  }: z.infer<typeof mergeCardsSchema>,
  user: User & { accountId: string },
): Promise<Card> {
  await lockAccountCards(tx, user.accountId);
  // Locked before the reads below so resolveBudgetCard can't copy a source mid-merge.
  await tx.$queryRaw`SELECT id FROM card WHERE id IN (${Prisma.join([...sourceIds, targetId])})
    ORDER BY id FOR NO KEY UPDATE`;
  const candidates = await tx.card.findMany({
    where: { id: { in: [...sourceIds, targetId] } },
  });

  // Every card in the merge must exist, be a general (template) card, not
  // already deleted, and be owned by the requesting user — never let a user
  // merge cards they don't own, or budget cards that aren't merge candidates.
  const requireOwnedGeneralCard = (id: string): Card => {
    const card = candidates.find((c) => c.id === id);
    if (!card || card.deleted !== null || card.budgetId !== null) {
      throw new HttpError("Card not found", 404);
    }
    if (card.userId !== user.id) {
      throw new HttpError("You can only merge cards you own", 403);
    }
    return card;
  };

  const target = requireOwnedGeneralCard(targetId);
  for (const sourceId of sourceIds) {
    requireOwnedGeneralCard(sourceId);
  }

  // A card payment needs two cards, so one whose legs would land on the same card is deleted or the merge refused.
  const collapsedPairs = await findCollapsedCardPayments(tx, user.accountId, [
    ...sourceIds,
    targetId,
  ]);
  if (collapsedPairs.length > 0) {
    if (!deleteCollapsedTransfers) {
      const collapsedTransfers = collapsedPairs.length;
      throw new HttpError(
        `Merging would put both sides of ${collapsedTransfers} card payment${collapsedTransfers === 1 ? "" : "s"} or transfer${collapsedTransfers === 1 ? "" : "s"} on one card`,
        409,
        { collapsedTransfers },
      );
    }
    await tx.transaction.updateMany({
      where: {
        id: { in: collapsedPairs.flat() },
        accountId: user.accountId,
        deleted: null,
        transactionType: TransactionType.CARD_PAYMENT,
      },
      data: { deleted: new Date() },
    });
  }

  // Repoint budget cards linked to the merged-away cards, syncing their
  // identity to the survivor's (mirrors updateCard's rename propagation).
  await tx.card.updateMany({
    where: {
      defaultCardId: { in: sourceIds },
      deleted: null,
    },
    data: {
      defaultCardId: targetId,
      name: target.name,
      lastFourDigits: target.lastFourDigits,
    },
  });

  // Repoint transactions and recurring templates attached directly to the source general cards.
  await tx.transaction.updateMany({
    where: { cardId: { in: sourceIds } },
    data: { cardId: targetId },
  });
  await tx.recurringTransaction.updateMany({
    where: { cardId: { in: sourceIds } },
    data: { cardId: targetId },
  });

  // Soft-delete the merged-away cards.
  await tx.card.updateMany({
    where: { id: { in: sourceIds } },
    data: { deleted: new Date() },
  });

  await collapseBudgetCopies(tx, [targetId]);

  // Return the survivor in the same shape as the other card endpoints — the
  // client-side Card type includes the owning user.
  return await tx.card.findUniqueOrThrow({
    where: { id: targetId },
    include: {
      user: {
        select: { id: true, name: true, firstName: true, lastName: true },
      },
    },
  });
}

export async function deleteCard(
  tx: PrismaClientTx,
  id: string,
  userId: string,
) {
  return await tx.card.update({
    where: {
      id,
      userId,
      deleted: null,
    },
    data: {
      deleted: new Date(),
    },
  });
}

//transactions region

export const getCardTransactions = async (
  tx: PrismaClientTx,
  cardId: string,
  month?: string | null,
) => {
  const card = await tx.card.findUniqueOrThrow({
    where: { id: cardId },
    select: { budget: { select: { kind: true } } },
  });
  const monthWindow = card.budget
    ? resolveMonthWindow(card.budget.kind, month)
    : null;
  const transactions = await tx.transaction.findMany({
    where: {
      deleted: null,
      // A general (template) card's transactions are the union of the
      // transactions on every budget card linked to it.
      card: {
        OR: [{ id: cardId }, { defaultCardId: cardId }],
      },
    },
    include: {
      category: true,
      Budget: true,
      card: {
        select: {
          id: true,
          name: true,
          cardType: true,
        },
      },
      linkedTransaction: { select: { card: { select: { cardType: true } } } },
      user: {
        select: {
          id: true,
          name: true,
          firstName: true,
          lastName: true,
        },
      },
      // So split transactions render a "Split · N categories" badge instead
      // of silently losing their category breakdown on the card page.
      ...splitsInclude,
    },
    orderBy: [
      { occurredAt: { sort: "desc" as const, nulls: "last" as const } },
      { createdAt: "desc" as const },
    ],
  });
  return transactions.filter((transaction) =>
    isWithinWindow(transaction, monthWindow),
  );
};
