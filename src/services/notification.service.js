import fs from 'node:fs';
import nodemailer from 'nodemailer';
import webpush from 'web-push';
import { env } from '../config/env.js';
import * as Staff from '../models/staff.model.js';
import * as Guest from '../models/guest.model.js';
import { rolesFor } from '../config/permissions.js';
import { emitToRoles } from '../realtime/socket.js';
import { getSettings } from './settings.service.js';

/**
 * Outgoing notifications: email, browser push to staff, mobile push to guests.
 * Each channel switches itself off when not configured, so development works without credentials.
 * In tests, messages are collected in `outbox` instead of being sent.
 */

export const outbox = { emails: [], webPush: [], guestPush: [] };

let transporter = null;
function createSmtpTransporter(portOverride = null) {
  const port = Number(portOverride ?? env.mail.port) || 587;
  const secure = port === 465 ? true : port === 587 ? false : Boolean(env.mail.secure);
  return env.mail.host
    ? nodemailer.createTransport({
        host: env.mail.host,
        port,
        secure,
        family: 4, // avoid IPv6 connection timeouts on cloud hosts like Render
        auth: env.mail.user ? { user: env.mail.user, pass: (env.mail.password || '').replace(/^['"]|['"]$/g, '') } : undefined,
        pool: true,
        maxConnections: 2,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      })
    : nodemailer.createTransport({ jsonTransport: true });
}

function mailer() {
  if (!transporter) transporter = createSmtpTransporter();
  return transporter;
}

function parseFromHeader(fromStr) {
  const raw = String(fromStr || 'SmartStay <no-reply@smartstay.local>').trim();
  const match = raw.match(/^(.*)<([^>]+)>$/);
  if (match) return { name: match[1].replace(/^["']|["']$/g, '').trim() || 'SmartStay', email: match[2].trim() };
  return { name: 'SmartStay', email: raw };
}

async function sendViaResend({ recipients, subject, text, html, replyTo }) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.mail.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.mail.from,
      to: recipients,
      subject,
      text: text || undefined,
      html: html || undefined,
      reply_to: replyTo || undefined,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Resend HTTP ${res.status}: ${body.slice(0, 180)}`);
  }
  console.log(`[mail:resend] sent to=${recipients.join(',')} subject="${subject}"`);
  return { sent: true };
}

async function sendViaBrevo({ recipients, subject, text, html, replyTo }) {
  const sender = parseFromHeader(env.mail.from);
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': env.mail.brevoApiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sender,
      to: recipients.map((email) => ({ email })),
      subject,
      textContent: text || undefined,
      htmlContent: html || undefined,
      replyTo: replyTo ? { email: replyTo } : undefined,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Brevo HTTP ${res.status}: ${body.slice(0, 180)}`);
  }
  console.log(`[mail:brevo] sent to=${recipients.join(',')} subject="${subject}"`);
  return { sent: true };
}

export async function sendEmail({ to, subject, text, html, replyTo }) {
  const recipients = [].concat(to).filter(Boolean);
  if (!recipients.length) return { sent: false, reason: 'No recipient email address' };
  if (env.isTest) {
    outbox.emails.push({ to: recipients, subject, text, html, replyTo });
    return { sent: true };
  }

  // Prefer HTTPS email APIs when configured (never blocked by cloud SMTP firewalls like Render free tier)
  if (env.mail.resendApiKey) {
    try {
      return await sendViaResend({ recipients, subject, text, html, replyTo });
    } catch (err) {
      console.error('[mail:resend] failed:', err.message);
      return { sent: false, reason: err.message };
    }
  }
  if (env.mail.brevoApiKey) {
    try {
      return await sendViaBrevo({ recipients, subject, text, html, replyTo });
    } catch (err) {
      console.error('[mail:brevo] failed:', err.message);
      return { sent: false, reason: err.message };
    }
  }

  const mail = { from: env.mail.from, to: recipients.join(', '), subject, text, html, ...(replyTo ? { replyTo } : {}) };
  try {
    await mailer().sendMail(mail);
    if (!env.mail.host) {
      console.log(`[mail:dev] (SMTP_HOST not set) to=${recipients.join(',')} subject="${subject}"`);
      return { sent: false, reason: 'Email provider not configured (set BREVO_API_KEY, RESEND_API_KEY, or SMTP_HOST)' };
    }
    console.log(`[mail] sent to=${recipients.join(',')} subject="${subject}"`);
    return { sent: true };
  } catch (err) {
    // Retry fresh IPv4 connection; if port 587 timed out, fall back to port 465 (SMTPS)
    const fallbackPort = Number(env.mail.port) === 587 ? 465 : null;
    console.warn(`[mail] first attempt failed (${err.code || err.message}), retrying${fallbackPort ? ` on port ${fallbackPort}` : ''}...`);
    try {
      transporter?.close?.();
    } catch {
      /* ignore */
    }
    transporter = createSmtpTransporter(fallbackPort);
    try {
      await transporter.sendMail(mail);
      console.log(`[mail] sent on retry to=${recipients.join(',')} subject="${subject}"`);
      return { sent: true };
    } catch (retryErr) {
      transporter = null;
      console.error(`[mail] send failed (host=${env.mail.host || 'none'} port=${fallbackPort ?? env.mail.port}):`, retryErr.code || '', retryErr.message);
      const hint = /timeout/i.test(retryErr.message || '')
        ? 'SMTP connection timeout (Render blocks SMTP ports on free tier — set BREVO_API_KEY or RESEND_API_KEY in Render Environment)'
        : retryErr.message || 'SMTP send failed';
      return { sent: false, reason: hint };
    }
  }
}

const webPushReady = Boolean(env.vapid.publicKey && env.vapid.privateKey);
if (webPushReady) webpush.setVapidDetails(env.vapid.subject, env.vapid.publicKey, env.vapid.privateKey);

export async function webPushToRoles(roles, payload) {
  if (env.isTest) {
    outbox.webPush.push({ roles, payload });
    return;
  }
  if (!webPushReady || !roles.length) return;
  const subs = await Staff.pushSubscriptionsForRoles(roles);
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload), { TTL: 300 });
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) await Staff.deletePushSubscriptionById(sub.id);
        else console.error('[webpush] failed:', err.message);
      }
    }),
  );
}

