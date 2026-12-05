-- Etappe 1: Benutzer, Sessions, Einstellungen, Projekte, Versionen, Audit-Log
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                    text NOT NULL,
  name                     text NOT NULL,
  password_hash            text NOT NULL,
  role                     text NOT NULL CHECK (role IN ('admin', 'planer', 'leser')),
  can_see_purchase_prices  boolean NOT NULL DEFAULT false,
  active                   boolean NOT NULL DEFAULT true,
  -- TOTP-Secret AES-256-GCM-verschlüsselt mit APP_SECRET
  totp_secret_enc          text,
  totp_enabled             boolean NOT NULL DEFAULT false,
  totp_last_step           bigint,             -- verhindert Wiederverwendung eines Codes
  failed_logins            integer NOT NULL DEFAULT 0,
  locked_until             timestamptz,
  last_login_at            timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE sessions (
  id           text PRIMARY KEY,               -- SHA-256 des Cookie-Tokens, nie das Token selbst
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  ip           text,
  user_agent   text
);
CREATE INDEX sessions_user_idx ON sessions(user_id);
CREATE INDEX sessions_expires_idx ON sessions(expires_at);

CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL
);

-- Projektnummern-Zähler je Jahr (P-2026-0001)
CREATE TABLE counters (
  name  text PRIMARY KEY,
  value integer NOT NULL
);

CREATE TABLE projects (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number            text NOT NULL UNIQUE,
  name              text NOT NULL,
  customer          jsonb NOT NULL DEFAULT '{}'::jsonb,
  object_name       text NOT NULL DEFAULT '',
  remark            text NOT NULL DEFAULT '',
  distribution_type text NOT NULL CHECK (distribution_type IN ('uv', 'zs')),
  status            text NOT NULL DEFAULT 'entwurf' CHECK (status IN ('entwurf', 'angebot', 'auftrag', 'erledigt')),
  archived          boolean NOT NULL DEFAULT false,
  -- aktueller Arbeitsstand der Planung (PlanDocument, siehe packages/shared/src/plan.ts)
  plan              jsonb NOT NULL,
  revision          integer NOT NULL DEFAULT 1,  -- optimistische Sperre für Offline-Sync
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_updated_idx ON projects(updated_at DESC);

CREATE TABLE project_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_no  integer NOT NULL,
  comment     text NOT NULL DEFAULT '',
  plan        jsonb NOT NULL,
  revision    integer NOT NULL,                 -- aus welcher Projekt-Revision
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, version_no)
);

CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  action     text NOT NULL,
  entity     text,
  entity_id  text,
  ip         text,
  details    jsonb
);
CREATE INDEX audit_log_at_idx ON audit_log(at DESC);
