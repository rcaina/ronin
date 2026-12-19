import { type NextRequest, NextResponse } from "next/server";
import { withUser } from "@/lib/middleware/withUser";
import { withUserErrorHandling } from "@/lib/middleware/withUserErrorHandling";
import prisma from "@/lib/prisma";
import {
  getCardPaymentPair,
  updateCardPayment,
} from "@/lib/api-services/transactions";
import { updateCardPaymentSchema } from "@/lib/api-schemas/transactions";
import {
  BUDGET_LOCKED_REASON,
  isBudgetWriteLocked,
  paymentRequired,
} from "@/lib/api-services/entitlements";
import type { User } from "@prisma/client";

export const GET = withUser({
  GET: withUserErrorHandling(
    async (
      _req: NextRequest,
      context: { params: Promise<Record<string, string>> },
      user: User & { accountId: string },
    ) => {
      const { id = "" } = await context.params;
      const { from, to } = await getCardPaymentPair(prisma, user.accountId, id);

      return NextResponse.json({
        payment: {
          name: from.name,
          description: from.description,
          amount: from.amount,
          budgetId: from.budgetId,
          occurredAt: from.occurredAt,
          fromCardId: from.cardId,
          toCardId: to.cardId,
        },
      });
    },
  ),
});

export const PUT = withUser({
  PUT: withUserErrorHandling(
    async (
      req: NextRequest,
      context: { params: Promise<Record<string, string>> },
      user: User & { accountId: string },
    ) => {
      const { id = "" } = await context.params;
      const body = (await req.json()) as unknown;
      const validationResult = updateCardPaymentSchema.safeParse(body);

      if (!validationResult.success) {
        return NextResponse.json(
          {
            message: "Validation failed",
            errors: validationResult.error.errors,
          },
          { status: 400 },
        );
      }

      const existing = await prisma.transaction.findFirst({
        where: { id, accountId: user.accountId, deleted: null },
        select: { budgetId: true },
      });
      if (
        existing &&
        (await isBudgetWriteLocked(prisma, user.accountId, existing.budgetId))
      ) {
        return paymentRequired(BUDGET_LOCKED_REASON);
      }

      return await prisma.$transaction(async (tx) => {
        const result = await updateCardPayment(
          tx,
          id,
          validationResult.data,
          user,
        );

        return NextResponse.json(
          { message: "Card payment updated successfully", result },
          { status: 200 },
        );
      });
    },
  ),
});
