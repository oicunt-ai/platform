import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { IdentityPolicyStore } from '../src/policy.js';

const accountId = '4c11fa91-1598-4746-bca7-fbf390f65c2b';
const tenantId = 'dd7d7906-f270-4e50-b611-ea470ed265a5';
const enrollmentId = 'bfa0ccbb-4690-46c4-a870-caf287c5202e';
const email = 'test@example.test';

function fixture() {
  const pool = new pg.Pool();
  let account: string | null = null;
  const release = vi.fn();
  const reserve = vi.fn().mockResolvedValue({ rowCount: 1 });
  const query = vi.fn((sql: string, params?: string[]) => {
    if (sql.includes('FOR UPDATE')) {
      return Promise.resolve({
        rows: [{ account_id: account, tenant_id: tenantId, enrollment_email: email }],
      });
    }
    if (sql.startsWith('UPDATE identity_policy.account')) account = params?.[0] ?? null;
    return Promise.resolve({ rowCount: 1 });
  });
  vi.spyOn(pool, 'query').mockImplementation(reserve);
  vi.spyOn(pool, 'connect').mockImplementation(vi.fn().mockResolvedValue({ query, release }));
  return { pool, query, release, store: new IdentityPolicyStore(pool) };
}

describe('operator account provisioning', () => {
  it('reuses the stored identity and does not restore a withdrawn grant on retry', async () => {
    const { store, pool, query, release } = fixture();
    const resolveAccount = vi.fn().mockResolvedValue(accountId);
    try {
      await expect(store.provision(enrollmentId, email, resolveAccount)).resolves.toEqual({
        accountId,
        tenantId,
      });
      await expect(store.provision(enrollmentId, email, resolveAccount)).resolves.toEqual({
        accountId,
        tenantId,
      });
      expect(resolveAccount).toHaveBeenCalledTimes(1);
      expect(
        query.mock.calls.filter(([sql]) =>
          sql.startsWith('INSERT INTO identity_policy.product_entitlement'),
        ),
      ).toHaveLength(1);
      expect(release).toHaveBeenCalledTimes(2);
    } finally {
      await pool.end();
    }
  });

  it('rolls back a partial attempt and reuses the reserved tenant when retried', async () => {
    const { store, pool, query } = fixture();
    const resolveAccount = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary framework failure'))
      .mockResolvedValue(accountId);
    try {
      await expect(store.provision(enrollmentId, email, resolveAccount)).rejects.toThrow(
        'temporary framework failure',
      );
      expect(query).toHaveBeenCalledWith('ROLLBACK');
      await expect(store.provision(enrollmentId, email, resolveAccount)).resolves.toEqual({
        accountId,
        tenantId,
      });
      expect(resolveAccount).toHaveBeenCalledTimes(2);
    } finally {
      await pool.end();
    }
  });

  it('rejects a reservation email mismatch before touching the framework account', async () => {
    const { store, pool } = fixture();
    const resolveAccount = vi.fn();
    try {
      await expect(
        store.provision(enrollmentId, 'other@example.test', resolveAccount),
      ).rejects.toThrow('Enrollment input does not match the reservation');
      expect(resolveAccount).not.toHaveBeenCalled();
    } finally {
      await pool.end();
    }
  });
});
