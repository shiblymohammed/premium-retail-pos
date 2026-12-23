ALTER TABLE "locations"
  ADD COLUMN "drawer_denominations" INTEGER[] NOT NULL DEFAULT ARRAY[100,200,500,1000,2000,5000,10000,20000,50000],
  ADD COLUMN "notify_drawer_manager" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "cash_drawer_sessions"
  ADD COLUMN "cash_breakdown" JSONB,
  ADD COLUMN "opening_cash_placed" BOOLEAN;
CREATE TABLE "duty_days" (
  "employee_id" TEXT NOT NULL REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "location_id" TEXT NOT NULL REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "work_date" DATE NOT NULL,
  "assigned_by_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("employee_id","work_date")
);
CREATE INDEX "duty_days_location_id_work_date_idx" ON "duty_days" ("location_id","work_date");
ALTER TABLE "duty_days" ENABLE ROW LEVEL SECURITY;
