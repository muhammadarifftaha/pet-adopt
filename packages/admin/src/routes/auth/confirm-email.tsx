import type { Metadata } from "next";
import { connection } from "next/server";

import { ConfirmEmailForm } from "#admin/components/auth/ConfirmEmailForm";
import { ResetUnavailable } from "#admin/components/auth/ResetPasswordForm";
import { emailChangeFor } from "@pet-adopt/core/server/email-change";

// Per request, and may wait for its data: the route file `src/app/(auth)/admin/confirm-email/page.tsx` sets `instant = false`
// (see the root layout).

export const metadata: Metadata = {
  // The same page confirms a first address and a change of address: the heading says which.
  title: "Confirm your email",
  // The token is in the address: never send it to another site in a Referer header.
  referrer: "no-referrer",
};

// Opened from the "Confirm your email" and "Confirm new email" messages (src/server/email-change.ts).
// Signed in or not: the link itself proves the person reads that address. Opening it changes nothing
// until Confirm.
export default async function ConfirmEmailPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  // Wait for a real request before the database and the clock (the token check compares its expiry
  // with now). searchParams alone does not count as one under Cache Components.
  await connection();
  const { token } = await searchParams;
  const change = typeof token === "string" ? await emailChangeFor(token) : null;

  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-6 p-4">
      {change && typeof token === "string" ? (
        <ConfirmEmailForm token={token} name={change.name} email={change.email} isChange={change.isChange} />
      ) : (
        <ResetUnavailable title="This link no longer works">
          Confirmation links work once, for 24 hours. For a new one, use Send confirmation link at the top of the admin, or,
          for a change of address, ask for the change again on your Account page.
        </ResetUnavailable>
      )}
    </div>
  );
}
