ALTER TABLE "locations" ADD COLUMN "audit_sales_paused" BOOLEAN NOT NULL DEFAULT false;
UPDATE "locations" SET "audit_sales_paused" = true WHERE "is_audit_locked";
ALTER TABLE "audit_sessions" ADD COLUMN "round_id" TEXT,
  ADD COLUMN "pause_sales" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "pause_movements" BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX "audit_sessions_round_id_idx" ON "audit_sessions"("round_id");
ALTER TABLE "audit_count_items" ADD COLUMN "carton_size" INTEGER,
  ADD COLUMN "unit_label" TEXT, ADD COLUMN "movement_count" INTEGER;
