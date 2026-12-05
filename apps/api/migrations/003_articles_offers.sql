-- Etappe 3: Artikelstamm, Warengruppen, Projektkalkulation, Angebote mit Freigabelink

CREATE TABLE article_groups (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  factor     numeric(6,3),                 -- leer = Standardfaktor
  sort       integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX article_groups_name_uq ON article_groups (lower(name));

CREATE TABLE articles (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number              text NOT NULL DEFAULT '',          -- eigene Artikelnummer
  manufacturer        text NOT NULL DEFAULT '',
  manufacturer_number text NOT NULL DEFAULT '',
  ean                 text NOT NULL DEFAULT '',
  name                text NOT NULL,
  kind                text NOT NULL,
  unit                text NOT NULL DEFAULT 'Stk',
  te_width            numeric(6,2),
  mounting_minutes    numeric(8,2),
  purchase_price      numeric(14,4),                     -- EK netto je Preiseinheit
  price_unit          integer NOT NULL DEFAULT 1,
  price_date          date,
  group_id            uuid REFERENCES article_groups(id) ON DELETE SET NULL,
  attributes          jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes               text NOT NULL DEFAULT '',
  active              boolean NOT NULL DEFAULT true,
  created_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX articles_number_uq ON articles (lower(number)) WHERE number <> '';
CREATE INDEX articles_kind_idx ON articles (kind) WHERE active;
CREATE INDEX articles_mfr_idx ON articles (lower(manufacturer), lower(manufacturer_number));
CREATE INDEX articles_ean_idx ON articles (ean) WHERE ean <> '';

-- Kalkulationseinstellungen je Projekt (Faktor, Rabatt, Zusatzpositionen …), siehe ProjectCalcSchema
ALTER TABLE projects ADD COLUMN calc jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE offers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number             text NOT NULL UNIQUE,
  title              text NOT NULL,
  status             text NOT NULL DEFAULT 'entwurf'
                     CHECK (status IN ('entwurf', 'versendet', 'angenommen', 'abgelehnt', 'zurueckgezogen')),
  valid_until        date NOT NULL,
  snapshot           jsonb NOT NULL,      -- Kundenansicht (ohne EK/Faktor), siehe OfferSnapshot
  internal           jsonb NOT NULL,      -- vollständige Kalkulation inkl. EK (nur mit Recht prices.purchase)
  plan_revision      integer NOT NULL,
  net                numeric(14,2) NOT NULL DEFAULT 0,
  gross              numeric(14,2) NOT NULL DEFAULT 0,
  share_token_hash   text UNIQUE,         -- SHA-256 des Freigabelinks, nie der Link selbst
  share_expires_at   timestamptz,
  share_created_at   timestamptz,
  share_viewed_at    timestamptz,
  responded_at       timestamptz,
  responded_name     text,
  response_comment   text,
  responded_ip       text,
  created_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX offers_project_idx ON offers (project_id, created_at DESC);
