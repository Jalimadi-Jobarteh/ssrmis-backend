import { afterEach, describe, expect, it, vi } from "vitest";
import { getMailer, memoryMailer } from "../src/services/mail/index.js";

const config = {
  MAIL_DRIVER: "brevo",
  BREVO_API_KEY: "test-api-key",
  BREVO_SENDER_EMAIL: "verified@example.com",
  BREVO_SENDER_NAME: "SSRMIS - University of The Gambia",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Brevo mail driver", () => {
  it("sends the correct email payload through the Brevo API", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
    });

    vi.stubGlobal("fetch", fetchMock);

    const mailer = getMailer(config);

    const result = await mailer.send({
      to: "student@example.com",
      subject: "Verify your email",
      text: "Please verify your account.",
      html: "<p>Please verify your account.</p>",
    });

    expect(result).toEqual({ accepted: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, options] = fetchMock.mock.calls[0];

    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(options.method).toBe("POST");
    expect(options.headers["api-key"]).toBe("test-api-key");

    expect(JSON.parse(options.body)).toEqual({
      sender: {
        name: "SSRMIS - University of The Gambia",
        email: "verified@example.com",
      },
      to: [{ email: "student@example.com" }],
      subject: "Verify your email",
      textContent: "Please verify your account.",
      htmlContent: "<p>Please verify your account.</p>",
    });
  });

  it("throws an error when Brevo rejects the request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
      }),
    );

    const mailer = getMailer(config);

    await expect(
      mailer.send({
        to: "student@example.com",
        subject: "Test",
        text: "Test message",
      }),
    ).rejects.toThrow("Brevo API request failed with status 401");
  });

  it("preserves the memory mailer used by existing tests", async () => {
    memoryMailer.reset();

    await memoryMailer.send({
      to: "student@example.com",
      subject: "Memory test",
      text: "Test message",
    });

    expect(memoryMailer.outbox).toHaveLength(1);
    expect(memoryMailer.outbox[0].subject).toBe("Memory test");

    memoryMailer.reset();
  });
});
