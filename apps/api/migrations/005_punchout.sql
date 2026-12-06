-- Etappe 6: Shop-Anbindung (IDS-Connect / OCI) und empfangene Warenkörbe

ALTER TABLE suppliers
  ADD COLUMN shop_type         text NOT NULL DEFAULT 'none' CHECK (shop_type IN ('none', 'ids', 'oci')),
  ADD COLUMN shop_url          text NOT NULL DEFAULT '',
  ADD COLUMN shop_user         text NOT NULL DEFAULT '',
  ADD COLUMN shop_password_enc text,                        -- AES-256-GCM mit APP_SECRET
  ADD COLUMN ids_version       text NOT NULL DEFAULT '2.5',
  ADD COLUMN oci_fields        text NOT NULL DEFAULT E'~OkCode=ADDI\n~TARGET=_top\n~CALLER=CTLG';

CREATE TABLE punchouts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  text NOT NULL UNIQUE,                         -- SHA-256 des Tokens in der Rücksprungadresse
  supplier_id uuid NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  project_id  uuid REFERENCES projects(id) ON DELETE SET NULL,
  action      text NOT NULL,
  status      text NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'empfangen', 'uebernommen')),
  cart        jsonb,
  error       text NOT NULL DEFAULT '',
  item_count  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  received_at timestamptz,
  received_ip text,
  applied_at  timestamptz
);
CREATE INDEX punchouts_created_idx ON punchouts (created_at DESC);
