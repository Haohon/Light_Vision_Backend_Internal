ALTER TABLE latest_heartbeats
  ADD COLUMN health_status VARCHAR(255),
  ADD COLUMN fault_code VARCHAR(255),
  ADD COLUMN fault_domain VARCHAR(255),
  ADD COLUMN severity VARCHAR(255),
  ADD COLUMN lantern_faulty BOOLEAN,
  ADD COLUMN confirmed BOOLEAN,
  ADD COLUMN reason TEXT,
  ADD COLUMN expected_power_w DOUBLE PRECISION,
  ADD COLUMN load_ratio DOUBLE PRECISION;
