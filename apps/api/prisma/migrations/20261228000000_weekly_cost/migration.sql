ALTER TABLE "companies" ADD COLUMN "cost_start" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
ADD COLUMN "cost_week_day" INTEGER NOT NULL DEFAULT 1 CHECK ("cost_week_day" BETWEEN 1 AND 7);
ALTER TABLE "supplier_receipt_lines" ADD COLUMN "direct_cost" DECIMAL(12,2) CHECK ("direct_cost" >= 0);
CREATE TABLE "cost_revisions" (
  "id" SERIAL PRIMARY KEY,
  "company_id" TEXT NOT NULL REFERENCES "companies"("id"),
  "variant_id" TEXT REFERENCES "variants"("id"),
  "line_id" TEXT REFERENCES "supplier_receipt_lines"("id"),
  "amount" DECIMAL(16,6) NOT NULL CHECK ("amount" >= 0),
  "reason" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL REFERENCES "users"("id"),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
);
CREATE INDEX "cost_revisions_company_id_variant_id_idx" ON "cost_revisions" ("company_id","variant_id");
CREATE TRIGGER cost_history_immutable BEFORE UPDATE OR DELETE ON "cost_revisions"
FOR EACH ROW EXECUTE FUNCTION reject_stock_document_mutation();
