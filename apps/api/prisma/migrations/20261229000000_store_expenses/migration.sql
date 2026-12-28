ALTER TABLE cash_drawer_sessions ADD COLUMN expense_total DECIMAL(14,2) NOT NULL DEFAULT 0 CHECK (expense_total >= 0);
CREATE TABLE store_expenses (
  id TEXT PRIMARY KEY,
  drawer_id TEXT NOT NULL REFERENCES cash_drawer_sessions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  category TEXT NOT NULL, description TEXT NOT NULL, receipt TEXT,
  amount DECIMAL(12,2) NOT NULL CHECK(amount > 0),
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  voided_at TIMESTAMP(3), void_reason TEXT,
  voided_by TEXT REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK (num_nonnulls(voided_at, void_reason, voided_by) IN (0,3))
);
CREATE INDEX store_expenses_drawer_id_created_at_idx ON store_expenses(drawer_id,created_at);
