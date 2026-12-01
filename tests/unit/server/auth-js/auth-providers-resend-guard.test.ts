/**
 * The Auth.js magic-link provider is the third Resend transport, and the one
 * the SDK guard and the Payload guard both missed: `next-auth/providers/resend`
 * holds the API key itself and calls `fetch("https://api.resend.com/emails")`
 * inside its own `sendVerificationRequest`. A magic-link form against
 * `bun dev` therefore mailed whatever address was typed, from our verified
 * sending domain. LAC-9223, found by review of PR #549.
 *
 * These assert on the MERGED provider rather than on the config object we pass
 * in, because what we pass lands in `provider.options` and Auth.js decides at
 * request time whether our override or its own default wins. Asserting on
 * `options` alone would pass even if the merge discarded our function.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Deliberate deep import: `parseProviders` and its `merge` are Auth.js
// internals with no public entry point, and the whole question here is whether
// our override survives that exact algorithm. Reimplementing it in the test
// would prove nothing. If @auth/core moves the file this import fails loudly,
// which is the correct outcome for a test that pins an internal.
import { merge } from "../../../../node_modules/@auth/core/lib/utils/merge.js";

/** A magic-link URL of the shape Auth.js builds. */
const MAGIC_LINK =
  "https://example.com/api/auth/callback/resend?token=abc&email=someone%40real.com";
const RECIPIENT = "someone@real.com";

/**
 * Resolves the provider the way `@auth/core`'s `parseProviders` does: strip
 * `options` off the provider the factory returned, then deep-merge the user
 * config over the defaults.
 *
 * @see node_modules/@auth/core/lib/utils/providers.js
 */
const resolveProvider = (entry: unknown) => {
  const provider = typeof entry === "function" ? (entry as () => unknown)() : entry;
  const { options: userOptions, ...defaults } = provider as Record<string, unknown>;

  return merge(defaults, userOptions, {
    signinUrl: "https://example.com/api/auth/signin/resend",
    callbackUrl: "https://example.com/api/auth/callback/resend",
  }) as {
    id: string;
    apiKey?: string;
    sendVerificationRequest: (params: Record<string, unknown>) => Promise<void> | void;
  };
};

/** Loads the provider list fresh, with the guard decision taken at import. */
const loadResendProvider = async () => {
  vi.resetModules();

  vi.doMock("@/env", () => ({
    env: {
      NEXT_PUBLIC_FEATURE_DATABASE_ENABLED: true,
      RESEND_API_KEY: "re_live_key_that_must_not_be_used",
    },
  }));
  vi.doMock("@/server/auth-js/auth-providers-utils", () => ({
    availableProviderIds: ["resend"],
  }));
  vi.doMock("@/server/services/auth-service", () => ({
    AuthService: { validateCredentials: vi.fn() },
  }));

  const { providers } = await import("@/server/auth-js/auth-providers.config");
  const entry = (providers as unknown[]).map(resolveProvider).find((p) => p.id === "resend");

  if (!entry) {
    throw new Error("resend provider missing from the provider list");
  }

  return entry;
};

/**
 * Calls the provider the way Auth.js does. `provider` is the merged provider
 * itself, which is where the real implementation reads the API key from, so
 * omitting it would make the production cases throw instead of send.
 */
const requestMagicLink = (provider: {
  sendVerificationRequest: (params: Record<string, unknown>) => Promise<void> | void;
}) =>
  provider.sendVerificationRequest({
    identifier: RECIPIENT,
    url: MAGIC_LINK,
    expires: new Date(Date.now() + 86_400_000),
    provider,
    token: "abc",
    theme: {},
    request: new Request(MAGIC_LINK),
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
describe("Auth.js magic-link provider: real email outside production", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
    vi.stubGlobal("fetch", fetchSpy);
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    warnSpy.mockRestore();
    vi.resetModules();
  });

  it("sends nothing in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");

    const provider = await loadResendProvider();
    await requestMagicLink(provider);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends nothing with NODE_ENV unset", async () => {
    vi.stubEnv("NODE_ENV", "");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");

    const provider = await loadResendProvider();
    await requestMagicLink(provider);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("logs the recipient and the magic link so dev can still sign in", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");

    const provider = await loadResendProvider();
    await requestMagicLink(provider);

    const logged = warnSpy.mock.calls.flat().join(" ");
    expect(logged).toContain(RECIPIENT);
    expect(logged).toContain(MAGIC_LINK);
  });

  it("withholds the API key from the provider in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");

    const provider = await loadResendProvider();

    expect(provider.apiKey).toBe("");
  });

  it("sends for real in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");

    const provider = await loadResendProvider();
    await requestMagicLink(provider);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("https://api.resend.com/emails");
    expect(provider.apiKey).toBe("re_live_key_that_must_not_be_used");
  });

  it("sends for real in development when the override is explicitly true", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "true");

    const provider = await loadResendProvider();
    await requestMagicLink(provider);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(provider.apiKey).toBe("re_live_key_that_must_not_be_used");
  });

  it("does not treat a non-true override as permission", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "1");

    const provider = await loadResendProvider();
    await requestMagicLink(provider);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends nothing on a Vercel preview, where NODE_ENV is production (LAC-9271)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");

    const provider = await loadResendProvider();
    await requestMagicLink(provider);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("withholds the API key from the provider on a preview", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");

    const provider = await loadResendProvider();

    expect(provider.apiKey).toBe("");
  });

  it("logs the magic link on a preview, blaming VERCEL_ENV rather than NODE_ENV", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");

    const provider = await loadResendProvider();
    await requestMagicLink(provider);

    const logged = warnSpy.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain(MAGIC_LINK);
    expect(logged).toContain("VERCEL_ENV");
    expect(logged).not.toContain("NODE_ENV");
  });

  it("sends for real on a Vercel production deployment", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "");

    const provider = await loadResendProvider();
    await requestMagicLink(provider);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(provider.apiKey).toBe("re_live_key_that_must_not_be_used");
  });

  it("sends for real on a preview when the override is explicitly true", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("ALLOW_REAL_EMAIL_IN_DEV", "true");

    const provider = await loadResendProvider();
    await requestMagicLink(provider);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(provider.apiKey).toBe("re_live_key_that_must_not_be_used");
  });
});
