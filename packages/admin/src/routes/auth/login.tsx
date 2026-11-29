import { LoginForm } from "#admin/components/auth/LoginForm";
import { ProviderSignIn } from "#admin/components/auth/ProviderSignIn";
import { errorCode, providerSignInError } from "#admin/lib/auth-provider-errors";
import { demoResetEvery, isDemo } from "@pet-adopt/core/lib/demo";
import { listEnabledProviders } from "@pet-adopt/core/server/auth-providers";
import { safeRedirectPath } from "@pet-adopt/core/lib/links";
import { getSettings } from "@pet-adopt/core/lib/queries";
import { redirect as goTo } from "next/navigation";
import { connection } from "next/server";

import { getSessionUser } from "@pet-adopt/core/server/session";
import { DELETION_GRACE_DAYS } from "@pet-adopt/core/server/users";
import { hasAccounts } from "@pet-adopt/core/server/setup";
import { logError } from "@pet-adopt/core/server/result";

import { DemoSignIn } from "#admin/components/auth/DemoSignIn";

// Per request, and may wait for its data: the route file `src/app/(auth)/admin/login/page.tsx` sets `instant = false`
// (see the root layout).

export default async function AdminLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect?: string | string[]; error?: string | string[]; closed?: string | string[] }>;
}) {
  // Wait for a real request before the database (the session lookup does too; this keeps the page
  // safe if that order ever changes).
  await connection();
  // Someone who is already signed in has nothing to do here.
  if (await getSessionUser()) goTo(safeRedirectPath((await searchParams).redirect));
  // The public demo (src/lib/demo.ts): one button that opens the admin as the shared demo account,
  // instead of the password form and the providers (both are refused there).
  if (isDemo()) {
    const { redirect } = await searchParams;
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-4 p-4">
        <DemoSignIn redirectTo={safeRedirectPath(redirect)} resetEvery={demoResetEvery()} />
      </div>
    );
  }
  // A new site has no accounts: the first one is made with the setup link (src/server/setup.ts).
  // If that cannot be read, show the form: signing in then reports the problem.
  const accounts = await hasAccounts().catch((failure: unknown) => {
    logError(failure, "sign-in page: could not count accounts");
    return true;
  });
  if (!accounts) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-4 p-4">
        <section className="w-full max-w-lg rounded-lg border p-6">
          <h1 className="text-lg font-semibold">This site is not set up yet</h1>
          <p className="mt-2 text-sm">
            There are no accounts yet. Whoever deployed it creates the first one with the setup link printed in the server’s log (it starts with{" "}
            <code className="break-all">/setup?key=</code>).
          </p>
        </section>
      </div>
    );
  }
  // Providers are extra: if they cannot be read, the password form still works.
  const [settings, { redirect, error, closed }, providers] = await Promise.all([
    getSettings(),
    searchParams,
    listEnabledProviders().catch((failure: unknown) => {
      logError(failure, "sign-in page: could not read sign-in providers");
      return [];
    }),
  ]);
  // A sign-in provider that came back with an error (Better Auth adds ?error=<code>).
  const code = errorCode(error);
  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-4 p-4">
      {closed === "1" ? (
        // After "Delete my account" (src/server/users.ts, requestOwnDeletion).
        <p role="status" className="w-full max-w-lg rounded-md border p-3 text-sm">
          Your account is closed and will be deleted in {DELETION_GRACE_DAYS} days. To keep it, ask an admin to restore it before then.
        </p>
      ) : null}
      <LoginForm settings={settings} redirectTo={safeRedirectPath(redirect)} />
      <ProviderSignIn providers={providers} redirectTo={safeRedirectPath(redirect)} error={code ? providerSignInError(code) : null} />
    </div>
  );
}
