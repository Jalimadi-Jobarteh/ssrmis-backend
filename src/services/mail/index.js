// EMAIL SERVICE ABSTRACTION.
// The rest of the app only calls getMailer(cfg).send(message).
//
// Drivers:
//   smtp    : traditional SMTP delivery
//   brevo   : Brevo transactional email API over HTTPS
//   console : development; prints email to terminal
//   memory  : tests; stores emails in memory

import nodemailer from "nodemailer";

export const memoryMailer = {
  driver: "memory",
  outbox: [],
  async send(msg) {
    this.outbox.push({ ...msg, sentAt: new Date() });
    return { accepted: true };
  },
  reset() {
    this.outbox.length = 0;
  },
};

function consoleMailer(cfg) {
  return {
    driver: "console",
    async send(msg) {
      if (cfg.isProd) return { accepted: false };

      console.log(
        `\n--- EMAIL (console driver, NOT delivered) ---\nTo: ${msg.to}\nSubject: ${msg.subject}\n\n${msg.text}\n--------------------------------------------\n`,
      );

      return { accepted: false };
    },
  };
}

function smtpMailer(cfg) {
  const transport = nodemailer.createTransport({
    host: cfg.SMTP_HOST,
    port: cfg.SMTP_PORT,
    secure: cfg.SMTP_SECURE,
    auth: cfg.SMTP_USER
      ? { user: cfg.SMTP_USER, pass: cfg.SMTP_PASS }
      : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });

  return {
    driver: "smtp",
    async send(msg) {
      const info = await transport.sendMail({
        from: cfg.MAIL_FROM,
        to: msg.to,
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
      });

      return { accepted: info.accepted?.length > 0 };
    },
  };
}

function brevoMailer(cfg) {
  return {
    driver: "brevo",

    async send(msg) {
      const response = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "api-key": cfg.BREVO_API_KEY,
        },
        body: JSON.stringify({
          sender: {
            name: cfg.BREVO_SENDER_NAME,
            email: cfg.BREVO_SENDER_EMAIL,
          },
          to: [{ email: msg.to }],
          subject: msg.subject,
          textContent: msg.text,
          htmlContent: msg.html,
        }),
      });

      if (!response.ok) {
        throw new Error(
          `Brevo API request failed with status ${response.status}`,
        );
      }

      return { accepted: true };
    },
  };
}

const cache = new Map();

export function getMailer(cfg) {
  if (cfg.MAIL_DRIVER === "memory") return memoryMailer;

  const key = [
    cfg.MAIL_DRIVER,
    cfg.SMTP_HOST ?? "",
    cfg.BREVO_SENDER_EMAIL ?? "",
  ].join(":");

  if (!cache.has(key)) {
    let mailer;

    if (cfg.MAIL_DRIVER === "smtp") {
      mailer = smtpMailer(cfg);
    } else if (cfg.MAIL_DRIVER === "brevo") {
      mailer = brevoMailer(cfg);
    } else {
      mailer = consoleMailer(cfg);
    }

    cache.set(key, mailer);
  }

  return cache.get(key);
}
