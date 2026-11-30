import {
  type BaseServiceConfig,
  type Environment,
  createBaseConfig,
  isEnvironment,
  resolveEnvironment,
} from '@oicunt/config';
import {
  validKid,
  type IdentityTokenProfile,
} from './infrastructure/jwt/identity-access-token-verifier.js';

export interface GatewayConfig extends BaseServiceConfig {
  readonly authProfile: 'development' | 'identity';
  readonly identityAuth?: IdentityTokenProfile | undefined;
  readonly allowIdentityLoopbackHttp?: boolean | undefined;
  readonly shutdownTimeoutMs: number;
  readonly enableMetrics: boolean;
  readonly logLevel: string;
  readonly jwksUri?: string | undefined;
  readonly jwtIssuer?: string | undefined;
  readonly jwtAudience?: string | undefined;
  readonly clockSkewSeconds: number;
  readonly orchestratorBaseUrl: string;
  readonly internalServiceSecret?: string | undefined;
  readonly orchestratorInternalSecret?: string | undefined;
  readonly usageInternalSecret?: string | undefined;
  readonly usageBaseUrl: string;
  /**
   * Explicit deployment-controlled admission switch. Always resolved to a
   * concrete boolean: production requires an explicit 'true'/'false'
   * setting and fails startup otherwise; other environments default to
   * disabled. Never implied by NODE_ENV.
   */
  readonly enableUsageAdmission: boolean;
}

/**
 * Parses an explicit boolean feature switch. Returns undefined when unset;
 * throws on any other value so typos can neither silently enable nor
 * silently disable admission.
 */
export function parseExplicitSwitch(raw: string | undefined, name: string): boolean | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  throw new Error(
    `${name} must be explicitly 'true' or 'false' when set (received '${raw.trim()}')`,
  );
}

function resolveUsageAdmission(
  env: Environment,
  override: boolean | undefined,
  rawEnv: string | undefined,
): boolean {
  if (override !== undefined) {
    return override;
  }
  const parsed = parseExplicitSwitch(rawEnv, 'ENABLE_USAGE_ADMISSION');
  if (parsed !== undefined) {
    return parsed;
  }
  if (env === 'production') {
    throw new Error(
      "ENABLE_USAGE_ADMISSION must be explicitly 'true' or 'false' in production (no implicit activation)",
    );
  }
  return false;
}

