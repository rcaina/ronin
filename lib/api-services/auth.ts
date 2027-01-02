import { Role } from "@prisma/client";
import type { PrismaClientTx } from "../prisma";
import bcrypt from "bcryptjs";
import { isEmailAllowed } from "../utils/auth";
import { ensureMainDebitCard, newContinuousBudgetData } from "./budgets";
import { MEMBER_SELECT } from "./users";
import { STARTER_CATEGORIES } from "../constants/categories";
import type { z } from "zod";
import type { signUpSchema } from "../api-schemas/auth";

export async function createUserWithAccount(
  tx: PrismaClientTx,
  data: z.infer<typeof signUpSchema>,
) {
  if (!isEmailAllowed(data.email)) {
    throw new Error("Email not allowed for sign up");
  }

  // Check if user already exists
  const existingUser = await findUserByEmail(tx, data.email);

  if (existingUser) {
    throw new Error("User with this email already exists");
  }

  // Hash password
  const hashedPassword = await bcrypt.hash(data.password, 12);

  // Create the user
  const user = await tx.user.create({
    data: {
      firstName: data.firstName,
      lastName: data.lastName,
      name: `${data.firstName} ${data.lastName}`,
      email: data.email,
      password: hashedPassword,
      role: Role.ADMIN, // Default role for new users
    },
    select: MEMBER_SELECT,
  });

  // Create a default account for the user
  const account = await tx.account.create({
    data: {
      name: `${data.firstName}'s Account`,
    },
  });

  // Link user to account
  await tx.accountUser.create({
    data: {
      userId: user.id,
      accountId: account.id,
    },
  });

  const budget = await tx.budget.create({
    data: newContinuousBudgetData(account.id),
  });
  await ensureMainDebitCard(tx, budget.id, user.id);
  await tx.category.createMany({
    data: STARTER_CATEGORIES.map((category) => ({
      ...category,
      accountId: account.id,
    })),
  });

  return user;
}

export async function findUserByEmail(tx: PrismaClientTx, email: string) {
  return await tx.user.findUnique({
    where: { email },
  });
}
