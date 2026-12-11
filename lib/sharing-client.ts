import { z } from "zod";
import { lockerQuery } from "./locker-roles";

/** Client side of /api/locker-sharing (owner only). The server (lib/server/sharing.ts) remains the authority. */
export type ShareRole = "editor" | "viewer";

const roleSchema = z.enum(["editor", "viewer"]);
export const sharingMemberSchema = z.object({ user_id: z.string(), role: roleSchema, created_at: z.string(), email: z.string().nullable(), name: z.string().nullable() });
export const sharingInviteSchema = z.object({ id: z.string(), email: z.string(), role: roleSchema, created_at: z.string(), expires_at: z.string() });
export const sharingSchema = z.object({ members: z.array(sharingMemberSchema), invites: z.array(sharingInviteSchema) });
const createdInviteSchema = sharingInviteSchema.extend({ token: z.string().min(1) });

export type SharingMember = z.infer<typeof sharingMemberSchema>;
export type SharingInvite = z.infer<typeof sharingInviteSchema>;
export type SharingState = z.infer<typeof sharingSchema>;
export type CreatedInvite = z.infer<typeof createdInviteSchema>;

/** Carries the server's message and code (for example SHARE_LIMIT) to the UI. */
export class SharingError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); this.name = "SharingError"; }
}

/** The /invite page reads the token from the hash, so it never reaches server logs or referrers. */
export function inviteLink(origin: string, token: string): string {
  return `${origin}/invite#${token}`;
}

/** Name, else email, else "Family member". */
export function memberDisplayName(member: Pick<SharingMember, "name" | "email">): string {
  return member.name?.trim() || member.email?.trim() || "Family member";
}

export function shareRoleLabel(role: ShareRole): string {
  return role === "editor" ? "Editor" : "Viewer";
}

export function shareRoleDescription(role: ShareRole): string {
  return role === "editor" ? "Can view, add, and edit records." : "Can view records only.";
}

const normalize = (email: string): string => email.trim().toLowerCase();

/** Contacts with an email who are not already a member or invited, in their original order. */
export function invitableContacts<T extends { email: string }>(contacts: readonly T[], sharing: SharingState | null): T[] {
  const taken = new Set<string>();
  for (const member of sharing?.members ?? []) if (member.email) taken.add(normalize(member.email));
  for (const invite of sharing?.invites ?? []) taken.add(normalize(invite.email));
  return contacts.filter(contact => contact.email.trim() !== "" && !taken.has(normalize(contact.email)));
}

async function request(lockerId: string | undefined, init: RequestInit, fallback: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`/api/locker-sharing${lockerQuery(lockerId)}`, { cache: "no-store", ...init, headers: init.body ? { "Content-Type": "application/json" } : undefined });
  } catch {
    throw new SharingError("You appear to be offline. Check your connection and try again.", 0);
  }
  const data = await response.json().catch(() => ({})) as { error?: unknown; code?: unknown };
  if (!response.ok) throw new SharingError(typeof data.error === "string" && data.error ? data.error : fallback, response.status, typeof data.code === "string" ? data.code : undefined);
  return data;
}

export async function fetchSharing(lockerId?: string): Promise<SharingState> {
  return sharingSchema.parse(await request(lockerId, { method: "GET" }, "Could not load who has access. Try again."));
}

/** The token in the result is shown once; the server stores only its hash. */
export async function createShareInvite(email: string, role: ShareRole, lockerId?: string): Promise<CreatedInvite> {
  return createdInviteSchema.parse(await request(lockerId, { method: "POST", body: JSON.stringify({ email: email.trim(), role }) }, "Could not create the invite. Try again."));
}

export async function revokeShareInvite(inviteId: string, lockerId?: string): Promise<void> {
  await request(lockerId, { method: "DELETE", body: JSON.stringify({ inviteId }) }, "Could not revoke the invite. Try again.");
}

export async function removeShareMember(userId: string, lockerId?: string): Promise<void> {
  await request(lockerId, { method: "DELETE", body: JSON.stringify({ userId }) }, "Could not remove this person. Try again.");
}
