import { Resend } from "resend";
import { env } from "@/env";
import { applyRealEmailGuard, shouldBlockRealEmail } from "@/lib/resend-guard";

/**
 * Initialize Resend with API key if available, otherwise return null
 * This allows the application to build even if RESEND_API_KEY is not set
 *
 * Outside production this client refuses every write and logs the payload
 * instead, so neither a local `bun dev` nor a Vercel preview deployment can
 * mail a real person from our verified domain even when the key in the
 * environment is a live one. See resend-guard.ts for what that costs and why
 * the patch sits on the HTTP verbs. LAC-9223 / LAC-9271.
 *
 * This guards only callers that go through this client. Payload and the
 * Auth.js magic-link provider hold their own keys and reach Resend directly;
 * resend-guard.ts lists all three transports and where each one is closed.
 */
function createResendClient(): Resend | null {
  if (!env.RESEND_API_KEY) {
    return null;
  }

  const client = new Resend(env.RESEND_API_KEY);

  if (
    !shouldBlockRealEmail({
      nodeEnv: process.env.NODE_ENV,
      vercelEnv: process.env.VERCEL_ENV,
      allowRealEmail: process.env.ALLOW_REAL_EMAIL_IN_DEV,
    })
  ) {
    return client;
  }

  return applyRealEmailGuard(client);
}

export const resend = createResendClient();
