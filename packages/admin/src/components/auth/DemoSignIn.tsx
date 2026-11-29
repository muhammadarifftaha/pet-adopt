"use client";

import React from "react";
import { useRouter } from "next/navigation";

import { Button } from "@pet-adopt/ui/components/button";
import { Card, CardContent, CardFooter, CardHeader } from "@pet-adopt/ui/components/card";
import { callAction } from "#admin/lib/admin/call-action";
import { enterDemoAction } from "@pet-adopt/core/server/actions/demo";

/**
 * The sign-in screen of the public demo (src/lib/demo.ts): one button instead of the password form
 * and providers. The page decides it is the demo and passes the wording in; this file never reads
 * the environment.
 */
export function DemoSignIn({
  redirectTo,
  resetEvery,
}: {
  /** Already checked on the server (`safeRedirectPath`): a path on this site. */
  redirectTo: string;
  /** How often the demo starts again, as words: "every hour". */
  resetEvery: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);

  function open() {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      // callAction: a call that never arrives (network, redeploy) becomes a message, not a stuck button.
      const result = await callAction(enterDemoAction());
      // The action sets the demo cookie. /admin is another root layout, so this is a full page load
      // that sends it (the same reason the password form navigates itself).
      if (result.ok) {
        router.replace(redirectTo);
        return;
      }
      setError(result.error);
    });
  }

  return (
    <Card className="w-full max-w-lg">
      <CardHeader>
        <h1 className="text-lg font-semibold">Try the admin</h1>
        <p>This is the Pet Adopt demo. Open the admin to add pets, build pages and change the theme. No account needed.</p>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">Changes are shared with other visitors and reset {resetEvery}.</p>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </CardContent>
      <CardFooter>
        <div className="flex w-full justify-end">
          {/* aria-disabled, not disabled: focus stays on the button while it works. */}
          <Button type="button" onClick={open} aria-disabled={pending || undefined}>
            {pending ? "Opening…" : "Open the admin"}
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
}
