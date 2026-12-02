import { createTransport } from 'nodemailer';
import type { IdentityConfig } from './config.js';

export type DeliverEmail = (message: {
  readonly kind: 'verification' | 'password-reset';
  readonly to: string;
  readonly url: string;
}) => Promise<void>;

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
  );
}

export function emailContent(message: Parameters<DeliverEmail>[0]) {
  const verification = message.kind === 'verification';
  const subject = verification ? 'Verify your OICUNT account' : 'Reset your OICUNT password';
  const heading = verification ? 'Verify your email address' : 'Reset your password';
  const intro = verification
    ? 'Confirm your email address to finish setting up your OICUNT account.'
    : 'We received a request to reset your OICUNT password.';
  const button = verification ? 'Verify email' : 'Reset password';
  const note = verification
    ? 'If you did not create an account, you can ignore this email.'
    : 'If you did not request a password reset, you can ignore this email. Your password will stay the same.';
  const url = escapeHtml(message.url);
  return {
    subject,
    text: `${heading}\n\n${intro}\n\n${button}: ${message.url}\n\n${note}\n\nOICUNT Accounts`,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${subject}</title></head><body style="margin:0;padding:0;background:#f5f5f4;color:#171719;font-family:Arial,Helvetica,sans-serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f4"><tr><td align="center" style="padding:32px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #e4e4e7;border-radius:12px"><tr><td style="padding:32px 28px"><p style="margin:0 0 32px;font-size:15px;font-weight:700;letter-spacing:.04em">OICUNT <span style="color:#666">Accounts</span></p><h1 style="margin:0 0 16px;font-size:26px;line-height:1.2">${heading}</h1><p style="margin:0 0 28px;font-size:16px;line-height:1.6">${intro}</p><p style="margin:0 0 28px"><a href="${url}" style="display:inline-block;background:#171719;color:#fff;text-decoration:none;font-size:15px;font-weight:700;padding:14px 22px;border-radius:8px">${button}</a></p><p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#52525b">If the button does not work, copy this link into your browser:</p><p style="margin:0 0 28px;font-size:13px;line-height:1.5;overflow-wrap:anywhere;word-break:break-word"><a href="${url}" style="color:#244b89">${url}</a></p><p style="margin:0;border-top:1px solid #e4e4e7;padding-top:20px;font-size:13px;line-height:1.5;color:#52525b">${note}</p></td></tr></table><p style="max-width:560px;margin:16px 0 0;font-size:12px;color:#666">One account across OICUNT applications</p></td></tr></table></body></html>`,
  };
}

export function createEmailDelivery(config: IdentityConfig): DeliverEmail | undefined {
  const email = config.email;
  if (!email) return undefined;
  if ('smtp' in email) {
    const { host, port, secure, user, password, fromName } = email.smtp;
    const transport = createTransport({
      host,
      port,
      secure,
      requireTLS: true,
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2', servername: host },
      auth: { user, pass: password },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      logger: false,
      debug: false,
    });
    return async (message) => {
      try {
        const info = await transport.sendMail({
          from: { name: fromName, address: user },
          to: message.to,
          ...emailContent(message),
        });
        if (
          info.accepted.some((recipient) => recipient.toLowerCase() === message.to.toLowerCase()) &&
          info.rejected.length === 0
        )
          return;
      } catch {
        // SMTP errors may contain credentials, addresses or action links.
      }
      throw new Error('Identity email delivery failed');
    };
  }
  return async (message) => {
    try {
      const content = emailContent(message);
      const response = await fetch(email.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(4500),
        headers: {
          Authorization: `Bearer ${email.secret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(
          email.from ? { from: email.from, to: [message.to], ...content } : message,
        ),
      });
      await response.body?.cancel();
      if (response.ok) return;
    } catch {
      // The relay can put request details in its exceptions.
    }
    throw new Error('Identity email delivery failed');
  };
}
