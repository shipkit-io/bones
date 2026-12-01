import { Resend } from "resend";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyRealEmailGuard,
  BLOCKED_RESULT_ID,
  realEmailBlockReason,
  shouldBlockRealEmail,
} from "@/lib/resend-guard";

/**
 * Regression test for LAC-9223: a local `bun dev` with a live key in `.env`
 * sent real mail from the real shipkit.io domain to whatever address was in
 * the form, and wrote real contacts into the live audience.
 *
 * The network assertions are the point. They are what notices if a future
 * Resend SDK stops routing its writes through `this.resend.post|patch|...`,
 * which is the one assumption the guard rests on.
 */

/** Not a real key; the guarded cases never reach the network with it. */
const FAKE_KEY = "re_test_0000000000000000000000000";

const sendPayload = {
  from: "Shipkit <noreply@shipkit.io>",
  to: ["someone-real@gmail.com"],
  subject: "Welcome to the Shipkit Waitlist!",
  html: "<p>50% off forever</p>",
};

describe("shouldBlockRealEmail", () => {
  it("sends in production", () => {
    expect(
      shouldBlockRealEmail({
        nodeEnv: "production",
        vercelEnv: undefined,
        allowRealEmail: undefined,
      })
    ).toBe(false);
  });

  it.each(["development", "test", undefined])("blocks when NODE_ENV is %s", (nodeEnv) => {
    expect(shouldBlockRealEmail({ nodeEnv, vercelEnv: undefined, allowRealEmail: undefined })).toBe(
      true
    );
  });

  it("allows an explicit opt-in outside production", () => {
    expect(
      shouldBlockRealEmail({
        nodeEnv: "development",
        vercelEnv: undefined,
        allowRealEmail: "true",
      })
    ).toBe(false);
    expect(
      shouldBlockRealEmail({
        nodeEnv: "development",
        vercelEnv: undefined,
        allowRealEmail: " TRUE ",
      })
    ).toBe(false);
  });

  it.each(["", "false", "1", "yes", "TRUE_ISH"])(
    "keeps blocking for the non-true value %o",
    (allowRealEmail) => {
      expect(
        shouldBlockRealEmail({ nodeEnv: "development", vercelEnv: undefined, allowRealEmail })
      ).toBe(true);
    }
  );
});

/**
 * LAC-9271. A Vercel preview build sets `NODE_ENV=production`, so the guard
 * above let every preview deployment mail real people and write real contacts
 * from an unreviewed branch. These are the asserts that fail if the
 * `VERCEL_ENV` arm is removed, and the two "sends" cases are what fails if it
 * is written too broadly (`vercelEnv !== "production"` would block a
 * self-hoster who has no VERCEL_ENV at all).
 */
describe("shouldBlockRealEmail on Vercel", () => {
  it("blocks a preview even though NODE_ENV reads production", () => {
    expect(
      shouldBlockRealEmail({
        nodeEnv: "production",
        vercelEnv: "preview",
        allowRealEmail: undefined,
      })
    ).toBe(true);
  });

  it("sends on a production deployment", () => {
    expect(
      shouldBlockRealEmail({
        nodeEnv: "production",
        vercelEnv: "production",
        allowRealEmail: undefined,
      })
    ).toBe(false);
  });

  it("sends with VERCEL_ENV unset, so self-hosting keeps NODE_ENV's answer", () => {
    expect(
      shouldBlockRealEmail({
        nodeEnv: "production",
        vercelEnv: undefined,
        allowRealEmail: undefined,
      })
    ).toBe(false);
  });

  it("sends with VERCEL_ENV empty, which is how an unset var arrives in some shells", () => {
    expect(
      shouldBlockRealEmail({ nodeEnv: "production", vercelEnv: "", allowRealEmail: undefined })
    ).toBe(false);
  });

  it("lets the override through on a preview, which is how a tester gets real mail", () => {
    expect(
      shouldBlockRealEmail({ nodeEnv: "production", vercelEnv: "preview", allowRealEmail: "true" })
    ).toBe(false);
  });

  it.each(["", "false", "1", "yes"])(
    "keeps blocking a preview for the non-true override %o",
    (allowRealEmail) => {
      expect(
        shouldBlockRealEmail({ nodeEnv: "production", vercelEnv: "preview", allowRealEmail })
      ).toBe(true);
    }
  );

  it("still blocks a preview whose NODE_ENV is also non-production", () => {
    expect(
      shouldBlockRealEmail({
        nodeEnv: "development",
        vercelEnv: "preview",
        allowRealEmail: undefined,
      })
    ).toBe(true);
  });

  it("needs no arm for VERCEL_ENV=development, which NODE_ENV already catches", () => {
    expect(
      shouldBlockRealEmail({
        nodeEnv: "development",
        vercelEnv: "development",
        allowRealEmail: undefined,
      })
    ).toBe(true);
  });
});

