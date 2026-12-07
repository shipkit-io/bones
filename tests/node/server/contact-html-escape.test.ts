import { describe, expect, it, vi } from "vitest";

/**
 * LAC-10129. Visitor input goes into the owner's notification mail, sent from
 * the site's own domain. Raw markup there renders as a live phishing link.
 */
const send = vi.fn(async (_payload: { html: string }) => ({ data: { id: "msg_1" }, error: null }));

vi.mock("@/lib/resend", () => ({ resend: { emails: { send } } }));
vi.mock("@/server/actions/subscribe", () => ({ addContactToAudience: vi.fn() }));

const { submitContactForm } = await import("@/server/actions/contact");

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
};

describe("submitContactForm notification html", () => {
  it("escapes visitor markup and keeps line breaks", async () => {
    const result = await submitContactForm(
      form({
        name: `Dana <b>"Admin"</b> O'Neil`,
        contactInfo: "dana@client.co",
        message: `<a href="https://evil.example/reset">Your Resend key expired, rotate it here</a>\nThanks & bye`,
        newsletter: "false",
      })
    );
    expect(result.success).toBe(true);

    const html = send.mock.calls[0]?.[0].html ?? "";
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("<b>");
    expect(html).toContain(
      "&lt;a href=&quot;https://evil.example/reset&quot;&gt;Your Resend key expired, rotate it here&lt;/a&gt;<br>Thanks &amp; bye"
    );
    expect(html).toContain("Dana &lt;b&gt;&quot;Admin&quot;&lt;/b&gt; O&#39;Neil");
  });
});
