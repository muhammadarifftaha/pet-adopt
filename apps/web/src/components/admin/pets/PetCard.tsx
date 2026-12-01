"use client";
import React from "react";
import {
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@pet-adopt/ui/components/card";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@pet-adopt/ui/components/alert-dialog";
import Image from "next/image";
import { Badge } from "@pet-adopt/ui/components/badge";
import { StatusBadge } from "../StatusBadge";
import { capitalize } from "es-toolkit";
import Link from "next/link";
import { FiEdit, FiEye, FiMapPin, FiTrash } from "react-icons/fi";
import { useViewOnly } from "@/components/admin/view-only";
import { Button, buttonVariants } from "@pet-adopt/ui/components/button";
import { callAction } from "@/lib/admin/call-action";
import { useInvalidatePets } from "@/lib/admin/pets-cache";
import { deletePetAction } from "@/server/actions/pets";
import { PetSummary } from "@/server/types";

/** How the dialog's buttons look while the delete is on its way (they carry aria-disabled, not disabled). */
const BUSY = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

export function PetCard({
  pet,
  onDeleted,
  focusAfterDelete,
}: {
  pet: PetSummary;
  /** Told after the pet is deleted (or found already deleted), to announce it: the card is about to disappear. */
  onDeleted?: (name: string, deleted: boolean) => void;
  /** Where focus goes once the pet is deleted: the card, and the button that opened the dialog, go away. */
  focusAfterDelete?: React.RefObject<HTMLElement | null>;
}) {
  // Roles that can view pets but not change them (audit) get View, and no Delete.
  const viewOnly = useViewOnly();
  const photo = pet.photos[0]?.thumbnailUrl;
  const invalidatePets = useInvalidatePets();
  const [confirming, setConfirming] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [deleting, startDeleting] = React.useTransition();
  const deleted = React.useRef(false);

  // The dialog stays open while the pet is deleted, so a refusal ("Confirm your email first") is
  // shown where the person is looking, and they can try again.
  function remove() {
    if (deleting) return;
    setError(null);
    startDeleting(async () => {
      // callAction: a call that never arrives (network, redeploy) becomes a message, not an error page.
      const result = await callAction(deletePetAction(pet.id));
      if (!result.ok) {
        setError(result.error);
        return;
      }
      deleted.current = true;
      onDeleted?.(pet.name, result.data.deleted);
      setConfirming(false);
      // The lists are cached in the browser (SWR): refetch them, and the card leaves the grid. Not
      // awaited: the dialog is closed already, nothing should wait on the refetch.
      void invalidatePets();
    });
  }

  return (
    <Card key={pet.id} className="relative mx-auto w-full pt-0">
      {/* The pet's name is right below, so the photo adds nothing for a screen reader. */}
      {photo ? (
        <Image src={photo} alt="" width={640} height={360} className="relative z-20 aspect-video w-full object-cover" />
      ) : (
        <div className="flex aspect-video w-full items-center justify-center bg-muted text-sm text-muted-foreground">No photo</div>
      )}
      <CardHeader className="relative z-40 flex-auto">
        <CardTitle className="text-lg font-semibold">{pet.name}</CardTitle>
        <CardAction className="flex flex-wrap justify-end gap-1">
          {pet.draft ? <Badge variant="secondary">Draft</Badge> : null}
          <StatusBadge status={pet.status} label={capitalize(pet.status)} />
        </CardAction>

        <CardDescription className="text-sm text-muted-foreground">
          {capitalize(pet.species)} • {capitalize(pet.sex ?? "Unknown")} •{" "}
          {pet.ageDescription}
        </CardDescription>
        {pet.location ? (
          <CardDescription className="text-sm text-muted-foreground items-center flex">
            <FiMapPin className="mr-1 inline h-4 w-4" aria-hidden />
            {pet.location}
          </CardDescription>
        ) : null}
      </CardHeader>
      {/* Wraps: in a narrow card (a tablet with the side menu open) the two buttons do not fit on one
          line, and a row that cannot wrap pushed the first one out of the card. */}
      <CardFooter className="flex flex-wrap justify-end gap-2">
        <Link
          href={`/admin/pets/${pet.id}`}
          className={buttonVariants({ variant: "outline" })}
        >
          {viewOnly ? <FiEye className="h-4 w-4" aria-hidden /> : <FiEdit className="h-4 w-4" aria-hidden />}
          {viewOnly ? "View" : "Edit"}{" "}
          <span className="sr-only">{pet.name}</span>
        </Link>
        {viewOnly ? null : (
          <Button variant="destructive" className="cursor-pointer" onClick={() => setConfirming(true)}>
            <FiTrash className="h-4 w-4" aria-hidden />
            Delete{" "}
            <span className="sr-only">{pet.name}</span>
          </Button>
        )}
      </CardFooter>

      {viewOnly ? null : (
        <AlertDialog
          open={confirming}
          onOpenChange={(open) => {
            // Not while the delete is on its way: closing then would hide its outcome.
            if (deleting) return;
            setConfirming(open);
            if (!open) setError(null);
          }}
        >
          <AlertDialogContent
            // After a delete the trigger is gone: focus goes to the list's notice instead. Focused here,
            // not handed back to Base UI, which focuses without scrolling: the notice is at the top of
            // the list and the card may have been far below it. Otherwise focus goes back to the trigger.
            finalFocus={() => {
              const notice = focusAfterDelete?.current;
              if (!deleted.current || !notice) return true;
              notice.focus();
              return false;
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle className="break-words">Delete {pet.name}?</AlertDialogTitle>
              <AlertDialogDescription className="break-words">
                {pet.name} and their timeline updates are removed for good, and their page stops working. Their photos stay in the
                media library.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            <AlertDialogFooter>
              {/* Both say they are unavailable while the delete is on its way (it cannot be called back),
                  with aria-disabled, not disabled, so focus stays where it is. Short labels: the title
                  names the pet, and a long name would not fit on a button. */}
              <AlertDialogCancel aria-disabled={deleting || undefined} className={BUSY}>
                Keep it
              </AlertDialogCancel>
              <Button variant="destructive" onClick={remove} aria-disabled={deleting || undefined} className={BUSY}>
                {deleting ? "Deleting…" : "Delete pet"}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </Card>
  );
}
