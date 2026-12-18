import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.fn();
const createTransport = vi.fn((_opts: unknown) => ({ sendMail }));
vi.mock("nodemailer", () => ({ default: { createTransport: (o: unknown) => createTransport(o) } }));

const KEYS = ["SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASS", "EMAIL_FROM", "RESEND_API_KEY"] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  sendMail.mockReset();
  createTransport.mockClear();
  vi.resetModules();
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

// A made-up mailbox.
const mailboxEnv = () => {
  process.env.SMTP_HOST = "mail.example-security.co.uk";
  process.env.SMTP_USER = "reports@example-security.co.uk";
  process.env.SMTP_PASS = "not-a-real-password";
};

describe("which way email goes", () => {
  it("isn't set up with nothing, uses the mailbox when it's set, else Resend", async () => {
    let m = await import("./email");
    expect(m.emailMethod()).toBeNull();
    expect(m.isEmailConfigured()).toBe(false);
    expect(await m.sendEmail({ to: "a@example.com", subject: "s", html: "h" })).toEqual({ ok: false, error: "Email isn't set up yet." });

    process.env.RESEND_API_KEY = "re_test";
    m = await import("./email");
    expect(m.emailMethod()).toBe("resend");

    mailboxEnv();
    expect(m.emailMethod()).toBe("mailbox");
    expect(m.emailSender()).toBe("1st Nationwide Security <reports@example-security.co.uk>");
    process.env.EMAIL_FROM = "Ops <reports@example-security.co.uk>";
    expect(m.emailSender()).toBe("Ops <reports@example-security.co.uk>");
  });

  it("needs the password too before it uses the mailbox", async () => {
    mailboxEnv();
    delete process.env.SMTP_PASS;
    const m = await import("./email");
    expect(m.emailMethod()).toBeNull();
  });
});

describe("sending through the mailbox", () => {
  it("signs in over SSL on 465 and sends the email with its attachment", async () => {
    mailboxEnv();
    sendMail.mockResolvedValue({ messageId: "<1@example>", accepted: ["client@example.com"], rejected: [] });
    const m = await import("./email");
    const res = await m.sendEmail({
      to: ["client@example.com"],
      subject: "Daily report",
      html: "<p>Hi</p>",
      text: "Hi",
      replyTo: "office@example-security.co.uk",
      attachments: [{ filename: "report.pdf", content: Buffer.from("PDF") }],
    });
    expect(res).toEqual({ ok: true, id: "<1@example>" });
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "mail.example-security.co.uk",
        port: 465,
        secure: true,
        requireTLS: false,
        auth: { user: "reports@example-security.co.uk", pass: "not-a-real-password" },
      }),
    );
    expect(sendMail).toHaveBeenCalledWith({
      from: "1st Nationwide Security <reports@example-security.co.uk>",
      to: ["client@example.com"],
      subject: "Daily report",
      html: "<p>Hi</p>",
      text: "Hi",
      replyTo: "office@example-security.co.uk",
      attachments: [{ filename: "report.pdf", content: Buffer.from("PDF") }],
    });
  });

  it("on port 587 it must switch to encryption before signing in", async () => {
    mailboxEnv();
    process.env.SMTP_PORT = "587";
    sendMail.mockResolvedValue({ messageId: "x", accepted: ["a@example.com"], rejected: [] });
    const m = await import("./email");
    await m.sendEmail({ to: "a@example.com", subject: "s", html: "h" });
    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ port: 587, secure: false, requireTLS: true }));
  });

  it("can use SSL on another port when told to", async () => {
    mailboxEnv();
    process.env.SMTP_PORT = "2465";
    process.env.SMTP_SECURE = "true";
    sendMail.mockResolvedValue({ messageId: "x", accepted: ["a@example.com"], rejected: [] });
    const m = await import("./email");
    await m.sendEmail({ to: "a@example.com", subject: "s", html: "h" });
    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ port: 2465, secure: true, requireTLS: false }));
  });

  it("says why it failed, without the password", async () => {
    mailboxEnv();
    sendMail.mockRejectedValue(Object.assign(new Error("Invalid login: 535 Incorrect authentication data"), { code: "EAUTH", responseCode: 535 }));
    const m = await import("./email");
    const res = await m.sendEmail({ to: "a@example.com", subject: "s", html: "h" });
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error).toMatch(/didn't accept the mailbox's sign-in/);
    expect(JSON.stringify(res)).not.toContain("not-a-real-password");
    expect(m.mailboxError({ code: "ETIMEDOUT" })).toMatch(/Couldn't reach the mail server \(ETIMEDOUT\)/);
    expect(m.mailboxError({ responseCode: 550, response: "550 Mailbox unavailable" })).toBe("The mail server refused it (550): 550 Mailbox unavailable.");
  });

  it("reports an address the server wouldn't take", async () => {
    mailboxEnv();
    sendMail.mockResolvedValue({ messageId: "x", accepted: [], rejected: ["nobody@example.com"] });
    const m = await import("./email");
    expect(await m.sendEmail({ to: "nobody@example.com", subject: "s", html: "h" })).toEqual({
      ok: false,
      error: "The mail server wouldn't send to that address.",
    });
  });
});
