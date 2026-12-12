// EMAIL SERVICE ABSTRACTION. The rest of the app only calls getMailer(cfg).send(message).
// Which provider is used is decided by MAIL_DRIVER, so changing provider never touches business code.
//   smtp    : real delivery through any SMTP provider (Brevo, Resend SMTP, Gmail app password, ...)
//   console : development; prints the email to the terminal (NOT delivered)
//   memory  : tests; keeps emails in an array
// send() resolves only if the provider accepted the message, and THROWS otherwise.
import nodemailer from "nodemailer";

export const memoryMailer = {
  driver: "memory",
  outbox: [],
  async send(msg) { this.outbox.push({ ...msg, sentAt: new Date() }); return { accepted: true }; },
  reset() { this.outbox.length = 0; },
};

function consoleMailer(cfg) {
  return {
    driver: "console",
    async send(msg) {
      if (cfg.isProd) return { accepted: false };
      console.log(`\n--- EMAIL (console driver, NOT delivered) ---\nTo: ${msg.to}\nSubject: ${msg.subject}\n\n${msg.text}\n--------------------------------------------\n`);
      return { accepted: false };
    },
  };
}

function smtpMailer(cfg) {
  const transport = nodemailer.createTransport({
    host: cfg.SMTP_HOST,
    port: cfg.SMTP_PORT,
    secure: cfg.SMTP_SECURE,
    auth: cfg.SMTP_USER ? { user: cfg.SMTP_USER, pass: cfg.SMTP_PASS } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  return {
    driver: "smtp",
    async send(msg) {
      const info = await transport.sendMail({ from: cfg.MAIL_FROM, to: msg.to, subject: msg.subject, text: msg.text, html: msg.html });
      return { accepted: info.accepted?.length > 0 };
    },
  };
}

const cache = new Map();
export function getMailer(cfg) {
  if (cfg.MAIL_DRIVER === "memory") return memoryMailer;
  const key = `${cfg.MAIL_DRIVER}:${cfg.SMTP_HOST ?? ""}`;
  if (!cache.has(key)) cache.set(key, cfg.MAIL_DRIVER === "smtp" ? smtpMailer(cfg) : consoleMailer(cfg));
  return cache.get(key);
}
