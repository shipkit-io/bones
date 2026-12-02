"use server";

import { z } from "zod";
import { createServerAction } from "zsa";
import { BASE_URL } from "@/config/base-url";
import { STATUS_CODES } from "@/config/status-codes";
import { env } from "@/env";
import { isBetterAuthActive } from "@/lib/auth/auth-strategy";
import { resend } from "@/lib/resend";
import { forgotPasswordSchema, resetPasswordSchema, signInActionSchema } from "@/lib/schemas/auth";
import { asErrorRecord, getErrorMessage } from "@/lib/utils/error-shape";
import type { ActionState } from "@/lib/utils/validated-action";
import { betterAuthCredentials } from "@/server/better-auth/facade";
import { AuthService } from "@/server/services/auth-service";
import type { UserRole } from "@/types/user";

export interface AuthOptions {
  redirectTo?: string;
  redirect?: boolean;
  protect?: boolean;
  role?: UserRole;
  nextUrl?: string;
  errorCode?: string;
  email?: string;
}

export const signInWithOAuthAction = async ({
  providerId,
  options,
}: {
  providerId: string;
  options?: AuthOptions;
}) => {
  return await AuthService.signInWithOAuth(providerId, options);
};

export const signInAction = createServerAction()
  .input(signInActionSchema)
  .handler(async ({ input }) => {
    if (isBetterAuthActive()) {
      await betterAuthCredentials.signIn({
        email: input.email,
        password: input.password,
        redirect: input.redirect ?? true,
        redirectTo: input.redirectTo,
      });
      return null;
    }
    await AuthService.signInWithCredentials({
      email: input.email,
      password: input.password,
      redirect: input.redirect,
      redirectTo: input.redirectTo,
    });
    return null;
  });

// FormData can only carry strings, so the sign-up form posts redirect as "false".
// Accept the string forms; a plain z.boolean() rejected every sign-up as
// "Invalid form data".
const formBoolean = z.preprocess(
  (value) => (value === "true" ? true : value === "false" ? false : value),
  z.boolean()
);

const CredentialsSchema = z.object({
  email: z.string().email(),
  password: z.string().min(4),
  redirect: formBoolean.optional(),
  redirectTo: z.string().optional(),
});

type SignInCredentialsInput = z.infer<typeof CredentialsSchema>;

export const signInWithCredentialsAction = async (input: SignInCredentialsInput) => {
  // Validate input using the schema (optional but good practice)
  const parsed = CredentialsSchema.safeParse(input);
  if (!parsed.success) {
    console.error("Invalid input to signInWithCredentialsAction:", parsed.error);
    return { ok: false, error: "Invalid input data" };
  }

  const { email, password, redirect, redirectTo } = parsed.data;

  if (isBetterAuthActive()) {
    // Redirects throw past this action on purpose; only the non-redirect
    // result needs the same `{ ok, url | error }` shape as the Auth.js path.
    return betterAuthCredentials.signIn({
      email,
      password,
      redirect: redirect ?? false,
      redirectTo,
    });
  }

  try {
    const result = await AuthService.signInWithCredentials({
      email,
      password,
      redirect: redirect ?? false, // Use provided redirect, default to false
      redirectTo,
    });

    if (!result.ok) {
      return { ok: false, error: result.error ?? "Unknown sign-in error" };
    }

    return { ok: true, url: result.url };
  } catch (error) {
    const caught = asErrorRecord(error);
    const message = getErrorMessage(error);

    // Check if it's an AuthError from next-auth
    if (caught?.type === "CredentialsSignin" || caught?.code === "CredentialsSignin") {
      return { ok: false, error: STATUS_CODES.CREDENTIALS.message };
    }

    // Known credential errors don't need extra logging
    if (message === STATUS_CODES.CREDENTIALS.message) {
      return { ok: false, error: message };
    }

    console.error("Error in signInWithCredentialsAction:", error);
    return { ok: false, error: message ?? "Sign in failed" };
  }
};

export const signUpWithCredentialsAction = async (_prevState: ActionState, formData: FormData) => {
  const parsed = CredentialsSchema.safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { ok: false, error: "Invalid form data" };
  }
  if (isBetterAuthActive()) {
    // Better Auth hashes the password, creates the rows and sets the session
    // cookie; verification email (when Resend is configured) is sent by its config.
    return betterAuthCredentials.signUp(parsed.data);
  }
  try {
    const result = await AuthService.signUpWithCredentials(parsed.data);

    if (!result.ok || !result.user) {
      return { ok: false, error: result.error ?? "Sign up failed" };
    }

    // Send verification email (moved from auth service for clarity)
    try {
      if (!resend) {
        console.warn("Resend client not initialized - skipping verification email");
      } else {
        const RESEND_FROM_EMAIL = env.RESEND_FROM_EMAIL ?? "noreply@example.com";
        await resend.emails.send({
          from: RESEND_FROM_EMAIL,
          to: parsed.data.email,
          subject: "Welcome to Our App - Verify Your Email",
          html: `
							<p>Welcome! Your account has been created.</p>
							<p>You can now sign in and start using the app:</p>
							<a href="${BASE_URL}/sign-in">Sign In</a>
						`,
        });
      }
    } catch (emailError) {
      console.error("Failed to send verification email", emailError);
      // Proceed with sign-up even if email fails, but log the error
    }

    return { ok: true, user: result.user }; // Only return necessary info
  } catch (error) {
    console.error("Error in signUpWithCredentialsAction:", error);
    return { ok: false, error: getErrorMessage(error) ?? "Sign up failed" };
  }
};

export const signOutAction = async (options?: AuthOptions) => {
  return await AuthService.signOut(options);
};

export const forgotPasswordAction = createServerAction()
  .input(forgotPasswordSchema)
  .handler(async ({ input }) => {
    try {
      if (isBetterAuthActive()) {
        await betterAuthCredentials.forgotPassword(input.email);
        return { ok: true };
      }
      await AuthService.forgotPassword(input.email);
      return { ok: true };
    } catch (error) {
      console.error("Error in forgotPasswordAction:", error);
      return {
        ok: false,
        error: error instanceof Error ? error.message : STATUS_CODES.AUTH_ERROR.message,
      };
    }
  });

export const resetPasswordAction = createServerAction()
  .input(resetPasswordSchema)
  .handler(async ({ input }) => {
    try {
      if (isBetterAuthActive()) {
        await betterAuthCredentials.resetPassword(input.token, input.password);
        return { ok: true };
      }
      await AuthService.resetPassword(input.token, input.password);
      return { ok: true };
    } catch (error) {
      console.error("Error in resetPasswordAction:", error);
      return {
        ok: false,
        error: error instanceof Error ? error.message : STATUS_CODES.AUTH_ERROR.message,
      };
    }
  });
