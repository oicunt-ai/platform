import { getMigrations } from 'better-auth/db/migration';
import type { BetterAuthOptions } from 'better-auth';
import type { Pool } from 'pg';
import { FRAMEWORK_REVISION } from './schema.js';

export async function migrateFramework(pool: Pool, options: BetterAuthOptions): Promise<void> {
  const lock = await pool.connect();
  let release = false;
  try {
    const target = await lock.query<{ schema: string | null }>('SELECT current_schema() AS schema');
    if (target.rows[0]?.schema !== 'identity_auth')
      throw new Error('Identity framework schema unavailable');

    // The supported framework migration planner uses its own pooled connection.
    await lock.query("SELECT pg_advisory_lock(hashtext('oicunt_identity_framework_migrations'))");
    const plan = await getMigrations(options);
    if (plan.schemaProblems.length > 0) throw new Error('Framework schema needs operator review');
    await plan.runMigrations();
    const verified = await getMigrations(options);
    if (
      verified.schemaProblems.length ||
      verified.toBeAdded.length ||
      verified.toBeCreated.length ||
      verified.toBeAddedIndexes.length
    )
      throw new Error('Framework migration is incomplete');

    await lock.query(`
      CREATE TABLE IF NOT EXISTS identity_auth.oicunt_schema_revision (
        singleton boolean PRIMARY KEY CHECK (singleton),
        revision text NOT NULL
      )
    `);
    await lock.query(
      `INSERT INTO identity_auth.oicunt_schema_revision (singleton, revision) VALUES (true, $1)
       ON CONFLICT (singleton) DO UPDATE SET revision = EXCLUDED.revision`,
      [FRAMEWORK_REVISION],
    );
    release = true;
  } finally {
    if (release) {
      try {
        await lock.query(
          "SELECT pg_advisory_unlock(hashtext('oicunt_identity_framework_migrations'))",
        );
        lock.release();
      } catch {
        lock.release(true);
      }
    } else {
      lock.release(true);
    }
  }
}
