import type { IdentityConfig } from './config.js';

export type DeliverEmail = (message: {
  readonly kind: 'verification' | 'password-reset';
  readonly to: string;
  readonly url: string;
}) => Promise<void>;

export function createEmailDelivery(config: IdentityConfig): DeliverEmail | undefined {
  const email = config.email;
  if (!email) return undefined;
  return async (message) => {
    try {
      const response = await fetch(email.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(4500),
        headers: {
          Authorization: `Bearer ${email.secret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(message),
      });
      await response.body?.cancel();
      if (response.ok) return;
    } catch {
      // The transport can put request details in its exceptions.
    }
    throw new Error('Identity email delivery failed');
  };
}
