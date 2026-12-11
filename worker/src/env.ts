/**
 * Worker bindings. Vars come from wrangler.toml [vars]; secrets
 * (GOATCOUNTER_TOKEN, ADMIN_TOKEN, and the optional ASC_* set for the
 * App Store download count, see appstore.ts) via `wrangler secret put`;
 * DB is the D1 database declared in [[d1_databases]].
 */
export interface Env {
  GOATCOUNTER_SITE: string;
  GOATCOUNTER_TOKEN: string;
  ADMIN_TOKEN: string;
  ALLOWED_ORIGIN: string;
  DB: D1Database;
  IOS_APP_ID?: string;
  ASC_ISSUER_ID?: string;
  ASC_KEY_ID?: string;
  ASC_PRIVATE_KEY?: string;
  ASC_VENDOR_NUMBER?: string;
}
