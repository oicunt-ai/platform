import { createIdentityAuth, type IdentityAuth } from './auth.js';
import type { IdentityConfig } from './config.js';
import { createPool } from './database.js';
import { createEmailDelivery, type DeliverEmail } from './email.js';
import { IdentityPolicyStore } from './policy.js';
import { LOG_LEVEL_PRIORITIES, type Logger } from '@oicunt/logging';

export function identityLogger(config: IdentityConfig): Pick<Logger, 'info' | 'error'> {
  function write(level: 'info' | 'error', message: string, requestId?: unknown): void {
    if (LOG_LEVEL_PRIORITIES[level] < LOG_LEVEL_PRIORITIES[config.logLevel]) return;
    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      service: config.serviceName,
      level,
      message,
      ...(typeof requestId === 'string' ? { requestId } : {}),
    });
    (level === 'error' ? process.stderr : process.stdout).write(line + '\n');
  }
  return {
    info: (message) => write('info', message),
    error: (message, _error, context) => write('error', message, context?.['requestId']),
  };
}

export function assembleIdentity(
  config: IdentityConfig,
  logger: Pick<Logger, 'error'>,
  delivery: DeliverEmail | undefined = createEmailDelivery(config),
) {
  const frameworkPool = createPool(config, 'identity_auth');
  const policyPool = createPool(config, 'identity_policy');
  frameworkPool.on('error', () => logger.error('Identity framework database connection failed'));
  policyPool.on('error', () => logger.error('Identity policy database connection failed'));
  const policy = new IdentityPolicyStore(policyPool);
  const send: DeliverEmail | undefined =
    delivery &&
    (async (message) => {
      try {
        await delivery(message);
      } catch {
        logger.error('Identity email delivery failed');
        throw new Error('Identity email delivery failed');
      }
    });
  let auth: IdentityAuth | undefined;
  return {
    frameworkPool,
    policyPool,
    policy,
    get auth() {
      return (auth ??= createIdentityAuth(config, frameworkPool, policy, send));
    },
    close: async () => {
      await Promise.all([frameworkPool.end(), policyPool.end()]);
    },
  };
}
