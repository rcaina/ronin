import type { User } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClientTx } from "../prisma";
import { createUserWithAccount } from "./auth";
import { createUser, updateUserProfile } from "./users";

// CI has no DATABASE_URL, and the real client throws on import without one.
vi.mock("../prisma", () => ({ default: {} }));
vi.mock("./budgets", () => ({
  ensureMainDebitCard: vi.fn(),
  newContinuousBudgetData: vi.fn(() => ({})),
}));

const row = {
  id: "user-1",
  name: "Test User",
  firstName: "Test",
  lastName: "User",
  email: "test@example.com",
  password: "stored-hash",
  phone: null,
  role: "ADMIN",
  theme: "system",
  notificationSettings: null,
};

type Args = {
  select?: Record<string, boolean>;
  omit?: Record<string, boolean>;
};

// Applies select and omit the way Prisma does, so a query without either returns the hash.
const project = async ({ select, omit }: Args) =>
  Object.fromEntries(
    Object.entries(row).filter(([key]) =>
      select ? select[key] : !omit?.[key],
    ),
  );

const tx = {
  user: {
    findUnique: vi.fn().mockResolvedValue(null),
    create: vi.fn(project),
    update: vi.fn(project),
  },
  account: { create: vi.fn().mockResolvedValue({ id: "acct" }) },
  accountUser: { create: vi.fn() },
  budget: { create: vi.fn().mockResolvedValue({ id: "budget-1" }) },
  category: { createMany: vi.fn() },
} as unknown as PrismaClientTx;

const admin = { ...row, accountId: "acct" } as unknown as User & {
  accountId: string;
};

const newUser = {
  firstName: "Test",
  lastName: "User",
  email: "test@example.com",
  password: "secret-password",
};

const memberFields = ["email", "firstName", "id", "lastName", "name", "role"];

describe("user responses", () => {
  it("returns only the profile fields after an update", async () => {
    const result = await updateUserProfile(tx, { theme: "dark" }, admin);

    expect(Object.keys(result).sort()).toEqual([
      "email",
      "id",
      "name",
      "phone",
      "role",
      "theme",
    ]);
  });

  it("returns only the member fields when an admin adds a user", async () => {
    const result = await createUser(tx, { ...newUser, role: "MEMBER" }, admin);

    expect(Object.keys(result).sort()).toEqual(memberFields);
  });

  it("returns only the member fields after sign-up", async () => {
    const result = await createUserWithAccount(tx, newUser);

    expect(Object.keys(result).sort()).toEqual(memberFields);
  });
});
