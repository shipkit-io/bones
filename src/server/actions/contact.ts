"use server";

import { siteConfig } from "@/config/site-config";
import { resend } from "@/lib/resend";
import { addContactToAudience } from "@/server/actions/subscribe";
import { resolveContactRecipient } from "@/server/services/contact-test-routing";
import { NEWSLETTER_OUTCOME, type NewsletterOutcome } from "@/server/services/newsletter";
import { contactFormSchema } from "@/types/contact";

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

// LAC-10129. Every field is anonymous visitor input landing in a mail the
// owner receives from the site's own domain, so raw markup is a phishing link.
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

export async function submitContactForm(formData: FormData) {
  try {
    // Get form data
    const data = {
      name: formData.get("name"),
      contactInfo: formData.get("contactInfo"),
      message: formData.get("message"),
      newsletter: formData.get("newsletter") === "true",
    };

    // Validate form data
    const validatedData = contactFormSchema.parse(data);

    if (!resend) {
      console.warn("Resend client not initialized - RESEND_API_KEY not set");
      return { success: false, error: "Email service not configured" };
    }

    const { to, isTest } = resolveContactRecipient(
      validatedData.contactInfo,
      siteConfig.email.support
    );
    if (isTest) {
      console.log(`[submitContactForm] Test submission detected, routing to ${to}`);
    }

    // Send email
    const result = await resend.emails.send({
      from: `Contact Form <${siteConfig.email.noreply}>`,
      to: [to],
      subject: `${isTest ? "[TEST] " : ""}New Contact Form Submission`,
      // Never reply-to a reserved sentinel domain; it would bounce.
      replyTo: isTest ? to : validatedData.contactInfo,
      html: `
                <h2>New Contact Form Submission</h2>
                <p><strong>From:</strong> ${escapeHtml(validatedData.name)}</p>
                ${validatedData.contactInfo ? `<p><strong>Contact:</strong> ${escapeHtml(validatedData.contactInfo)}</p>` : ""}
                <p><strong>Message:</strong></p>
                <p>${escapeHtml(validatedData.message).replace(/\n/g, "<br>")}</p>
                <p><strong>Newsletter:</strong> ${validatedData.newsletter ? "Yes" : "No"}</p>
            `,
    });

    // The SDK reports a refused send in `error` instead of throwing. Telling
    // the visitor "Message sent!" over it is the same lie LAC-10119 removes
    // from the opt-in, on the message itself.
    if (result.error) {
      console.error("Error sending contact form email:", result.error);
      return { success: false, error: "Failed to send message" };
    }

    // Handle newsletter subscription if requested. Skip for test senders:
    // their addresses are reserved domains that should never receive mail
    // and should not pollute the live audience. A failure never fails the
    // contact message, but it is reported so the form can say so plainly
    // instead of implying a subscription that did not happen (LAC-10119).
    let newsletter: NewsletterOutcome = NEWSLETTER_OUTCOME.none;
    if (!isTest && validatedData.newsletter && validatedData.contactInfo?.includes("@")) {
      newsletter = NEWSLETTER_OUTCOME.failed;
      try {
        const subscribed = await addContactToAudience(validatedData.contactInfo);
        if (subscribed?.success) {
          newsletter = NEWSLETTER_OUTCOME.subscribed;
        } else {
          console.error("Error subscribing to newsletter:", subscribed?.error);
        }
      } catch (error) {
        console.error("Error subscribing to newsletter:", error);
      }
    }

    return {
      success: true,
      data: result,
      newsletter,
    };
  } catch (error) {
    console.error("Error submitting contact form:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to send message",
    };
  }
}
