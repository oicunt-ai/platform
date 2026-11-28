import { ValidationError } from '../../domain/index.js';

function single(params: URLSearchParams, name: string): string | undefined {
  const values = params.getAll(name);
  if (values.length > 1) throw new ValidationError(`Query parameter '${name}' must appear once`);
  return values[0];
}

function positiveInteger(value: string | undefined, name: string, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(value)) throw new ValidationError(`Invalid '${name}' query parameter`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > max) {
    throw new ValidationError(`'${name}' must be between 1 and ${max}`);
  }
  return parsed;
}

function validateCursor(cursor: string): void {
  if (!/^[A-Za-z0-9_-]{1,342}$/.test(cursor)) {
    throw new ValidationError('Invalid conversation cursor');
  }
  try {
    const bytes = Buffer.from(cursor, 'base64url');
    if (bytes.length > 256 || bytes.toString('base64url') !== cursor) throw new Error();
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const payload = value as Record<string, unknown>;
    if (
      Object.keys(payload).sort().join(',') !== 'id,kind,updatedAt,v' ||
      payload['v'] !== 1 ||
      payload['kind'] !== 'conversations' ||
      typeof payload['id'] !== 'string' ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(payload['id']) ||
      typeof payload['updatedAt'] !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(payload['updatedAt']) ||
      !Number.isFinite(Date.parse(payload['updatedAt'])) ||
      new Date(Date.parse(payload['updatedAt'])).toISOString().slice(0, 19) !==
        payload['updatedAt'].slice(0, 19)
    ) {
      throw new Error();
    }
  } catch {
    throw new ValidationError('Invalid conversation cursor');
  }
}

function rejectUnknown(params: URLSearchParams, supported: ReadonlySet<string>): void {
  for (const key of params.keys()) {
    if (!supported.has(key))
      throw new ValidationError(`Unsupported history query parameter '${key}'`);
  }
}

export function normalizeConversationPagination(params: URLSearchParams): URLSearchParams {
  rejectUnknown(params, new Set(['limit', 'cursor']));
  const limit = positiveInteger(single(params, 'limit'), 'limit', 100);
  const cursor = single(params, 'cursor');
  if (cursor !== undefined) validateCursor(cursor);
  const normalized = new URLSearchParams();
  if (limit !== undefined) normalized.set('limit', String(limit));
  if (cursor !== undefined) normalized.set('cursor', cursor);
  return normalized;
}

export function normalizeMessagePagination(params: URLSearchParams): URLSearchParams {
  rejectUnknown(params, new Set(['latest', 'limit', 'beforeSequence']));
  const latest = single(params, 'latest');
  const limitValue = single(params, 'limit');
  const beforeValue = single(params, 'beforeSequence');
  if (latest === undefined) {
    if (limitValue !== undefined || beforeValue !== undefined) {
      throw new ValidationError("'latest=true' is required for message pagination");
    }
    return new URLSearchParams();
  }
  if (latest !== 'true') throw new ValidationError("'latest' must be 'true'");
  const limit = positiveInteger(limitValue, 'limit', 100);
  const beforeSequence = positiveInteger(beforeValue, 'beforeSequence', 2_147_483_647);
  const normalized = new URLSearchParams({ latest: 'true' });
  if (limit !== undefined) normalized.set('limit', String(limit));
  if (beforeSequence !== undefined) normalized.set('beforeSequence', String(beforeSequence));
  return normalized;
}

export function decodeConversationId(segment: string): string {
  let id: string;
  try {
    id = decodeURIComponent(segment);
  } catch {
    throw new ValidationError('Invalid conversation identifier');
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new ValidationError('Invalid conversation identifier');
  }
  return id;
}
