import { STATUS_LABELS } from "../../config/lifecycle.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function wrap(subject, paragraphsText, button) {
  const text = paragraphsText.join("\n\n") + (button ? `\n\n${button.label}: ${button.url}` : "") + "\n\n-- University of The Gambia, Student Service Requests";
  const html =
    `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:auto;color:#1f2937">` +
    `<h2 style="color:#1f1a7a">${esc(subject)}</h2>` +
    paragraphsText.map((p) => `<p>${esc(p)}</p>`).join("") +
    (button ? `<p><a href="${esc(button.url)}" style="background:#1f1a7a;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">${esc(button.label)}</a></p>` : "") +
    `<hr><small style="color:#6b7280">University of The Gambia, Student Service Requests</small></div>`;
  return { subject, text, html };
}

export function verifyEmail({ name, link, ttlHours }) {
  return wrap("Confirm your email address", [`Hello ${name},`, `Please confirm your email address to activate your account. This link works once and expires in ${ttlHours} hours.`, "If you did not create this account you can ignore this email."], { label: "Confirm my email", url: link });
}

const INTRO = {
  SUBMITTED: "We have received your request and sent it to the responsible department.",
  IN_PROGRESS: "A staff member has started working on your request.",
  MORE_INFO_NEEDED: "The department needs more information from you before it can continue.",
  APPROVED: "Good news: your request has been approved.",
  REJECTED: "Unfortunately your request has been rejected.",
};

export function requestUpdate({ name, reference, service, status, note, reopened, appUrl }) {
  const label = STATUS_LABELS[status];
  const subject = `[${reference}] ${reopened ? "Reopened" : label}: ${service}`;
  const lines = [`Hello ${name},`, reopened ? "Your completed request has been reopened by an administrator." : INTRO[status], `Reference: ${reference}`, `Service: ${service}`, `Current status: ${label}`];
  if (note) lines.push(`${status === "MORE_INFO_NEEDED" ? "What we need" : "Explanation"}: ${note}`);
  lines.push("Log in to view the full history and reply with a comment or document.");
  return wrap(subject, lines, { label: "Open my requests", url: appUrl });
}