export function loadServiceConfig(overrides?: Partial<GatewayConfig>): GatewayConfig {
  const configuredEnvironment = process.env['NODE_ENV']?.trim().toLowerCase();
  if (
    !overrides?.environment &&
    configuredEnvironment !== undefined &&
    !isEnvironment(configuredEnvironment)
  ) {
    throw new Error('Invalid API Gateway environment');
  }
  const env: Environment = overrides?.environment ?? resolveEnvironment(process.env['NODE_ENV']);
  const port = overrides?.port ?? Number.parseInt(process.env['PORT'] ?? '3000', 10);
  const host = overrides?.host ?? process.env['HOST'] ?? '0.0.0.0';
  const shutdownTimeoutMs =
    overrides?.shutdownTimeoutMs ??
    Number.parseInt(process.env['SHUTDOWN_TIMEOUT_MS'] ?? '5000', 10);
  const enableMetrics = overrides?.enableMetrics ?? process.env['ENABLE_METRICS'] !== 'false';
  const logLevel = overrides?.logLevel ?? process.env['LOG_LEVEL'] ?? 'info';

  const jwksUri = overrides?.jwksUri ?? process.env['JWKS_URI'];
  const jwtIssuer = overrides?.jwtIssuer ?? process.env['JWT_ISSUER'];
  const jwtAudience = overrides?.jwtAudience ?? process.env['JWT_AUDIENCE'] ?? 'oicunt-platform';
  const clockSkewSeconds =
    overrides?.clockSkewSeconds ??
    Number.parseInt(process.env['JWT_CLOCK_SKEW_SECONDS'] ?? '60', 10);
  const orchestratorBaseUrl =
    overrides?.orchestratorBaseUrl ??
    process.env['ORCHESTRATOR_BASE_URL'] ??
    'http://localhost:3001';
  const internalServiceSecret =
    overrides?.internalServiceSecret ??
    process.env['INTERNAL_SERVICE_SECRET'] ??
    process.env['INTERNAL_SERVICE_TOKEN'];
  const orchestratorInternalSecret =
    overrides?.orchestratorInternalSecret ??
    process.env['AI_ORCHESTRATOR_INTERNAL_TOKEN'] ??
    (env === 'production' ? undefined : internalServiceSecret);
  const usageInternalSecret =
    overrides?.usageInternalSecret ??
    process.env['PLATFORM_USAGE_INTERNAL_TOKEN'] ??
    (env === 'production' ? undefined : internalServiceSecret);
  const usageBaseUrl =
    overrides?.usageBaseUrl ?? process.env['USAGE_BASE_URL'] ?? 'http://localhost:8090';

  const base = createBaseConfig(overrides?.serviceName ?? 'api-gateway', {
    environment: env,
    port: Number.isNaN(port) ? 3000 : port,
    host,
    version: overrides?.version ?? '0.1.0',
  });

  const config: GatewayConfig = {
    ...base,
    authProfile: (overrides?.authProfile ??
      process.env['GATEWAY_AUTH_PROFILE'] ??
      (env === 'production' || env === 'staging'
        ? ''
        : 'development')) as GatewayConfig['authProfile'],
    allowIdentityLoopbackHttp:
      overrides?.allowIdentityLoopbackHttp ??
      parseExplicitSwitch(
        process.env['GATEWAY_IDENTITY_ALLOW_LOOPBACK_HTTP'],
        'GATEWAY_IDENTITY_ALLOW_LOOPBACK_HTTP',
      ),
    identityAuth: overrides?.identityAuth ?? {
      issuer: process.env['GATEWAY_IDENTITY_ISSUER'] ?? '',
      jwksUri: process.env['GATEWAY_IDENTITY_JWKS_URI'] ?? '',
      resource: process.env['GATEWAY_IDENTITY_RESOURCE'] ?? '',
      userInfoAudience: process.env['GATEWAY_IDENTITY_USERINFO_AUDIENCE'] ?? '',
      clientId: process.env['GATEWAY_IDENTITY_BILLY_CLIENT_ID'] ?? '',
      deniedKids:
        process.env['GATEWAY_IDENTITY_DENIED_KIDS']?.split(',').map((value) => value.trim()) ?? [],
    },
    shutdownTimeoutMs: Number.isNaN(shutdownTimeoutMs) ? 5000 : shutdownTimeoutMs,
    enableMetrics,
    logLevel,
    jwksUri,
    jwtIssuer,
    jwtAudience,
    clockSkewSeconds: Number.isNaN(clockSkewSeconds) ? 60 : clockSkewSeconds,
    orchestratorBaseUrl,
    internalServiceSecret,
    orchestratorInternalSecret,
    usageInternalSecret,
    usageBaseUrl,
    enableUsageAdmission: resolveUsageAdmission(
      env,
      overrides?.enableUsageAdmission,
      process.env['ENABLE_USAGE_ADMISSION'],
    ),
  };
  validateAuthenticationConfig(config);

  if (env === 'production') {
    const missing = [
      ['AI_ORCHESTRATOR_INTERNAL_TOKEN', config.orchestratorInternalSecret],
      ['PLATFORM_USAGE_INTERNAL_TOKEN', config.usageInternalSecret],
      ['ORCHESTRATOR_BASE_URL', config.orchestratorBaseUrl],
      ['USAGE_BASE_URL', config.usageBaseUrl],
    ].filter(([, value]) => !value || value.trim().length === 0);

    if (missing.length > 0) {
      throw new Error(
        `API Gateway production configuration is incomplete: ${missing.map(([name]) => name).join(', ')}`,
      );
    }
  }

  return config;
}

export function validateAuthenticationConfig(
  config: GatewayConfig,
): IdentityTokenProfile | undefined {
  if (!isEnvironment(config.environment)) throw new Error('Invalid API Gateway environment');
  const deployed = config.environment === 'production' || config.environment === 'staging';
  if (config.authProfile === 'development' && !deployed) return;
  if (config.authProfile !== 'identity') {
    throw new Error('GATEWAY_AUTH_PROFILE must select identity in staging and production');
  }
  const profile = config.identityAuth;
  if (
    !profile ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(profile.clientId) ||
    profile.deniedKids.length > 128 ||
    !profile.deniedKids.every(validKid) ||
    (deployed && config.allowIdentityLoopbackHttp)
  ) {
    throw new Error('Invalid Gateway Identity authentication configuration');
  }
  for (const [name, value] of [
    ['GATEWAY_IDENTITY_ISSUER', profile.issuer],
    ['GATEWAY_IDENTITY_JWKS_URI', profile.jwksUri],
    ['GATEWAY_IDENTITY_RESOURCE', profile.resource],
    ['GATEWAY_IDENTITY_USERINFO_AUDIENCE', profile.userInfoAudience],
  ] as const) {
    const url = URL.canParse(value) ? new URL(value) : undefined;
    if (
      !url ||
      value.trim() !== value ||
      /[?#\\]/.test(value) ||
      url.username ||
      url.password ||
      (url.href !== value && url.origin !== value) ||
      (url.protocol !== 'https:' &&
        !(
          config.allowIdentityLoopbackHttp &&
          !deployed &&
          url.protocol === 'http:' &&
          ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
        ))
    ) {
      throw new Error(`Invalid Gateway Identity configuration: ${name}`);
    }
  }
  if (
    profile.userInfoAudience !== profile.issuer + '/oauth2/userinfo' ||
    profile.resource === profile.userInfoAudience
  ) {
    throw new Error('Invalid Gateway Identity audience configuration');
  }
  return profile;
}
