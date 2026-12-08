import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * LAC-10119. The opt-in renders only when the server says an audience can
 * receive it, and a failed signup is told to the visitor instead of hidden
 * under "Message sent!".
 */
// Radix Checkbox measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const submitContactForm = vi.fn();
const toast = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };

vi.mock("@/server/actions/contact", () => ({ submitContactForm }));
vi.mock("sonner", () => ({ toast }));

const { ContactForm } = await import("@/components/forms/contact-form");

const fillAndSubmit = () => {
  fireEvent.change(screen.getByPlaceholderText(/name/i), { target: { value: "Dana Whitfield" } });
  fireEvent.change(screen.getByPlaceholderText(/email|phone|contact/i), {
    target: { value: "dana@client.co" },
  });
  fireEvent.change(screen.getByPlaceholderText(/message|help|how/i), {
    target: { value: "Do you build marketing sites for small law firms?" },
  });
  fireEvent.click(screen.getByRole("button", { name: /send message/i }));
};

describe("ContactForm newsletter opt-in", () => {
  beforeEach(() => {
    submitContactForm.mockReset();
    toast.success.mockReset();
    toast.warning.mockReset();
    toast.error.mockReset();
  });

  it("hides the opt-in by default", () => {
    render(<ContactForm />);
    expect(screen.queryByText("Stay Updated")).toBeNull();
  });

  it("shows the opt-in when the newsletter is configured", () => {
    render(<ContactForm newsletterEnabled />);
    expect(screen.getByText("Stay Updated")).toBeTruthy();
  });

  it("warns instead of a clean success when the signup failed", async () => {
    submitContactForm.mockResolvedValue({ success: true, newsletter: "failed" });
    render(<ContactForm newsletterEnabled />);
    fillAndSubmit();
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("plain success when the signup went through", async () => {
    submitContactForm.mockResolvedValue({ success: true, newsletter: "subscribed" });
    render(<ContactForm newsletterEnabled />);
    fillAndSubmit();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
