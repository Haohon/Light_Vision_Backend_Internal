DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_otbrs_otbr_type') THEN
    CREATE TYPE enum_otbrs_otbr_type AS ENUM ('NODE_OTBR', 'R5_OTBR');
  END IF;
END $$;

ALTER TABLE otbrs
  ADD COLUMN IF NOT EXISTS otbr_type enum_otbrs_otbr_type NOT NULL DEFAULT 'NODE_OTBR';

ALTER TABLE otbrs
  ADD COLUMN IF NOT EXISTS eui64 VARCHAR(16);

ALTER TABLE otbrs
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;

ALTER TABLE otbrs
  ADD COLUMN IF NOT EXISTS last_ping_at TIMESTAMPTZ;

ALTER TABLE otbrs
  ADD COLUMN IF NOT EXISTS last_ping_ok BOOLEAN;

CREATE UNIQUE INDEX IF NOT EXISTS otbrs_eui64_unique_idx
  ON otbrs (eui64)
  WHERE eui64 IS NOT NULL;

CREATE INDEX IF NOT EXISTS otbrs_otbr_type_idx
  ON otbrs (otbr_type);

CREATE INDEX IF NOT EXISTS otbrs_parlimen_idx
  ON otbrs (parlimen);

CREATE INDEX IF NOT EXISTS otbrs_online_idx
  ON otbrs (online);

CREATE INDEX IF NOT EXISTS otbrs_last_seen_at_idx
  ON otbrs (last_seen_at);
