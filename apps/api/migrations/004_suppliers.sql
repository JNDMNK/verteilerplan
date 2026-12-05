-- Etappe 4: Großhändler, DATANORM-Artikel, Rabattgruppen, Importprotokoll

CREATE TABLE suppliers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  customer_number text NOT NULL DEFAULT '',
  contact         text NOT NULL DEFAULT '',
  notes           text NOT NULL DEFAULT '',
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX suppliers_name_uq ON suppliers (lower(name));

-- eigene Konditionen je Rabattgruppe
CREATE TABLE supplier_discounts (
  supplier_id uuid NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  code        text NOT NULL,
  percent     numeric(6,2) NOT NULL CHECK (percent >= 0 AND percent <= 100),
  name        text NOT NULL DEFAULT '',
  PRIMARY KEY (supplier_id, code)
);

CREATE TABLE supplier_articles (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id    uuid NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  number         text NOT NULL,                 -- Artikelnummer des Händlers
  name           text NOT NULL DEFAULT '',
  unit           text NOT NULL DEFAULT '',
  ean            text NOT NULL DEFAULT '',
  matchcode      text NOT NULL DEFAULT '',
  price_kind     text NOT NULL DEFAULT 'list' CHECK (price_kind IN ('list', 'net')),
  price          numeric(14,4),                 -- je Preiseinheit
  price_unit     integer NOT NULL DEFAULT 1,
  discount_group text NOT NULL DEFAULT '',
  product_group  text NOT NULL DEFAULT '',
  price_date     date,
  article_id     uuid REFERENCES articles(id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (supplier_id, number)
);
CREATE INDEX supplier_articles_ean_idx ON supplier_articles (ean) WHERE ean <> '';
CREATE INDEX supplier_articles_article_idx ON supplier_articles (article_id) WHERE article_id IS NOT NULL;
CREATE INDEX supplier_articles_name_idx ON supplier_articles USING gin (to_tsvector('simple', name));

CREATE TABLE imports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid REFERENCES suppliers(id) ON DELETE CASCADE,
  kind        text NOT NULL,                    -- datanorm, prices
  file_name   text NOT NULL DEFAULT '',
  price_date  date,
  stats       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX imports_supplier_idx ON imports (supplier_id, created_at DESC);

-- Herkunft des EK im Artikelstamm
ALTER TABLE articles ADD COLUMN price_source text NOT NULL DEFAULT '';
