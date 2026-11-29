import type { Metadata } from "next";
import { connection } from "next/server";

import { AcceptInviteForm } from "#admin/components/auth/AcceptInviteForm";
import { ResetUnavailable } from "#admin/components/auth/ResetPasswordForm";
import { getSettings } from "@pet-adopt/core/lib/queries";
import { MIN_PASSWORD_LENGTH } from "@pet-adopt/core/server/auth";
import { isInviteTokenValid } from "@pet-adopt/core/server/invites";

// Per request, and may wait for its data: the route file `src/app/(auth)/admin/invite/page.tsx` sets `instant = false`
// (see the root layout).

export const metadata: Metadata = {
  title: "Accept invite",
  // The token is in the address: never send it to another site in a Referer header.
  referrer: "no-referrer",
};

// An admin invited this person (src/server/invites.ts): they choose their first password here.
export default async function AcceptInvitePage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  // Wait for a real request before the database and the clock (the token check reads both): `next
  // build` stops here, so a build with no database never reaches them.
  await connection();
  const [settings, { token }] = await Promise.all([getSettings(), searchParams]);
  const invite = typeof token === "string" ? await isInviteTokenValid(token) : null;

  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-6 p-4">
      {invite && typeof token === "string" ? (
        <AcceptInviteForm token={token} name={invite.name} siteName={settings.siteName} minLength={MIN_PASSWORD_LENGTH} />
      ) : (
        <ResetUnavailable title="This invite no longer works">
          Invite links work once, for 7 days. Ask the admin who invited you to send a new one.
        </ResetUnavailable>
      )}
    </div>
  );
}
