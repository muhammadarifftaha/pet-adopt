"use client";

import { useRouter } from "next/navigation";
import React from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@pet-adopt/ui/components/alert-dialog";
import { Badge } from "@pet-adopt/ui/components/badge";
import { Button } from "@pet-adopt/ui/components/button";
import { Card, CardContent, CardHeader } from "@pet-adopt/ui/components/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@pet-adopt/ui/components/dialog";
import { Input } from "@pet-adopt/ui/components/input";
import { Label } from "@pet-adopt/ui/components/label";
import { useWhen } from "@/components/admin/site-time";
import { callAction } from "@/lib/admin/call-action";
import {
  createAgentKeyAction,
  revokeAgentKeyAction,
  updateAgentKeyToolsAction,
  type AgentKeysView,
} from "@/server/actions/agents";
import type { AgentKeyInfo } from "@/server/agents/keys";

// The Account page's "AI assistants": keys that let an AI assistant (such as Claude) prepare drafts of
// pets, pages and updates for you. The wording avoids "MCP" and "token": not everyone knows them. A key
// acts as you, can only make drafts, and is never shown again after it is made. Making one asks for
// your password, and so does giving an existing one more tools (src/server/agents/keys.ts). Only drawn
// when the server has AI assistants switched on and your role may have a key (the Account page).

const EXPIRY_CHOICES = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];

type Tools = AgentKeysView["tools"];

function describeTools(count: number) {
  return count === 0 ? "No tools yet" : `${count} tool${count === 1 ? "" : "s"}`;
}

