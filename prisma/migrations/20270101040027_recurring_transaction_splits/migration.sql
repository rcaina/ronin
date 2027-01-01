-- AlterTable
ALTER TABLE "recurring_transactions" ADD COLUMN     "anchorDay" INTEGER;

-- CreateTable
CREATE TABLE "recurring_transaction_splits" (
    "id" TEXT NOT NULL,
    "recurringTransactionId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "note" TEXT,

    CONSTRAINT "recurring_transaction_splits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recurring_transaction_splits_recurringTransactionId_idx" ON "recurring_transaction_splits"("recurringTransactionId");

-- CreateIndex
CREATE INDEX "recurring_transaction_splits_categoryId_idx" ON "recurring_transaction_splits"("categoryId");

-- AddForeignKey
ALTER TABLE "recurring_transaction_splits" ADD CONSTRAINT "recurring_transaction_splits_recurringTransactionId_fkey" FOREIGN KEY ("recurringTransactionId") REFERENCES "recurring_transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_transaction_splits" ADD CONSTRAINT "recurring_transaction_splits_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
