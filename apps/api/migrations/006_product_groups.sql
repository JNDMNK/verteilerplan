-- Warengruppen-Bezeichnungen aus DATANORM (S-Sätze, z. B. DATANORM.WRG)
CREATE TABLE supplier_product_groups (
  supplier_id uuid NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  code        text NOT NULL,
  name        text NOT NULL DEFAULT '',
  PRIMARY KEY (supplier_id, code)
);
