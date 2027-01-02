import { TransactionType } from "@prisma/client";
import type { PrismaClientTx } from "../prisma";
import { combineSplits } from "../utils/transactions";

const parentSelect = {
  id: true,
  transactionType: true,
  description: true,
  splits: { select: { categoryId: true, amount: true, note: true } },
} as const;

interface SplitParent {
  transactionType: TransactionType;
  description: string | null;
  splits: { categoryId: string; amount: number; note: string | null }[];
}

/** A purchase left with one category becomes a plain one, its note kept in the description. */
const combinedData = ({
  transactionType,
  description,
  splits,
}: SplitParent) => {
  const legs = combineSplits(splits);
  const [only] = legs;
  if (only && legs.length === 1 && transactionType !== TransactionType.INCOME) {
    return {
      categoryId: only.categoryId,
      description:
        [description, only.note].filter(Boolean).join("\n") || description,
      splits: { deleteMany: {} },
    };
  }
  return { splits: { deleteMany: {}, createMany: { data: legs } } };
};

/** Combines each transaction's legs that share a category. */
export async function combineTransactionSplits(
  tx: PrismaClientTx,
  ids: string[],
) {
  if (ids.length === 0) return;
  const transactions = await tx.transaction.findMany({
    where: { id: { in: ids } },
    select: parentSelect,
  });
  for (const { id, ...parent } of transactions) {
    await tx.transaction.update({ where: { id }, data: combinedData(parent) });
  }
}

/** Combines each recurring template's legs that share a category. */
export async function combineRecurringSplits(
  tx: PrismaClientTx,
  ids: string[],
) {
  if (ids.length === 0) return;
  const templates = await tx.recurringTransaction.findMany({
    where: { id: { in: ids } },
    select: parentSelect,
  });
  for (const { id, ...parent } of templates) {
    await tx.recurringTransaction.update({
      where: { id },
      data: combinedData(parent),
    });
  }
}

/**
 * Moves transaction and recurring split legs from the source categories to the
 * target, combining legs that end up sharing it. Returns how many transaction
 * legs moved.
 */
export async function repointSplits(
  tx: PrismaClientTx,
  sourceIds: string[],
  targetId: string,
): Promise<number> {
  const repoint = {
    where: { categoryId: { in: sourceIds } },
    data: { categoryId: targetId },
  };
  const { count } = await tx.transactionSplit.updateMany(repoint);
  await tx.recurringTransactionSplit.updateMany(repoint);

  const transactions = await tx.transactionSplit.groupBy({
    by: ["transactionId"],
    where: { categoryId: targetId },
    having: { transactionId: { _count: { gt: 1 } } },
  });
  await combineTransactionSplits(
    tx,
    transactions.map((row) => row.transactionId),
  );

  const templates = await tx.recurringTransactionSplit.groupBy({
    by: ["recurringTransactionId"],
    where: { categoryId: targetId },
    having: { recurringTransactionId: { _count: { gt: 1 } } },
  });
  await combineRecurringSplits(
    tx,
    templates.map((row) => row.recurringTransactionId),
  );
  return count;
}
