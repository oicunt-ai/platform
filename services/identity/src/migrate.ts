import { IdentityConfigError, loadIdentityConfig } from './config.js';
import { identityMigrationOptions } from './auth.js';
import { createPool } from './database.js';
import { migrateFramework } from './migrations.js';
import { migratePolicy } from './schema.js';

async function main(): Promise<void> {
  const phase = process.argv[2];
  if (phase !== 'framework' && phase !== 'policy') {
    throw new IdentityConfigError('migration phase (framework or policy)');
  }
  const config = loadIdentityConfig();
  const pool = createPool(config, phase === 'framework' ? 'identity_auth' : 'identity_policy');
  pool.on('error', () => process.stderr.write('Identity migration database connection failed\n'));
  try {
    if (phase === 'framework') await migrateFramework(pool, identityMigrationOptions(config, pool));
    else await migratePolicy(pool);
    process.stdout.write('Identity migration complete\n');
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    (error instanceof IdentityConfigError ? error.message : 'Identity migration failed') + '\n',
  );
  process.exitCode = 1;
});
