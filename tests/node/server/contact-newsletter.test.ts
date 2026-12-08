import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * LAC-10119. A "Stay Updated" tick on a site with no Resend audience was
 * discarded while the visitor saw "Message sent!". The contact message must
 * still go out in every case below, and the notification must still carry
 * the `Newsletter:` line, but the action now says what happened to the
 * subscription so the form can stop implying one that never happened.
 */
const send = vi.fn(async (_payload: { html: string }) => ({ data: { id: "msg_1" }, error: null }));
const create = vi.fn(async () => ({ data: { id: "contact_1" }, error: null }));
const env: Record<string, string | undefined> = {};

vi.mock("server-only", () => ({}));
vi.mock("@/env", () => ({ env }));
vi.mock("@/lib/resend", () => ({ resend: { emails: { send }, contacts: { create } } }));

const { submitContactForm } = await import("@/server/actions/contact");
const { isNewsletterConfigured } = await import("@/server/services/newsletter");

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
};
const optedIn = {
  name: "Dana Whitfield",
  contactInfo: "dana@client.co",
  message: "Do you build marketing sites for small law firms?",
  newsletter: "true",
};

const configure = (audience: string | undefined) => {
  env.RESEND_API_KEY = "re_test";
  env.RESEND_AUDIENCE_ID = audience;
};

describe("contact form newsletter opt-in (LAC-10119)", () => {
  beforeEach(() => {
    send.mockClear();
    create.mockReset();
    create.mockImplementation(async () => ({ data: { id: "contact_1" }, error: null }));
  });

  describe("isNewsletterConfigured", () => {
    it("is false with no audience id", () => {
      configure(undefined);
      expect(isNewsletterConfigured()).toBe(false);
    });

    it("is true with a key and an audience id", () => {
      configure("aud_1");
      expect(isNewsletterConfigured()).toBe(true);
    });
  });

  it("no audience: message sends, opt-in reported failed, nothing subscribed", async () => {
    configure(undefined);
    const result = await submitContactForm(form(optedIn));
    expect(result).toMatchObject({ success: true, newsletter: "failed" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].html).toContain("<strong>Newsletter:</strong> Yes");
    expect(create).not.toHaveBeenCalled();
  });

  it("audience set: contact lands in the audience and is reported subscribed", async () => {
    configure("aud_1");
    const result = await submitContactForm(form(optedIn));
    expect(result).toMatchObject({ success: true, newsletter: "subscribed" });
    expect(create).toHaveBeenCalledWith({ email: "dana@client.co", audienceId: "aud_1" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("audience set but Resend refuses the contact: reported failed, message still sent", async () => {
    configure("aud_1");
    create.mockImplementation(async () => ({
      data: null,
      error: { message: "audience not found", name: "not_found" },
    }));
    const result = await submitContactForm(form(optedIn));
    expect(result).toMatchObject({ success: true, newsletter: "failed" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("not opted in: reported none, audience untouched", async () => {
    configure("aud_1");
    const result = await submitContactForm(form({ ...optedIn, newsletter: "false" }));
    expect(result).toMatchObject({ success: true, newsletter: "none" });
    expect(create).not.toHaveBeenCalled();
    expect(send.mock.calls[0]?.[0].html).toContain("<strong>Newsletter:</strong> No");
  });

  it("a refused send is a failure, not 'Message sent!'", async () => {
    configure("aud_1");
    send.mockImplementationOnce(async () => ({
      data: null,
      error: { message: "domain not verified", name: "validation_error" },
    }));
    const result = await submitContactForm(form(optedIn));
    expect(result.success).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });
});
