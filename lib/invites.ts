import { z } from "zod";
import { roleLabel } from "./locker-roles";

/** Client side of locker invites. The server (lib/server/sharing.ts) checks every accept against the Identity email. */
export const pendingInviteSchema = z.object({
  id: z.string().min(1),
  lockerId: z.string().min(1).max(200),
  ownerName: z.string().nullable(),
  role: z.enum(["editor", "viewer"]),
  expires_at: z.string(),
});
export type PendingInvite = z.infer<typeof pendingInviteSchema>;
const pendingListSchema = z.object({ invites: z.array(pendingInviteSchema) });
const acceptedSchema = z.object({ lockerId: z.string().min(1), role: z.enum(["editor", "viewer"]), alreadyAccepted: z.boolean() });
export type AcceptedInvite = z.infer<typeof acceptedSchema>;

/** Outcome of an accept call, in terms the UI can explain. */
export type AcceptResult =
  | { ok: true; invite: AcceptedInvite }
  | { ok: false; reason: "signin" | "not-for-you" | "expired" | "invalid" | "own-locker" | "unavailable" };

const tokenPattern = /^ksi_[A-Za-z0-9_-]{43}$/;
export const inviteTokenStorageKey = "keepsake:invite-token";
export const dismissedInvitesStorageKey = "keepsake:dismissed-invites";

export function isInviteToken(value: string | null | undefined): value is string {
  return typeof value === "string" && tokenPattern.test(value);
}

/** "Mom invited you to their locker as a Viewer." */
export function inviteMessage(invite: Pick<PendingInvite, "ownerName" | "role">): string {
  return `${invite.ownerName?.trim() || "Someone"} invited you to their locker as ${invite.role === "editor" ? "an" : "a"} ${roleLabel(invite.role)}.`;
}

/** Links look like /invite#<token>. Anything else in the hash is ignored. */
export function tokenFromHash(hash: string): string | null {
  const value = hash.replace(/^#/, "");
  return isInviteToken(value) ? value : null;
}

/** The token waits here (for this tab only) while a signed-out person signs in. It never goes in a query string. */
export function stashInviteToken(token: string): void {
  try { window.sessionStorage.setItem(inviteTokenStorageKey, token); } catch { /* Storage blocked: the person can open the link again after signing in. */ }
}
export function readStashedInviteToken(): string | null {
  try {
    const value = window.sessionStorage.getItem(inviteTokenStorageKey);
    return isInviteToken(value) ? value : null;
  } catch { return null; }
}
export function clearStashedInviteToken(): void {
  try { window.sessionStorage.removeItem(inviteTokenStorageKey); } catch { /* Nothing to clear. */ }
}

/** Where to go after signing in: back to /invite when an invite is waiting. */
export function afterSignInPath(): string {
  return readStashedInviteToken() ? "/invite" : "/";
}

/** "Not now" hides an invite's banner on this device only. */
export function readDismissedInvites(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(dismissedInvitesStorageKey) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}
export function dismissInvite(inviteId: string): void {
  // Keep the list short: invites expire after a week, so old ids are useless.
  const next = [...readDismissedInvites().filter(id => id !== inviteId), inviteId].slice(-50);
  try { window.localStorage.setItem(dismissedInvitesStorageKey, JSON.stringify(next)); } catch { /* Private browsing: the banner may show again next visit. */ }
}

export async function fetchPendingInvites(): Promise<PendingInvite[]> {
  const response = await fetch("/api/locker-invites/pending", { cache: "no-store" });
  if (!response.ok) return [];
  return pendingListSchema.parse(await response.json()).invites;
}

async function postAccept(path: string, body: Record<string, string>): Promise<AcceptResult> {
  let response: Response;
  try {
    response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch { return { ok: false, reason: "unavailable" }; }
  if (response.ok) {
    const parsed = acceptedSchema.safeParse(await response.json().catch(() => null));
    return parsed.success ? { ok: true, invite: parsed.data } : { ok: false, reason: "unavailable" };
  }
  const data = await response.json().catch(() => ({})) as { code?: string };
  if (response.status === 401) return { ok: false, reason: "signin" };
  if (response.status === 404) return { ok: false, reason: "not-for-you" };
  if (response.status === 410) return { ok: false, reason: "expired" };
  if (data.code === "OWN_LOCKER") return { ok: false, reason: "own-locker" };
  if (response.status === 400) return { ok: false, reason: "invalid" };
  return { ok: false, reason: "unavailable" };
}

export function acceptInviteToken(token: string): Promise<AcceptResult> {
  return postAccept("/api/locker-invites/accept", { token });
}
export function acceptPendingInvite(inviteId: string): Promise<AcceptResult> {
  return postAccept("/api/locker-invites/accept-pending", { inviteId });
}
