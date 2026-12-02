import { describe, expect, it } from 'vitest';
import { normalizePublicAiError } from '../../src/interfaces/http/public-ai-error.js';

describe('public AI rate limit errors', () => {
  it('keeps daily allowance exhaustion distinct from temporary limits', () => {
    expect(normalizePublicAiError(429, { error: { code: 'DAILY_LIMITED' } })).toEqual({
      success: false,
      error: {
        code: 'DAILY_LIMITED',
        message:
          "You've reached your daily message limit. Please try again after your limit resets.",
      },
    });
    expect(normalizePublicAiError(429, { error: { code: 'RATE_LIMITED' } })).toMatchObject({
      error: { code: 'RATE_LIMITED' },
    });
    expect(
      normalizePublicAiError(429, { error: { code: 'PROVIDER_QUOTA_EXCEEDED' } }),
    ).toMatchObject({
      error: { code: 'RATE_LIMITED' },
    });
  });
});
