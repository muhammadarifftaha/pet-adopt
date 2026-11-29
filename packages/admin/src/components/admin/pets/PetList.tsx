"use client";
import React from "react";
import { useSearchParams } from "next/navigation";
import { useQueryStates } from "nuqs";
import { EmptyState } from "#admin/components/admin/EmptyState";
import { Button } from "@pet-adopt/ui/components/button";
import { petSearchParsers } from "#admin/lib/admin/pet-search-params";
import { useInvalidatePets } from "#admin/lib/admin/pets-cache";
import { usePetList, type PetListSeed } from "#admin/lib/admin/use-pet-list";
import { PetCard } from "./PetCard";
import { PET_GRID, PetListSkeleton } from "./PetListSkeleton";

// The pet list. The URL holds the filters (FilterBar writes it, debounced), `usePetList` reads the
// committed URL and fetches with SWR, so changing a filter never re-renders the server page:
// a combination that is already cached shows at once (and refreshes in place), and one that is not
// shows a grid of skeleton cards until its rows arrive.
// The server page passes the first page of data so the first paint has no skeleton.
// The pager lives in FilterBar's toolbar and reads the same cached data.
export function PetList(seed: PetListSeed) {
  // No `keepPreviousData` here: with it the old rows would stay up while a new filter loads and the
  // skeleton would never show.
  const { data, error, isValidating } = usePetList(seed);
  const invalidate = useInvalidatePets();
  const [, setFilters] = useQueryStates(petSearchParsers);

  // "Deleted Mochi." above the grid after a delete, with focus moved to it: the card, and the button
  // that opened the dialog, are gone. Not a live region: focusing it reads it once (the count line
  // below announces the new total). Changing the filters clears it; the page does not (the list
  // moves back a page itself when the last pet of the last page goes).
  const noticeRef = React.useRef<HTMLParagraphElement>(null);
  const searchParams = useSearchParams();
  const filters = React.useMemo(() => {
    const params = new URLSearchParams(searchParams);
    params.delete("page");
    return params.toString();
  }, [searchParams]);
  const [notice, setNotice] = React.useState<{ text: string; filters: string } | null>(null);
  if (notice && notice.filters !== filters) setNotice(null);

  // Deleting the last pet of the last page leaves that page empty: go to the new last page.
  const pastTheEnd = Boolean(data && data.docs.length === 0 && data.totalDocs > 0 && data.page > 1);
  React.useEffect(() => {
    if (data && pastTheEnd) void setFilters({ page: data.totalPages });
  }, [data, pastTheEnd, setFilters]);

  // Rendered first in every state, loading included, so it stays the same element (and keeps the
  // focus) while the list reloads after a delete.
  const noticeLine = notice ? (
    <p
      ref={noticeRef}
      tabIndex={-1}
      className="mb-2 scroll-mt-24 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {notice.text}
    </p>
  ) : null;

  if (!data || pastTheEnd) {
    return (
      <>
        {noticeLine}
        {!data && error ? (
          <EmptyState title="Could not load the pets">
            <p className="mb-3">{error.message}</p>
            <Button variant="outline" onClick={() => invalidate()}>
              Try again
            </Button>
          </EmptyState>
        ) : (
          <PetListSkeleton />
        )}
      </>
    );
  }

  return (
    <>
      {noticeLine}

      {/* Announced politely when the count changes after a filter or a delete. */}
      <p aria-live="polite" className="mb-4 text-sm text-muted-foreground">
        {data.totalDocs} in total{isValidating ? " · Updating…" : ""}
      </p>

      {error ? (
        <p role="alert" className="mb-4 text-sm text-destructive">
          Could not refresh: {error.message}{" "}
          <button className="underline" onClick={() => invalidate()}>
            Try again
          </button>
        </p>
      ) : null}

      {data.docs.length === 0 ? (
        <EmptyState title="No pets found">
          Try different filters, or add a pet.
        </EmptyState>
      ) : (
        <div className={PET_GRID}>
          {data.docs.map((pet) => (
            <PetCard
              key={pet.id}
              pet={pet}
              focusAfterDelete={noticeRef}
              onDeleted={(name, deleted) => setNotice({ text: deleted ? `Deleted ${name}.` : `${name} was already deleted.`, filters })}
            />
          ))}
        </div>
      )}
    </>
  );
}
