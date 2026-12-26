ALTER TABLE staff_leave ADD COLUMN duration TEXT NOT NULL DEFAULT 'FULL',
  ADD COLUMN minutes INTEGER,
  ADD CONSTRAINT valid_leave_duration CHECK (
    (duration IN ('FULL','HALF') AND minutes IS NULL) OR
    (duration='HOURS' AND minutes IS NOT NULL AND minutes BETWEEN 1 AND 1440)
  );