/** The tools to tick, grouped, each with what it does. */
function ToolPicker({
  tools,
  selected,
  onChange,
  idPrefix,
  error,
}: {
  tools: Tools;
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  idPrefix: string;
  error?: string;
}) {
  const groups = [...new Set(tools.map((tool) => tool.group))];
  const toggle = (name: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(name);
    else next.delete(name);
    onChange(next);
  };
  return (
    <fieldset className="flex flex-col gap-3" aria-describedby={error ? `${idPrefix}-error` : undefined}>
      <legend className="text-sm font-medium">What the assistant may do</legend>
      <p className="text-sm text-muted-foreground">
        Nothing is ticked until you tick it. An assistant can only make drafts: you review and publish them yourself.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => onChange(new Set(tools.filter((tool) => tool.kind === "read").map((tool) => tool.name)))}>
          Only look
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => onChange(new Set(tools.map((tool) => tool.name)))}>
          Look and make drafts
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => onChange(new Set())}>
          Clear
        </Button>
      </div>
      {groups.map((group) => (
        <div key={group} className="flex flex-col gap-2 rounded-lg border p-3">
          <p className="text-sm font-medium">{group}</p>
          <ul className="flex flex-col gap-2">
            {tools
              .filter((tool) => tool.group === group)
              .map((tool) => {
                const id = `${idPrefix}-${tool.name}`;
                return (
                  <li key={tool.name} className="flex items-start gap-3">
                    <input
                      id={id}
                      type="checkbox"
                      className="mt-1 size-4 shrink-0 accent-primary"
                      checked={selected.has(tool.name)}
                      onChange={(event) => toggle(tool.name, event.target.checked)}
                      aria-describedby={`${id}-hint`}
                    />
                    <div className="flex min-w-0 flex-col">
                      <Label htmlFor={id} className="flex flex-wrap items-center gap-2 font-medium">
                        {tool.title}
                        <Badge variant="outline">{tool.kind === "read" ? "Looks" : "Makes drafts"}</Badge>
                      </Label>
                      <span id={`${id}-hint`} className="text-sm text-muted-foreground">
                        {tool.description}
                      </span>
                    </div>
                  </li>
                );
              })}
          </ul>
        </div>
      ))}
      {error ? (
        <p id={`${idPrefix}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

function PasswordField({ id, error, hint, value, onChange }: { id: string; error?: string; hint: string; value: string; onChange: (value: string) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>Your password (required)</Label>
      <Input
        id={id}
        type="password"
        autoComplete="current-password"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
      />
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        {hint}
      </p>
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function AiAssistantKeys({ view }: { view: AgentKeysView }) {
  const router = useRouter();
  const when = useWhen();
  const [creating, setCreating] = React.useState(false);
  const [shown, setShown] = React.useState<{ key: string; name: string } | null>(null);
  const [editing, setEditing] = React.useState<AgentKeyInfo | null>(null);
  const [deleting, setDeleting] = React.useState<AgentKeyInfo | null>(null);
  const [message, setMessage] = React.useState("");

  // Shared form state for the make and change dialogs.
  const [name, setName] = React.useState("");
  const [days, setDays] = React.useState(90);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [password, setPassword] = React.useState("");
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const nameOf = new Map(view.tools.map((tool) => [tool.name, tool.title]));

  function openCreate() {
    setName("");
    setDays(90);
    setSelected(new Set());
    setPassword("");
    setErrors({});
    setFormError(null);
    setCreating(true);
  }
  function openEdit(key: AgentKeyInfo) {
    setSelected(new Set(key.tools.filter((tool) => nameOf.has(tool))));
    setPassword("");
    setErrors({});
    setFormError(null);
    setEditing(key);
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(`${what} copied.`);
    } catch {
      setMessage(`Could not copy ${what.toLowerCase()}: select it and copy it by hand.`);
    }
  }

  async function submitCreate(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrors({});
    setFormError(null);
    const result = await callAction(createAgentKeyAction({ name, expiresInDays: days, tools: [...selected], password }));
    setBusy(false);
    if (!result.ok) {
      setErrors(result.fieldErrors ?? {});
      setFormError(result.error);
      return;
    }
    setPassword("");
    setCreating(false);
    setShown({ key: result.data.key, name: result.data.info.name });
    router.refresh();
  }

  async function submitEdit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !editing) return;
    setBusy(true);
    setErrors({});
    setFormError(null);
    const result = await callAction(updateAgentKeyToolsAction({ id: editing.id, tools: [...selected], password }));
    setBusy(false);
    if (!result.ok) {
      setErrors(result.fieldErrors ?? {});
      setFormError(result.error);
      return;
    }
    setPassword("");
    setMessage(`The tools of “${editing.name}” were changed.`);
    setEditing(null);
    router.refresh();
  }

  async function confirmDelete() {
    if (busy || !deleting) return;
    setBusy(true);
    const result = await callAction(revokeAgentKeyAction(deleting.id));
    setBusy(false);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    setMessage(`The key “${deleting.name}” was deleted. An assistant using it stops working now.`);
    setDeleting(null);
    router.refresh();
  }

  // Adding a tool to an existing key needs the password; removing only does not.
  const adds = editing ? [...selected].some((tool) => !editing.tools.includes(tool)) : false;

  return (
    <Card>
      <CardHeader>
        <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">AI assistants</h2>
        <p className="text-sm text-muted-foreground">
          Let an AI assistant, such as Claude, prepare drafts of pets, pages and updates for you. It acts as you and can only make
          drafts: nothing goes live until you publish it, and it cannot delete anything or change settings. You can delete a key at any
          time and the assistant stops working.
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p aria-live="polite" className="text-sm empty:sr-only">
          {message}
        </p>

        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">Address to give your assistant</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="rounded bg-muted px-2 py-1 text-sm break-all">{view.endpoint}</code>
            <Button type="button" variant="outline" size="sm" onClick={() => void copy(view.endpoint, "The address")}>
              Copy address
            </Button>
          </div>
        </div>

        {view.keys.length === 0 ? (
          <p className="text-sm text-muted-foreground">You have no keys yet.</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border" aria-label="Your keys">
            {view.keys.map((key) => (
              <li key={key.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {key.name}
                    {key.expired ? <Badge variant="destructive">Expired</Badge> : null}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {key.start ? <span>Starts with {key.start}… · </span> : null}
                    {describeTools(key.tools.length)} · {key.expiresAt ? `${key.expired ? "expired" : "expires"} ${when(key.expiresAt, "date")}` : "never expires"} ·{" "}
                    {key.lastUsedAt ? `last used ${when(key.lastUsedAt, "date")}` : "never used"}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" aria-label={`Change the tools of ${key.name}`} onClick={() => openEdit(key)}>
                    Change tools
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`Delete the key ${key.name}`}
                    onClick={() => {
                      setFormError(null);
                      setDeleting(key);
                    }}
                  >
                    Delete
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <div>
          <Button type="button" onClick={openCreate}>
            Make a key
          </Button>
        </div>
      </CardContent>

      <Dialog open={creating} onOpenChange={(open) => (open || busy ? null : setCreating(false))}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Make a key for an AI assistant</DialogTitle>
            <DialogDescription>The key is shown once, right after you make it. Keep it private: whoever has it can use the tools you tick, as you.</DialogDescription>
          </DialogHeader>
          <form onSubmit={submitCreate} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="ai-key-name">Name (required)</Label>
              <Input
                id="ai-key-name"
                value={name}
                maxLength={60}
                onChange={(event) => setName(event.target.value)}
                aria-invalid={errors.name ? true : undefined}
                aria-describedby={`ai-key-name-hint${errors.name ? " ai-key-name-error" : ""}`}
              />
              <p id="ai-key-name-hint" className="text-sm text-muted-foreground">
                To tell your keys apart, for example “Claude on my laptop”.
              </p>
              {errors.name ? (
                <p id="ai-key-name-error" className="text-sm text-destructive">
                  {errors.name}
                </p>
              ) : null}
            </div>
            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-medium">Stops working after</legend>
              <div className="flex flex-wrap gap-4">
                {EXPIRY_CHOICES.map((choice) => (
                  <label key={choice.days} className="flex items-center gap-2 text-sm">
                    <input type="radio" name="ai-key-expiry" className="size-4 accent-primary" checked={days === choice.days} onChange={() => setDays(choice.days)} />
                    {choice.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <ToolPicker tools={view.tools} selected={selected} onChange={setSelected} idPrefix="ai-create" error={errors.tools} />
            <PasswordField id="ai-create-password" error={errors.password} hint="Asked every time, so a stolen sign-in alone cannot hand an assistant your account." value={password} onChange={setPassword} />
            {formError && !Object.keys(errors).length ? (
              <p role="alert" className="text-sm text-destructive">
                {formError}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreating(false)} aria-disabled={busy || undefined}>
                Cancel
              </Button>
              <Button type="submit" aria-disabled={busy || undefined}>
                {busy ? "Making…" : "Make the key"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={shown !== null} onOpenChange={(open) => (open ? null : setShown(null))}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Your key: {shown?.name}</DialogTitle>
            <DialogDescription>Copy it now and paste it into your assistant&apos;s settings. It is not shown again: if you lose it, delete it and make another.</DialogDescription>
          </DialogHeader>
          <code className="rounded bg-muted p-3 text-sm break-all select-all">{shown?.key}</code>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => shown && void copy(shown.key, "The key")}>
              Copy the key
            </Button>
            <Button type="button" onClick={() => setShown(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(open) => (open || busy ? null : setEditing(null))}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Change the tools of {editing?.name}</DialogTitle>
            <DialogDescription>Taking tools away happens at once. Giving the key more asks for your password again.</DialogDescription>
          </DialogHeader>
          <form onSubmit={submitEdit} className="flex flex-col gap-4">
            <ToolPicker tools={view.tools} selected={selected} onChange={setSelected} idPrefix="ai-edit" error={errors.tools} />
            {adds ? (
              <PasswordField id="ai-edit-password" error={errors.password} hint="You are giving this key more than it had." value={password} onChange={setPassword} />
            ) : null}
            {formError && !Object.keys(errors).length ? (
              <p role="alert" className="text-sm text-destructive">
                {formError}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditing(null)} aria-disabled={busy || undefined}>
                Cancel
              </Button>
              <Button type="submit" aria-disabled={busy || undefined}>
                {busy ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => (open || busy ? null : setDeleting(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this key?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting ? `An assistant using “${deleting.name}” stops working at once. Drafts it already made stay where they are.` : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <Button type="button" variant="destructive" aria-disabled={busy || undefined} onClick={() => void confirmDelete()}>
              {busy ? "Deleting…" : "Delete the key"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
