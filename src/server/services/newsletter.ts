import "server-only";

import { env } from "@/env";

/**
 * True when a newsletter opt-in can actually subscribe someone: a Resend key
 * and an audience id are both set.
 *
 * LAC-10119. Five live sites rendered a "Stay Updated" box with no audience
 * configured; every tick was discarded and the visitor still saw success. Ask
 * this before offering the box. `RESEND_AUDIENCE_ID` is server-only on
 * purpose, so a server component passes the answer down as a prop rather than
 * the id being mirrored into a `NEXT_PUBLIC_` var.
 */
export function isNewsletterConfigured(): boolean {
  return Boolean(env.RESEND_API_KEY && env.RESEND_AUDIENCE_ID);
}

/** What happened to a contact-form opt-in. The form reads this to decide its toast. */
export const NEWSLETTER_OUTCOME = {
  /** The visitor did not ask, or was a test sender we never subscribe. */
  none: "none",
  subscribed: "subscribed",
  /** Asked, and it did not happen. The contact message still went out. */
  failed: "failed",
} as const;

export type NewsletterOutcome = (typeof NEWSLETTER_OUTCOME)[keyof typeof NEWSLETTER_OUTCOME];
