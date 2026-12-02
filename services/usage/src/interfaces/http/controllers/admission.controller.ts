import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabasePool } from '../../../infrastructure/database/connection.js';
import {
  UsageError,
  UsageForbiddenError,
  UsageNotFoundError,
  UsageTenantMismatchError,
  UsageValidationError,
} from '../../../domain/errors.js';
import type { RequestContext } from '../context.js';
import { readJsonBody, sendJsonResponse } from '../middleware.js';

export interface AdmissionLimits {
  readonly freeDailyRequests: number;
  readonly tenantRequestsPerMinute: number;
  readonly userRequestsPerMinute: number;
  readonly tenantConcurrentStreams: number;
  readonly leaseSeconds: number;
}

export class AdmissionController {
  constructor(
    private readonly db: DatabasePool,
    private readonly limits: AdmissionLimits,
  ) {}

  async provisionFree(
    req: IncomingMessage,
    res: ServerResponse,
    context: RequestContext,
  ): Promise<void> {
    const body = await readJsonBody<{ tenantId?: string }>(req);
    if (!body.tenantId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(body.tenantId))
      throw new UsageValidationError('Valid tenantId required');
    if (!this.limits.freeDailyRequests || this.limits.freeDailyRequests < 1)
      throw new UsageError('Free allowance disabled', 'FORBIDDEN', 403);
    await this.db.query(
      `INSERT INTO oicunt_usage.admission_windows (scope_type, scope_id, window_start, request_count)
       VALUES ('free-grant', $1, '1970-01-01', 0) ON CONFLICT DO NOTHING`,
      [body.tenantId],
    );
    sendJsonResponse(res, 200, { success: true, data: { provisioned: true } }, context);
  }

