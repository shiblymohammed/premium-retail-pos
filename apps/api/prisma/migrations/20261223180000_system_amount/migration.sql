ALTER TABLE "invoice_payments" ADD COLUMN "system_amount" DECIMAL(12,2) CHECK ("system_amount" >= 0);
ALTER TABLE "cash_drawer_sessions" ADD COLUMN "system_amount" DECIMAL(14,2) CHECK ("system_amount" >= 0);