/**
 * Notifies staff who hold a permission (or the given roles): live socket message, browser push
 * and, if asked, email to the alert recipients in hotel settings.
 */
export async function notifyStaff({ permission, roles, title, body, data = {}, email = false }) {
  const targetRoles = roles ?? rolesFor(permission);
  const payload = { title, body, data, at: new Date().toISOString() };
  emitToRoles(targetRoles, 'notification', payload);
  await webPushToRoles(targetRoles, payload);
  if (email) {
    const { alert_email_recipients: recipients } = await getSettings();
    await sendEmail({ to: recipients, subject: `[SmartStay] ${title}`, text: body });
  }
}

let firebaseMessaging = null;
let firebaseTried = false;
async function messaging() {
  if (firebaseTried) return firebaseMessaging;
  firebaseTried = true;
  if (!env.firebaseServiceAccount) return null;
  try {
    const { initializeApp, cert } = await import('firebase-admin/app');
    const { getMessaging } = await import('firebase-admin/messaging');
    const account = JSON.parse(fs.readFileSync(env.firebaseServiceAccount, 'utf8'));
    firebaseMessaging = getMessaging(initializeApp({ credential: cert(account) }, 'smartstay'));
  } catch (err) {
    console.error('[fcm] init failed:', err.message);
  }
  return firebaseMessaging;
}

/** Push to the guest app devices registered for a stay (or a guest). */
export async function pushToGuest({ stayId, guestId }, { title, body, data = {} }) {
  if (!stayId && !guestId) return;
  const devices = await Guest.pushTokens({ stayId, guestId });
  const stringData = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)]));
  if (env.isTest) {
    outbox.guestPush.push({ stayId, guestId, title, body, data: stringData, devices: devices.length });
    return;
  }
  const fcm = await messaging();
  if (!fcm || !devices.length) return;
  const res = await fcm.sendEachForMulticast({ tokens: devices.map((d) => d.push_token), notification: { title, body }, data: stringData });
  const dead = res.responses
    .map((r, i) => (!r.success && /registration-token-not-registered|invalid-argument/.test(r.error?.code || '') ? devices[i].id : null))
    .filter(Boolean);
  if (dead.length) await Guest.deleteDevicesByIds(dead);
}
