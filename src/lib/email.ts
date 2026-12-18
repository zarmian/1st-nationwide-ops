/**
 * Email — invoices, statements, payslips, reminders, the daily client report,
 * the daily check, client sign-in links and the office digests all send
 * through here. Two ways to send, the first that's set up wins:
 *
 *  1. The company's own mailbox (SMTP) — the owner's choice, Dec 2026: the
 *     cPanel mailbox reports@1stnationwidesecurity.co.uk. Mail goes out from
 *     the domain's own mail server, which its DNS already vouches for.
 *       SMTP_HOST  — the outgoing server, e.g. mail.1stnationwidesecurity.co.uk
 *       SMTP_PORT  — 465 (SSL from the start; the default) or 587 (STARTTLS)
 *       SMTP_SECURE — optional "true" / "false": SSL from the start or not,
 *                    for a server that uses SSL on another port. Default: SSL
 *                    on 465 only.
 *       SMTP_USER  — the mailbox's address (its login)
 *       SMTP_PASS  — the mailbox's password. A secret: Vercel only, never
 *                    logged or shown.
 *  2. Resend (https://resend.com) — RESEND_API_KEY, with EMAIL_FROM on a
 *     domain verified there.
 *
 * EMAIL_FROM — who the email is from, e.g.
 *   "1st Nationwide Security <reports@1stnationwidesecurity.co.uk>". With the
 *   mailbox it defaults to the mailbox's own address (most mail servers only
 *   send as the mailbox they're signed in to).
 *
 * With neither set, isEmailConfigured() is false and sendEmail() returns a
 * clear "not set up" error rather than throwing — mirrors lib/sms.ts and
 * lib/whatsapp.ts. Errors never carry the password or the email's contents.
 * Keep the exported surface small so callers don't depend on how it's sent.
 */
import nodemailer, { type Transporter } from "nodemailer";

const RESEND_ENDPOINT = "https://api.resend.com/emails";

export type EmailAttachment = {
  filename: string;
  /** Raw bytes — base64-encoded before sending. */
  content: Buffer;
};

export type SendEmailInput = {
  to: string | string[];
  subject: string;
  /** HTML body. */
  html: string;
  /** Optional plain-text fallback. */
  text?: string;
  replyTo?: string;
  attachments?: EmailAttachment[];
};

export type SendEmailResult =
  | { ok: true; id: string }
  | { ok: false; error: string };

/** How email is sent: the company's mailbox, Resend, or not at all yet. */
export function emailMethod(): "mailbox" | "resend" | null {
  if (process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS) return "mailbox";
  if (process.env.RESEND_API_KEY) return "resend";
  return null;
}

export function isEmailConfigured(): boolean {
  return emailMethod() !== null;
}

/** The address email goes out from, for people ("reports@…"); null when email isn't set up. */
export function emailSender(): string | null {
  const method = emailMethod();
  if (!method) return null;
  return fromAddress(method);
}

function fromAddress(method: "mailbox" | "resend"): string {
  const from = process.env.EMAIL_FROM?.trim();
  if (from) return from;
  return method === "mailbox"
    ? `1st Nationwide Security <${process.env.SMTP_USER!.trim()}>`
    : // Resend's shared test sender works before the domain is verified (to
      // the Resend account's own address only), so nothing crashes.
      "1st Nationwide Ops <onboarding@resend.dev>";
}

export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const method = emailMethod();
  if (!method) return { ok: false, error: "Email isn't set up yet." };
  return method === "mailbox" ? sendThroughMailbox(input) : sendThroughResend(input);
}

// ── The company's mailbox (SMTP) ──────────────────────────────────────────

let cached: { key: string; transport: Transporter } | null = null;

function mailbox(): Transporter {
  const host = process.env.SMTP_HOST!.trim();
  const port = Number(process.env.SMTP_PORT?.trim() || 465);
  const user = process.env.SMTP_USER!.trim();
  const flag = process.env.SMTP_SECURE?.trim().toLowerCase();
  const secure = flag === "true" ? true : flag === "false" ? false : port === 465;
  const key = `${host}:${port}:${user}:${secure}`;
  if (cached?.key === key) return cached.transport;
  const transport = nodemailer.createTransport({
    host,
    port,
    // Encrypted from the start (465), or it must switch to encryption
    // (STARTTLS) before signing in — the password is never sent plain.
    secure,
    requireTLS: !secure,
    auth: { user, pass: process.env.SMTP_PASS! },
    // Within a serverless function's time.
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  cached = { key, transport };
  return transport;
}

async function sendThroughMailbox(input: SendEmailInput): Promise<SendEmailResult> {
  try {
    const info = await mailbox().sendMail({
      from: fromAddress("mailbox"),
      to: Array.isArray(input.to) ? input.to : [input.to],
      subject: input.subject,
      html: input.html,
      ...(input.text ? { text: input.text } : {}),
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      ...(input.attachments?.length
        ? { attachments: input.attachments.map((a) => ({ filename: a.filename, content: a.content })) }
        : {}),
    });
    if (!(info.accepted ?? []).length && (info.rejected ?? []).length) {
      return { ok: false, error: "The mail server wouldn't send to that address." };
    }
    return { ok: true, id: String(info.messageId || "sent") };
  } catch (e) {
    return { ok: false, error: mailboxError(e) };
  }
}

/** A mail-server failure in words — never the password, never the email. */
export function mailboxError(e: unknown): string {
  const err = e as { code?: string; responseCode?: number; response?: string; message?: string };
  switch (err?.code) {
    case "EAUTH":
      return "The mail server didn't accept the mailbox's sign-in — check SMTP_USER and SMTP_PASS in Vercel.";
    case "ECONNECTION":
    case "ETIMEDOUT":
    case "ESOCKET":
    case "EDNS":
      return `Couldn't reach the mail server (${err.code}) — check SMTP_HOST and SMTP_PORT in Vercel.`;
    case "ETLS":
      return "The mail server's secure connection failed — check SMTP_PORT (465 or 587).";
    case "EENVELOPE":
      return "The mail server refused the sender or an address.";
    default: {
      const said = typeof err?.response === "string" ? err.response.slice(0, 160) : null;
      return `The mail server refused it${err?.responseCode ? ` (${err.responseCode})` : ""}${said ? `: ${said}` : ""}.`;
    }
  }
}

// ── Resend ────────────────────────────────────────────────────────────────

async function sendThroughResend(input: SendEmailInput): Promise<SendEmailResult> {
  const key = process.env.RESEND_API_KEY!;
  const body: Record<string, unknown> = {
    from: fromAddress("resend"),
    to: Array.isArray(input.to) ? input.to : [input.to],
    subject: input.subject,
    html: input.html,
  };
  if (input.text) body.text = input.text;
  if (input.replyTo) body.reply_to = input.replyTo;
  if (input.attachments?.length) {
    body.attachments = input.attachments.map((a) => ({
      filename: a.filename,
      content: a.content.toString("base64"),
    }));
  }

  let res: Response;
  try {
    res = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch (e: any) {
    return { ok: false, error: `Network: ${e?.message ?? "fetch failed"}` };
  }

  const json: any = await res.json().catch(() => null);
  if (!res.ok) {
    const meta =
      json?.message ?? json?.error?.message ?? `${res.status} ${res.statusText}`;
    return { ok: false, error: `Resend: ${meta}` };
  }
  const id = json?.id;
  if (!id) return { ok: false, error: "Resend: unexpected response shape" };
  return { ok: true, id: String(id) };
}
