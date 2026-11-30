import type { Pool } from 'pg';
import { inTransaction } from './database.js';

export const FRAMEWORK_REVISION = 'better-auth-1.7.29-oicunt-1';
export const POLICY_REVISION = 1;

export async function migratePolicy(pool: Pool): Promise<void> {
  await inTransaction(pool, async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('oicunt_identity_policy_migrations'))",
    );
    await client.query(`
      CREATE TABLE IF NOT EXISTS identity_policy.schema_revision (
        version integer PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const current = await client.query<{ version: number }>(
      'SELECT version FROM identity_policy.schema_revision ORDER BY version DESC LIMIT 1',
    );
    const version = current.rows[0]?.version ?? 0;
    if (version === POLICY_REVISION) return;
    if (version !== 0) throw new Error('Unsupported identity policy schema revision');

    await client.query(`
      CREATE TABLE identity_policy.account (
        enrollment_id uuid PRIMARY KEY,
        enrollment_email text NOT NULL UNIQUE,
        account_id uuid UNIQUE,
        tenant_id uuid NOT NULL UNIQUE,
        suspended_at timestamptz
      );
      CREATE TABLE identity_policy.product_entitlement (
        account_id uuid NOT NULL REFERENCES identity_policy.account(account_id),
        product_id text NOT NULL CHECK (product_id = 'billy'),
        permission text NOT NULL CHECK (permission = 'ai:use'),
        revoked_at timestamptz,
        PRIMARY KEY (account_id, product_id, permission)
      );
      CREATE TABLE identity_policy.security_audit (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        occurred_at timestamptz NOT NULL DEFAULT now(),
        event text NOT NULL CHECK (event IN (
          'account.provisioned', 'account.suspended', 'entitlement.withdrawn',
          'client.registered', 'client.secret_rotated'
        )),
        account_id uuid NOT NULL
      );
      CREATE INDEX security_audit_account_time ON identity_policy.security_audit(account_id, occurred_at);
    `);
    await client.query('INSERT INTO identity_policy.schema_revision (version) VALUES ($1)', [
      POLICY_REVISION,
    ]);
  });
}

export async function checkSchemas(auth: Pool, policy: Pool): Promise<boolean> {
  const framework = await auth.query<{ revision: string; available: boolean }>(
    `SELECT revision, (
       to_regclass('identity_auth."user"') IS NOT NULL
       AND to_regclass('identity_auth.session') IS NOT NULL
       AND to_regclass('identity_auth.account') IS NOT NULL
       AND to_regclass('identity_auth.verification') IS NOT NULL
       AND to_regclass('identity_auth."rateLimit"') IS NOT NULL
       AND to_regclass('identity_auth."oauthClient"') IS NOT NULL
       AND to_regclass('identity_auth."oauthResource"') IS NOT NULL
       AND to_regclass('identity_auth."oauthClientResource"') IS NOT NULL
       AND to_regclass('identity_auth."oauthConsent"') IS NOT NULL
       AND to_regclass('identity_auth."oauthAccessToken"') IS NOT NULL
       AND to_regclass('identity_auth."oauthRefreshToken"') IS NOT NULL
       AND to_regclass('identity_auth.jwks') IS NOT NULL
     ) AS available FROM identity_auth.oicunt_schema_revision WHERE singleton`,
  );
  const own = await policy.query<{ version: number; available: boolean }>(
    `SELECT version, (
       to_regclass('identity_policy.account') IS NOT NULL
       AND to_regclass('identity_policy.product_entitlement') IS NOT NULL
       AND to_regclass('identity_policy.security_audit') IS NOT NULL
     ) AS available FROM identity_policy.schema_revision ORDER BY version DESC LIMIT 1`,
  );
  return (
    framework.rows[0]?.revision === FRAMEWORK_REVISION &&
    framework.rows[0].available &&
    own.rows[0]?.version === POLICY_REVISION &&
    own.rows[0].available
  );
}
