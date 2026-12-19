-- CreateEnum
CREATE TYPE "CardPaymentLeg" AS ENUM ('FROM', 'TO');

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "paymentLeg" "CardPaymentLeg";
