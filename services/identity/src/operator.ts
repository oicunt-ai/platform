import { open } from 'node:fs/promises';
import { IdentityConfigError, loadIdentityConfig } from './config.js';
import { UUID } from './policy.js';
import { checkSchemas } from './schema.js';
import { assembleIdentity, identityLogger } from './service.js';

async function readInput(): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if (!Buffer.isBuffer(chunk)) throw new Error('Invalid operator input');
    size += chunk.length;
    if (size > 8192) throw new Error('Invalid operator input');
    chunks.push(chunk);
  }
  const value: unknown = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid operator input');
  return value as Record<string, unknown>;
}

function required(input: Record<string, unknown>, field: string, max = 256): string {
  const value = input[field];
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new Error('Invalid operator input');
  return value;
}

function password(input: Record<string, unknown>, field: string): string {
  const value = required(input, field, 128);
  if (value.length < 12) throw new Error('Invalid operator password');
  return value;
}

async function main(): Promise<void> {
  const action = process.argv[2];
  if (
    ![
      'bootstrap-operator',
      'register-billy',
      'rotate-billy-secret',
      'provision-account',
      'send-verification',
      'suspend-account',
      'withdraw-billy',
    ].includes(action ?? '')
  ) {
    throw new IdentityConfigError('operator action');
  }
  const config = loadIdentityConfig();
  const logger = identityLogger(config);
  const input = await readInput();
  const service = assembleIdentity(config, logger);
  let session: Headers | undefined;
  try {
    if (!(await checkSchemas(service.frameworkPool, service.policyPool)))
      throw new Error('Identity schemas unavailable');
    if (action === 'bootstrap-operator') {
      await service.auth.bootstrapOperator(
        required(input, 'email').trim().toLowerCase(),
        required(input, 'name'),
        password(input, 'password'),
      );
      return;
    }
    const operator = await service.auth.operatorSession(
      required(input, 'operatorEmail').trim().toLowerCase(),
      password(input, 'operatorPassword'),
    );
    session = operator;
    const operatorId = await service.auth.requireOperator(operator);
    if (action === 'register-billy' || action === 'rotate-billy-secret') {
      const output = await open(required(input, 'secretFile', 1024), 'wx', 0o600);
      try {
        const registration =
          action === 'register-billy'
            ? await service.auth.registerBilly(session)
            : await service.auth.rotateBillySecret(session);
        await output.writeFile(
          JSON.stringify({ clientId: registration.clientId, clientSecret: registration.secret }) +
            '\n',
        );
      } finally {
        await output.close();
      }
      await service.policy.recordClientChange(
        operatorId,
        action === 'register-billy' ? 'client.registered' : 'client.secret_rotated',
      );
      return;
    }
    if (action === 'provision-account') {
      const account = {
        email: required(input, 'email').trim().toLowerCase(),
        name: required(input, 'name'),
        password: password(input, 'password'),
        enrollmentId: required(input, 'enrollmentId'),
      };
      const policy = await service.policy.provision(account.enrollmentId, account.email, () =>
        service.auth.resolveEnrollment(operator, account),
      );
      process.stdout.write(JSON.stringify(policy) + '\n');
      return;
    }
    if (action === 'send-verification') {
      await service.auth.sendVerification(required(input, 'email').trim().toLowerCase());
      return;
    }
    const accountId = required(input, 'accountId');
    if (!UUID.test(accountId)) throw new Error('Invalid account identifier');
    const suspend = action === 'suspend-account';
    await service.policy.deny(accountId, suspend ? 'suspend' : 'withdraw');
    await service.auth.revokeAccountSessions(session, accountId, suspend);
  } finally {
    try {
      if (session) await service.auth.closeOperatorSession(session);
    } finally {
      await service.close();
    }
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    (error instanceof IdentityConfigError ? error.message : 'Identity operator action failed') +
      '\n',
  );
  process.exitCode = 1;
});
