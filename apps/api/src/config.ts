/**
 * Konfiguration ausschließlich über Umgebungsvariablen (.env → docker-compose).
 * Fehlende Pflichtwerte brechen den Start mit verständlicher Meldung ab.
 */
export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  appSecret: string;
  setupToken: string | undefined;
  publicUrl: string | undefined;
  /** 'true' | 'false' | 'auto' (auto = Secure, wenn die Anfrage per HTTPS kam, auch über Proxy) */
  cookieSecure: 'true' | 'false' | 'auto';
  trustProxy: string | boolean | number;
  sessionTtlHours: number;
  loginMaxAttempts: number;
  loginLockMinutes: number;
  dataDir: string;
  logLevel: string;
  version: string;
}

function required(name: string, env: NodeJS.ProcessEnv): string {
  const v = env[name];
  if (!v || !v.trim()) throw new Error(`Umgebungsvariable ${name} fehlt (siehe .env.example).`);
  return v.trim();
}

function int(name: string, env: NodeJS.ProcessEnv, def: number): number {
  const v = env[name];
  if (v === undefined || v === '') return def;
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) throw new Error(`Umgebungsvariable ${name} muss eine Zahl sein.`);
  return n;
}

function parseTrustProxy(v: string | undefined): string | boolean | number {
  if (v === undefined || v === '') return 'loopback,linklocal,uniquelocal';
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL?.trim() || buildDbUrl(env);
  const appSecret = required('APP_SECRET', env);
  if (appSecret.length < 32) throw new Error('APP_SECRET muss mindestens 32 Zeichen lang sein (z. B. openssl rand -hex 32).');
  const cookieSecure = (env.COOKIE_SECURE ?? 'auto') as Config['cookieSecure'];
  if (!['true', 'false', 'auto'].includes(cookieSecure)) throw new Error('COOKIE_SECURE muss true, false oder auto sein.');
  const publicUrl = env.PUBLIC_URL?.trim().replace(/\/+$/, '') || undefined;
  if (publicUrl && !/^https?:\/\//.test(publicUrl)) throw new Error('PUBLIC_URL muss mit https:// beginnen.');
  return {
    port: int('PORT', env, 3000),
    host: env.HOST ?? '0.0.0.0',
    databaseUrl,
    appSecret,
    setupToken: env.SETUP_TOKEN?.trim() || undefined,
    publicUrl,
    cookieSecure,
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    sessionTtlHours: int('SESSION_TTL_HOURS', env, 12),
    loginMaxAttempts: int('LOGIN_MAX_ATTEMPTS', env, 5),
    loginLockMinutes: int('LOGIN_LOCK_MINUTES', env, 15),
    dataDir: env.DATA_DIR ?? '/data',
    logLevel: env.LOG_LEVEL ?? 'info',
    version: env.APP_VERSION ?? '0.1.0',
  };
}

function buildDbUrl(env: NodeJS.ProcessEnv): string {
  const user = required('POSTGRES_USER', env);
  const pass = required('POSTGRES_PASSWORD', env);
  const db = required('POSTGRES_DB', env);
  const host = env.POSTGRES_HOST ?? 'db';
  const port = env.POSTGRES_PORT ?? '5432';
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}/${encodeURIComponent(db)}`;
}
