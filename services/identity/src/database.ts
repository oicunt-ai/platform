import pg, { type Pool, type PoolClient } from 'pg';
import type { IdentityConfig } from './config.js';

export function createPool(
  config: IdentityConfig,
  schema: 'identity_auth' | 'identity_policy',
): Pool {
  return new pg.Pool({
    connectionString: schema === 'identity_auth' ? config.authDbUrl : config.policyDbUrl,
    options: `-c search_path=${schema}`,
    ssl: config.dbTls ? { rejectUnauthorized: true } : false,
    max: 4,
    connectionTimeoutMillis: 2000,
    statement_timeout: 5000,
    idle_in_transaction_session_timeout: 15000,
  });
}

export async function inTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      destroy = true;
    }
    throw error;
  } finally {
    client.release(destroy);
  }
}
