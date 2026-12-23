-- NULL retains a percentage cap. Zero is equivalent in either unit.
ALTER TABLE users ADD COLUMN discount_limit_amount DECIMAL(12,2);
UPDATE users SET discount_limit_amount = 0 WHERE discount_limit_percent = 0;
ALTER TABLE users ADD CONSTRAINT users_discount_unit CHECK (
  discount_limit_amount IS NULL OR (discount_limit_amount >= 0 AND discount_limit_percent = 0)
);
