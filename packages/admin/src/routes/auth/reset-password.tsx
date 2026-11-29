import type { Metadata } from "next";
import { connection } from "next/server";

import {
  NewPasswordForm,
  RequestResetForm,
  ResetUnavailable,
} from "#admin/components/auth/ResetPasswordForm";
import { isDemo } from "@pet-adopt/core/lib/demo";
import { getSettings } from "@pet-adopt/core/lib/queries";
import { getEmailSender } from "@pet-adopt/core/server/email";
import { MIN_PASSWORD_LENGTH } from "@pet-adopt/core/server/auth";
import { isResetTokenValid } from "@pet-adopt/core/server/password-reset";

// Per request, and may wait for its data: the route file `src/app/(auth)/admin/reset-password/page.tsx` sets `instant = false`
// (see the root layout).

export const metadata: Metadata = {
  title: "Reset password",
  // The token is in the address: never send it to another site in a Referer header.
  referrer: "no-referrer",
};

const ASK_ADMIN = "Ask an admin of this site for a new reset link.";

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  // Wait for a real request before the database and the clock (the token check reads both): `next
  // build` stops here, so a build with no database never reaches them.
  await connection();
  const [settings, { token }] = await Promise.all([getSettings(), searchParams]);
  const canEmail = (await getEmailSender()) !== null;

  let content: React.ReactNode;
  if (token === undefined && isDemo()) {
    // The public demo: everyone opens the admin with one button and nobody signs in with a password.
    content = (
      <ResetUnavailable title="Reset your password">
        Resetting a password is turned off in the demo: every visitor shares one account, and the Sign in page opens it without a password.
      </ResetUnavailable>
    );
  } else if (token === undefined) {
    content = canEmail ? (
      <RequestResetForm siteName={settings.siteName} />
    ) : (
      <ResetUnavailable title="Reset your password">
        This site does not send email. {ASK_ADMIN} They can make one for you on the Users screen.
      </ResetUnavailable>
    );
  } else if (typeof token === "string" && (await isResetTokenValid(token))) {
    // Opened from a working reset link.
    content = <NewPasswordForm token={token} minLength={MIN_PASSWORD_LENGTH} />;
  } else {
    content = (
      <>
        <ResetUnavailable title="This link no longer works">
          Reset links work once, for one hour. {canEmail ? "Ask for a new one below." : ASK_ADMIN}
        </ResetUnavailable>
        {/* The card above holds the page's <h1>. */}
        {canEmail && <RequestResetForm siteName={settings.siteName} heading="h2" />}
      </>
    );
  }

  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-6 p-4">
      {content}
    </div>
  );
}
