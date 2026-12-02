import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.js';

export const PRODUCT = 'billy';
export const AI_PERMISSION = 'ai:use';
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface Entitlement {
  readonly tenant_id: string;
  readonly product_id: typeof PRODUCT;
  readonly permissions: [typeof AI_PERMISSION];
}

export interface EntitlementReader {
  entitlement(accountId: string): Promise<Entitlement | undefined>;
  provisionVerifiedAccount?(accountId: string, email: string): Promise<void>;
}

export function mapEntitlement(tenantId: string): Entitlement {
  if (!UUID.test(tenantId)) throw new Error('Invalid stored personal tenant');
  return { tenant_id: tenantId, product_id: PRODUCT, permissions: [AI_PERMISSION] };
}

export function isLiveIntrospection(
  payload: Record<string, unknown>,
  entitlement: Entitlement | undefined,
): boolean {
  return (
    entitlement !== undefined &&
    payload['tenant_id'] === entitlement.tenant_id &&
    payload['product_id'] === entitlement.product_id &&
    Array.isArray(payload['permissions']) &&
    payload['permissions'].length === 1 &&
    payload['permissions'][0] === AI_PERMISSION
  );
}

export class IdentityPolicyStore implements EntitlementReader {
  constructor(
    private readonly pool: Pool,
    private readonly grantFree?: (tenantId: string) => Promise<void>,
  ) {}

  async provisionVerifiedAccount(accountId: string, email: string): Promise<void> {
    if (!UUID.test(accountId)) throw new Error('Invalid account identifier');
    await inTransaction(this.pool, async (client) => {
      // A stable recovery key and unique account/tenant constraints serialize retries.
      // The account reservation survives a failed Usage grant for recovery.
      const inserted = await client.query(
        `INSERT INTO identity_policy.account (enrollment_id, enrollment_email, account_id, tenant_id)
         VALUES ($1, $2, $1, $3) ON CONFLICT (account_id) DO NOTHING`,
        [accountId, email.toLowerCase(), randomUUID()],
      );
      if (inserted.rowCount) await this.audit(client, 'account.provisioned', accountId);
    });
    const existing = await this.pool.query<{
      tenant_id: string;
      suspended_at: Date | null;
      revoked_at: Date | null;
    }>(
      `SELECT a.tenant_id, a.suspended_at, e.revoked_at FROM identity_policy.account a
       LEFT JOIN identity_policy.product_entitlement e ON e.account_id=a.account_id AND e.product_id=$2
       WHERE a.account_id=$1 AND a.enrollment_id=a.account_id`,
      [accountId, PRODUCT],
    );
    const row = existing.rows[0];
    if (!row || row.suspended_at || row.revoked_at) return;
    if (!this.grantFree) return;
    await this.grantFree(row.tenant_id);
    await this.pool.query(
      `INSERT INTO identity_policy.product_entitlement (account_id, product_id, permission)
       VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [accountId, PRODUCT, AI_PERMISSION],
    );
  }

  async entitlement(accountId: string): Promise<Entitlement | undefined> {
    if (!UUID.test(accountId)) return;
    const result = await this.pool.query<{ tenant_id: string }>(
      `SELECT a.tenant_id FROM identity_policy.account a
       JOIN identity_policy.product_entitlement e ON e.account_id = a.account_id
       WHERE a.account_id = $1 AND a.suspended_at IS NULL
         AND e.product_id = $2 AND e.permission = $3 AND e.revoked_at IS NULL`,
      [accountId, PRODUCT, AI_PERMISSION],
    );
    const row = result.rows[0];
    return row && mapEntitlement(row.tenant_id);
  }

  async provision(
    enrollmentId: string,
    email: string,
    resolveAccount: () => Promise<string>,
  ): Promise<{ accountId: string; tenantId: string }> {
    if (!UUID.test(enrollmentId)) throw new Error('Invalid enrollment reference');
    // Commit the recovery reference and reserved tenant before calling the auth engine.
    await this.pool.query(
      `INSERT INTO identity_policy.account (enrollment_id, enrollment_email, tenant_id)
       VALUES ($1, $2, $3) ON CONFLICT (enrollment_id) DO NOTHING`,
      [enrollmentId, email, randomUUID()],
    );
    return inTransaction(this.pool, async (client) => {
      const result = await client.query<{
        account_id: string | null;
        tenant_id: string;
        enrollment_email: string;
      }>(
        `SELECT account_id, tenant_id, enrollment_email FROM identity_policy.account
         WHERE enrollment_id = $1 FOR UPDATE`,
        [enrollmentId],
      );
      const row = result.rows[0];
      if (!row || row.enrollment_email !== email)
        throw new Error('Enrollment input does not match the reservation');
      if (row.account_id) return { accountId: row.account_id, tenantId: row.tenant_id };

      const accountId = await resolveAccount();
      if (!UUID.test(accountId)) throw new Error('Invalid framework account identifier');
      await client.query(
        'UPDATE identity_policy.account SET account_id = $1 WHERE enrollment_id = $2',
        [accountId, enrollmentId],
      );
      await client.query(
        'INSERT INTO identity_policy.product_entitlement (account_id, product_id, permission) VALUES ($1, $2, $3)',
        [accountId, PRODUCT, AI_PERMISSION],
      );
      await this.audit(client, 'account.provisioned', accountId);
      return { accountId, tenantId: row.tenant_id };
    });
  }

  async deny(accountId: string, action: 'suspend' | 'withdraw'): Promise<void> {
    if (!UUID.test(accountId)) throw new Error('Invalid account identifier');
    await inTransaction(this.pool, async (client) => {
      const result =
        action === 'suspend'
          ? await client.query(
              'UPDATE identity_policy.account SET suspended_at = COALESCE(suspended_at, now()) WHERE account_id = $1',
              [accountId],
            )
          : await client.query(
              `UPDATE identity_policy.product_entitlement
             SET revoked_at = COALESCE(revoked_at, now()) WHERE account_id = $1 AND product_id = $2`,
              [accountId, PRODUCT],
            );
      if (result.rowCount !== 1) throw new Error('Account policy does not exist');
      await this.audit(
        client,
        action === 'suspend' ? 'account.suspended' : 'entitlement.withdrawn',
        accountId,
      );
    });
  }

  async recordClientChange(
    operatorId: string,
    action: 'client.registered' | 'client.secret_rotated',
  ): Promise<void> {
    if (!UUID.test(operatorId)) throw new Error('Invalid operator identifier');
    await this.pool.query(
      'INSERT INTO identity_policy.security_audit (event, account_id) VALUES ($1, $2)',
      [action, operatorId],
    );
  }

  private async audit(client: PoolClient, event: string, accountId: string): Promise<void> {
    await client.query(
      'INSERT INTO identity_policy.security_audit (event, account_id) VALUES ($1, $2)',
      [event, accountId],
    );
  }
}