/**
 * The log line is the only thing a developer sees, so naming the wrong
 * variable sends them to one that looks correct: on a preview `NODE_ENV` reads
 * `production`, which is exactly what the old text blamed.
 */
describe("realEmailBlockReason", () => {
  it("names VERCEL_ENV on a preview, not NODE_ENV", () => {
    const reason = realEmailBlockReason({ nodeEnv: "production", vercelEnv: "preview" });

    expect(reason).toContain("VERCEL_ENV");
    expect(reason).toContain("preview");
    expect(reason).not.toContain("NODE_ENV");
  });

  it("names NODE_ENV off Vercel", () => {
    const reason = realEmailBlockReason({ nodeEnv: "development", vercelEnv: undefined });

    expect(reason).toContain("NODE_ENV");
    expect(reason).toContain("development");
    expect(reason).not.toContain("VERCEL_ENV");
  });

  it("says unset rather than printing undefined", () => {
    expect(realEmailBlockReason({ nodeEnv: undefined, vercelEnv: undefined })).toContain("unset");
  });
});

describe("applyRealEmailGuard", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // Explicit, because an env var left set by an earlier test is not cleared
    // for us. See the note above `the exported resend client`.
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Resolves rather than rejects, so an escaping call fails the assertion
    // below instead of failing the test with a network error.
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ id: "real-resend-id" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("blocks emails.send without touching the network", async () => {
    const client = applyRealEmailGuard(new Resend(FAKE_KEY));

    const result = await client.emails.send(sendPayload);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.error).toBeNull();
    expect(result.data?.id).toBe(BLOCKED_RESULT_ID);
  });

  it("blocks contacts.create, which is how the live audience got polluted", async () => {
    const client = applyRealEmailGuard(new Resend(FAKE_KEY));

    const result = await client.contacts.create({
      email: "someone-real@gmail.com",
      firstName: "Someone",
      audienceId: "00000000-0000-0000-0000-000000000000",
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.error).toBeNull();
    expect(result.data?.id).toBe(BLOCKED_RESULT_ID);
  });

  it("blocks the other write verbs", async () => {
    const client = applyRealEmailGuard(new Resend(FAKE_KEY));

    await client.emails.update({ id: "abc", scheduledAt: "in 1 min" });
    await client.contacts.remove({
      email: "someone-real@gmail.com",
      audienceId: "00000000-0000-0000-0000-000000000000",
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("logs the payload it refused to send", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = applyRealEmailGuard(new Resend(FAKE_KEY));

    await client.emails.send(sendPayload);

    const [message, payload] = warn.mock.calls[0] ?? [];
    expect(String(message)).toContain("ALLOW_REAL_EMAIL_IN_DEV=true");
    expect(JSON.stringify(payload)).toContain("someone-real@gmail.com");
  });

  it("leaves reads alone", async () => {
    const client = applyRealEmailGuard(new Resend(FAKE_KEY));

    await client.emails.get("abc");

    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  // Negative control: without the guard the same call does reach the network,
  // so the assertions above are testing the guard and not a broken client.
  it("an unguarded client still sends", async () => {
    const client = new Resend(FAKE_KEY);

    await client.emails.send(sendPayload);

    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/emails");
  });
});

/**
 * Why no test here calls `vi.stubEnv(name, undefined)`, and why the "unset"
 * cases pass `""` instead:
 *
 * `vi.stubEnv` writes through vitest's `import.meta.env` proxy, which has
 * `get` and `set` traps but no `deleteProperty` trap (vitest 4.1,
 * `createImportMetaEnvProxy`). A set reaches `process.env`; a delete lands on
 * the proxy's own stale target and never does. So `stubEnv(name, undefined)`
 * is a silent no-op, and `vi.unstubAllEnvs()` cannot clear a variable that did
 * not exist before the test either. Both leave the previous test's value in
 * `process.env` for the next test to read.
 *
 * That cost two wrong greens in the suite this file replaced: the NODE_ENV
 * "unset" case ran with `development` leaked from the test above it, and the
 * cases after the override test ran with ALLOW_REAL_EMAIL_IN_DEV=true still
 * set, so they asserted blocking while the override was on. LAC-9271.
 *
 * Every env-reading test therefore sets all three variables explicitly, to a
 * real string. `""` is what the predicate sees for an unset var anyway, and it
 * is also how a defined-but-empty Vercel variable arrives. The genuine
 * `undefined` cases are covered where the value is passed in as an argument
 * rather than read from `process.env`.
 */
/**
 * The guard being correct is worth nothing if `@/lib/resend` does not apply it,
 * so assert the wiring on the client every caller actually imports.
 */
describe("the exported resend client", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("refuses to send outside production", async () => {
    vi.stubEnv("RESEND_API_KEY", FAKE_KEY);
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
      );
    vi.resetModules();

    const { resend } = await import("@/lib/resend");
    if (!resend) {
      throw new Error("expected a client when RESEND_API_KEY is set");
    }
    const result = await resend.emails.send(sendPayload);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.data?.id).toBe(BLOCKED_RESULT_ID);
  });

  it("sends when the override is set", async () => {
    vi.stubEnv("RESEND_API_KEY", FAKE_KEY);
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "true");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ id: "real-resend-id" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    vi.resetModules();

    const { resend } = await import("@/lib/resend");
    if (!resend) {
      throw new Error("expected a client when RESEND_API_KEY is set");
    }
    await resend.emails.send(sendPayload);

    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("refuses on a Vercel preview, where NODE_ENV is production (LAC-9271)", async () => {
    vi.stubEnv("RESEND_API_KEY", FAKE_KEY);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
      );
    vi.resetModules();

    const { resend } = await import("@/lib/resend");
    if (!resend) {
      throw new Error("expected a client when RESEND_API_KEY is set");
    }
    const result = await resend.emails.send(sendPayload);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.data?.id).toBe(BLOCKED_RESULT_ID);
  });

  it("blames VERCEL_ENV in the log on a preview, not NODE_ENV", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("RESEND_API_KEY", FAKE_KEY);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    vi.resetModules();

    const { resend } = await import("@/lib/resend");
    if (!resend) {
      throw new Error("expected a client when RESEND_API_KEY is set");
    }
    await resend.emails.send(sendPayload);

    const logged = warnSpy.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain("VERCEL_ENV");
    expect(logged).not.toContain("NODE_ENV");
  });

  it("sends on a Vercel production deployment", async () => {
    vi.stubEnv("RESEND_API_KEY", FAKE_KEY);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ id: "real-resend-id" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    vi.resetModules();

    const { resend } = await import("@/lib/resend");
    if (!resend) {
      throw new Error("expected a client when RESEND_API_KEY is set");
    }
    await resend.emails.send(sendPayload);

    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("sends with VERCEL_ENV unset under NODE_ENV=production, so self-hosting is unchanged", async () => {
    vi.stubEnv("RESEND_API_KEY", FAKE_KEY);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ id: "real-resend-id" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    vi.resetModules();

    const { resend } = await import("@/lib/resend");
    if (!resend) {
      throw new Error("expected a client when RESEND_API_KEY is set");
    }
    await resend.emails.send(sendPayload);

    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("sends on a preview when the override is explicitly true", async () => {
    vi.stubEnv("RESEND_API_KEY", FAKE_KEY);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "true");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ id: "real-resend-id" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    vi.resetModules();

    const { resend } = await import("@/lib/resend");
    if (!resend) {
      throw new Error("expected a client when RESEND_API_KEY is set");
    }
    await resend.emails.send(sendPayload);

    expect(fetchSpy).toHaveBeenCalledOnce();
  });
});
