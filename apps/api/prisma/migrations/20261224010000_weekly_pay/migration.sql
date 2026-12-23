ALTER TABLE loans ADD COLUMN frequency TEXT NOT NULL DEFAULT 'MONTHLY', ADD COLUMN recovery_start DATE;
CREATE TABLE pay_setup(employee_id TEXT PRIMARY KEY REFERENCES employees(id),settings JSONB NOT NULL,draft JSONB);
CREATE TABLE staff_leave(id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), location_id TEXT NOT NULL REFERENCES locations(id),day DATE NOT NULL, reason TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'PENDING', reviewed_by TEXT REFERENCES users(id), reviewed_at TIMESTAMP(3));
CREATE UNIQUE INDEX leave_active_day ON staff_leave(employee_id,day) WHERE status <> 'REJECTED';
CREATE INDEX staff_leave_location_id_day_idx ON staff_leave(location_id,day);