  async acquire(req: IncomingMessage, res: ServerResponse, context: RequestContext): Promise<void> {
    const body = await readJsonBody<{ tenantId?: string; userId?: string; stream?: boolean }>(req);
    if (!body.tenantId || !body.userId)
      throw new UsageValidationError('tenantId and userId are required');
    if (context.tenantId && context.tenantId !== body.tenantId) {
      throw new UsageTenantMismatchError(context.tenantId, body.tenantId);
    }
    this.assertCallerOwnsUser(context, body.userId);
    const leaseId = `adm_${randomUUID()}`;
    const retryAfterSeconds = 60 - new Date().getUTCSeconds();
    await this.db.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [body.tenantId]);
      await client.query('DELETE FROM oicunt_usage.admission_leases WHERE expires_at <= NOW()');
      const daily = await client.query(
        `INSERT INTO oicunt_usage.admission_windows (scope_type, scope_id, window_start, request_count)
         VALUES ('daily-user', $1, date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', 1)
         ON CONFLICT (scope_type, scope_id, window_start) DO UPDATE
         SET request_count = oicunt_usage.admission_windows.request_count + 1
         WHERE oicunt_usage.admission_windows.request_count < $2`,
        [`${body.tenantId}:${body.userId}`, this.limits.freeDailyRequests],
      );
      if (daily.rowCount !== 1)
        throw new UsageError('Daily message allowance exhausted', 'DAILY_LIMITED', 429);
      await this.incrementWindow(
        client,
        'tenant',
        body.tenantId!,
        this.limits.tenantRequestsPerMinute,
      );
      await this.incrementWindow(
        client,
        'user',
        `${body.tenantId}:${body.userId}`,
        this.limits.userRequestsPerMinute,
      );
      if (body.stream) {
        const active = await client.query<{ count: string }>(
          'SELECT COUNT(*)::text AS count FROM oicunt_usage.admission_leases WHERE tenant_id = $1 AND expires_at > NOW()',
          [body.tenantId],
        );
        if (Number(active.rows[0]?.count ?? 0) >= this.limits.tenantConcurrentStreams) {
          throw new UsageError('Concurrent stream limit reached', 'CONCURRENCY_LIMITED', 429, {
            retryAfterSeconds: this.limits.leaseSeconds,
          });
        }
        await client.query(
          `INSERT INTO oicunt_usage.admission_leases
           (id, tenant_id, user_id, expires_at) VALUES ($1, $2, $3, NOW() + ($4 * INTERVAL '1 second'))`,
          [leaseId, body.tenantId, body.userId, this.limits.leaseSeconds],
        );
      }
    });
    sendJsonResponse(
      res,
      201,
      {
        success: true,
        data: {
          allowed: true,
          leaseId: body.stream ? leaseId : null,
          retryAfter: retryAfterSeconds,
        },
      },
      context,
    );
  }

  async dailyStatus(res: ServerResponse, context: RequestContext): Promise<void> {
    const tenantId = context.tenantId;
    const userId = context.userId;
    if (!tenantId || !userId)
      throw new UsageValidationError('Authenticated tenant and user required');
    const result = await this.db.query<{ used: number; reset_at: Date }>(
      `WITH current_day AS MATERIALIZED (SELECT date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS starts_at)
       SELECT COALESCE((SELECT request_count FROM oicunt_usage.admission_windows
         WHERE scope_type = 'daily-user' AND scope_id = $1
           AND window_start = current_day.starts_at), 0)::int AS used,
         current_day.starts_at + INTERVAL '1 day' AS reset_at FROM current_day`,
      [`${tenantId}:${userId}`],
    );
    const used = result.rows[0]?.used ?? 0;
    sendJsonResponse(
      res,
      200,
      {
        success: true,
        data: {
          limit: this.limits.freeDailyRequests,
          used,
          remaining: Math.max(0, this.limits.freeDailyRequests - used),
          resetAt: result.rows[0]?.reset_at.toISOString(),
        },
      },
      context,
    );
  }

  async release(req: IncomingMessage, res: ServerResponse, context: RequestContext): Promise<void> {
    const body = await readJsonBody<{
      leaseId?: string;
      tenantId?: string;
      userId?: string;
    }>(req);
    if (!body.leaseId || !body.tenantId || !body.userId)
      throw new UsageValidationError('leaseId, tenantId and userId are required');
    if (context.tenantId && context.tenantId !== body.tenantId)
      throw new UsageTenantMismatchError(context.tenantId, body.tenantId);
    this.assertCallerOwnsUser(context, body.userId);
    const existing = await this.db.query<{ user_id: string; expires_at: Date | string }>(
      `SELECT user_id, expires_at FROM oicunt_usage.admission_leases
       WHERE id = $1 AND tenant_id = $2`,
      [body.leaseId, body.tenantId],
    );
    const lease = existing.rows[0];
    if (!lease) throw new UsageNotFoundError('admission lease', body.leaseId);
    if (lease.user_id !== body.userId)
      throw new UsageForbiddenError(
        `User '${body.userId}' does not own admission lease '${body.leaseId}'`,
      );
    await this.db.query(
      'DELETE FROM oicunt_usage.admission_leases WHERE id = $1 AND tenant_id = $2',
      [body.leaseId, body.tenantId],
    );
    sendJsonResponse(res, 200, { success: true, data: { released: true } }, context);
  }

  /**
   * Binds a caller-asserted user ID to the authenticated identity carried in
   * the request context. In production the context derives from verified
   * signed-token claims, so a mismatch proves a spoofed or confused caller.
   * Without an authenticated identity (unsigned local/test traffic only) the
   * assertion cannot be verified here and downstream checks still apply.
   */
  private assertCallerOwnsUser(context: RequestContext, assertedUserId: string): void {
    if (context.userId && context.userId !== assertedUserId) {
      throw new UsageForbiddenError(
        `Authenticated user '${context.userId}' does not match requested user '${assertedUserId}'`,
      );
    }
  }

  private async incrementWindow(
    client: { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }> },
    scopeType: string,
    scopeId: string,
    limit: number,
  ): Promise<void> {
    const result = await client.query(
      `INSERT INTO oicunt_usage.admission_windows (scope_type, scope_id, window_start, request_count)
       VALUES ($1, $2, date_trunc('minute', NOW()), 1)
       ON CONFLICT (scope_type, scope_id, window_start) DO UPDATE
       SET request_count = oicunt_usage.admission_windows.request_count + 1
       WHERE oicunt_usage.admission_windows.request_count < $3`,
      [scopeType, scopeId, limit],
    );
    if (result.rowCount === 0)
      throw new UsageError('Request rate limit reached', 'RATE_LIMITED', 429, {
        retryAfterSeconds: 60,
      });
  }
}
