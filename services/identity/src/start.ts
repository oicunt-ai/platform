import { once } from 'node:events';
import type { Server } from 'node:http';
import { IdentityConfigError, loadIdentityConfig } from './config.js';
import { createIdentityHttp } from './http.js';
import { checkSchemas } from './schema.js';
import { assembleIdentity, identityLogger } from './service.js';

async function main(): Promise<void> {
  const config = loadIdentityConfig();
  const logger = identityLogger(config);
  const service = assembleIdentity(config, logger);
  let closing = false;
  let server: Server;
  let reconciling = false;
  const reconcile = async () => {
    if (reconciling || closing) return;
    reconciling = true;
    try {
      await service.reconcileVerifiedAccounts();
    } catch {
      logger.error('Identity tenant reconciliation failed; will retry');
    } finally {
      reconciling = false;
    }
  };
  try {
    if (!(await checkSchemas(service.frameworkPool, service.policyPool))) {
      throw new Error('Identity schemas unavailable');
    }
    await reconcile();
    server = createIdentityHttp(
      config,
      service.auth,
      logger,
      async () => !closing && (await checkSchemas(service.frameworkPool, service.policyPool)),
    );
    server.listen(config.port, config.host);
    await once(server, 'listening');
  } catch (error) {
    await service.close().catch(() => {});
    throw error;
  }
  logger.info('Identity listener started');
  const recovery = setInterval(() => {
    void reconcile();
  }, 60000);
  recovery.unref();
  function shutDown() {
    if (closing) return;
    closing = true;
    clearInterval(recovery);
    const deadline = setTimeout(() => server.closeAllConnections(), 5000);
    deadline.unref();
    server.close(() => {
      clearTimeout(deadline);
      void service.close().catch(() => {
        process.exitCode = 1;
      });
    });
  }
  process.once('SIGTERM', shutDown);
  process.once('SIGINT', shutDown);
}

void main().catch((error: unknown) => {
  process.stderr.write(
    (error instanceof IdentityConfigError ? error.message : 'Identity failed to start') + '\n',
  );
  process.exitCode = 1;
});
