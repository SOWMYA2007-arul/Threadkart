/**
 * Email delivery.
 * - SMTP configured (e.g. Mailtrap/Ethereal in dev, a real provider in prod) -> sends.
 * - No SMTP in development/test -> nothing is sent; the message is logged and kept in
 *   an in-memory outbox so you can copy verification/reset links during development
 *   and tests can assert on them.
 */
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const outbox: OutgoingMail[] = [];
export const getOutbox = (): readonly OutgoingMail[] => outbox;
export const clearOutbox = () => {
  outbox.length = 0;
};

let transporter: Transporter | null = null;
if (env.SMTP_HOST) {
  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
} else if (env.isProd) {
  throw new Error('SMTP_HOST must be configured in production');
}

export async function sendMail(mail: OutgoingMail): Promise<void> {
  if (!env.isProd) outbox.push(mail);
  if (!transporter) {
    logger.info({ to: mail.to, subject: mail.subject, text: mail.text }, 'email (not sent: SMTP not configured)');
    return;
  }
  try {
    await transporter.sendMail({ from: env.MAIL_FROM, ...mail });
  } catch (err) {
    // Email failure must not break registration/reset flows; the user can request a resend.
    logger.error({ err, to: mail.to, subject: mail.subject }, 'email delivery failed');
  }
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Simple branded template; every email carries a plain-text twin. */
export function actionEmail(opts: { to: string; subject: string; greeting: string; body: string; cta: string; url: string; footer: string }): OutgoingMail {
  const text = `${opts.greeting}\n\n${opts.body}\n\n${opts.cta}: ${opts.url}\n\n${opts.footer}\n\n- ThreadKart`;
  const html = `<!doctype html><html><body style="margin:0;background:#FAF6EF;font-family:Arial,sans-serif;color:#1C1B1A">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:12px;border:1px solid #E7DFD2">
<tr><td style="padding:28px 32px;border-bottom:4px solid #B5452B"><span style="font-size:22px;font-weight:bold;color:#1F2A5A">ThreadKart</span></td></tr>
<tr><td style="padding:28px 32px;font-size:15px;line-height:1.6">
<p>${escapeHtml(opts.greeting)}</p><p>${escapeHtml(opts.body)}</p>
<p style="margin:28px 0"><a href="${escapeHtml(opts.url)}" style="background:#1F2A5A;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold">${escapeHtml(opts.cta)}</a></p>
<p style="font-size:13px;color:#6B645B">${escapeHtml(opts.footer)}</p>
</td></tr></table></td></tr></table></body></html>`;
  return { to: opts.to, subject: opts.subject, text, html };
}
