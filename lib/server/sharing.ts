import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cleanName, requireRole, type LockerAccess } from "./access";
import { LockerError, type LockerStore } from "./locker-store";

export type MemberRole = "editor" | "viewer";
export type MemberView = { user_id: string; role: MemberRole; created_at: string; email: string | null; name: string | null };
export type InviteView = { id: string; email: string; role: MemberRole; created_at: string; expires_at: string };

const INVITE_DAYS = 7, SHARE_LIMIT = 20;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export async function createInvite(store: LockerStore, access: LockerAccess, email: string, role: MemberRole, now = new Date()) {
  requireRole(access, "owner");
  const normalized = email.trim().toLowerCase();
  const token = `ksi_${randomBytes(32).toString("base64url")}`;
  const invite: InviteView = { id: randomUUID(), email: normalized, role, created_at: now.toISOString(), expires_at: new Date(now.getTime() + INVITE_DAYS * 86400000).toISOString() };
  // The transaction creates the owner's locker row if it does not exist yet, so members can reference it.
  await store.transaction(access.lockerId, async client => {
    const { rows: [count] } = await client.query<{ total: string }>(
      "SELECT (SELECT COUNT(*) FROM locker_members WHERE locker_id = $1) + (SELECT COUNT(*) FROM locker_invites WHERE locker_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $2) AS total",
      [access.lockerId, invite.created_at]);
    if (Number(count.total) >= SHARE_LIMIT) throw new LockerError("Remove a member or invite before adding another.", 429, "SHARE_LIMIT");
    await client.query("INSERT INTO locker_invites (id, locker_id, email, role, token_hash, invited_by, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [invite.id, access.lockerId, invite.email, role, hash(token), access.userId, invite.created_at, invite.expires_at]);
  });
  return { ...invite, token };
}

export async function listSharing(store: LockerStore, access: LockerAccess, now = new Date()) {
  requireRole(access, "owner");
  const [members, invites] = await Promise.all([
    store.db.query<MemberView>("SELECT user_id, role, created_at, email, display_name AS name FROM locker_members WHERE locker_id = $1 ORDER BY created_at", [access.lockerId]),
    store.db.query<InviteView>("SELECT id, email, role, created_at, expires_at FROM locker_invites WHERE locker_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $2 ORDER BY created_at", [access.lockerId, now.toISOString()]),
  ]);
  return { members: members.rows, invites: invites.rows };
}

export async function revokeInvite(store: LockerStore, access: LockerAccess, inviteId: string, now = new Date()) {
  requireRole(access, "owner");
  const result = await store.db.query("UPDATE locker_invites SET revoked_at = $1 WHERE id = $2 AND locker_id = $3 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id", [now.toISOString(), inviteId, access.lockerId]);
  if (!result.rows.length) throw new LockerError("Invite not found.", 404, "NOT_FOUND");
}

/**
 * The owner can remove anyone; a member can only remove themselves (leave).
 * Their other pending invites to this locker are revoked too, so an older link cannot bring them back.
 */
export async function removeMember(store: LockerStore, access: LockerAccess, userId: string, now = new Date()): Promise<void> {
  if (userId !== access.userId) requireRole(access, "owner");
  await store.transaction(access.lockerId, async client => {
    const { rows: [removed] } = await client.query<{ email: string | null }>("DELETE FROM locker_members WHERE locker_id = $1 AND user_id = $2 RETURNING email", [access.lockerId, userId]);
    if (!removed) throw new LockerError("Member not found.", 404, "NOT_FOUND");
    // Members added before emails were stored have none on their row; the invites they accepted still name it.
    await client.query(
      "UPDATE locker_invites SET revoked_at = $1 WHERE locker_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL AND (email = $3 OR email IN (SELECT email FROM locker_invites WHERE locker_id = $2 AND accepted_by = $4))",
      [now.toISOString(), access.lockerId, removed.email, userId]);
  });
}

type InviteRow = { id: string; locker_id: string; email: string; role: MemberRole; expires_at: string; accepted_at: string | null; accepted_by: string | null; revoked_at: string | null };
export type InviteUser = { id: string; email?: string; name?: string };
export type AcceptedInvite = { lockerId: string; role: MemberRole; alreadyAccepted: boolean };
/** A pending invite addressed to the signed-in user. Never includes the token or its hash. */
export type PendingInvite = { id: string; lockerId: string; ownerName: string | null; role: MemberRole; expires_at: string };

const userEmail = (user: InviteUser): string | undefined => user.email?.trim().toLowerCase() || undefined;
const notForYou = (): LockerError => new LockerError("This invite is not valid for your account.", 404, "NOT_FOUND");

/** Accepting requires a signed-in user whose Identity email matches the invite, so a forwarded link is useless. */
export async function acceptInvite(store: LockerStore, user: InviteUser, token: string, now = new Date()): Promise<AcceptedInvite> {
  return acceptWhere(store, user, "token_hash", hash(token), now);
}

/** Accepts a pending invite chosen from the in-app banner. The id alone is not enough: the invite email must be the caller's. */
export async function acceptPendingInvite(store: LockerStore, user: InviteUser, inviteId: string, now = new Date()): Promise<AcceptedInvite> {
  return acceptWhere(store, user, "id", inviteId, now);
}

async function acceptWhere(store: LockerStore, user: InviteUser, column: "token_hash" | "id", value: string, now: Date): Promise<AcceptedInvite> {
  const email = userEmail(user);
  if (!email) throw notForYou();
  const { rows: [found] } = await store.db.query<InviteRow>(`SELECT locker_id FROM locker_invites WHERE ${column} = $1`, [value]);
  if (!found) throw notForYou();
  return store.transaction(found.locker_id, async client => {
    const { rows: [invite] } = await client.query<InviteRow>(`SELECT * FROM locker_invites WHERE ${column} = $1 FOR UPDATE`, [value]);
    if (!invite || invite.revoked_at || invite.email !== email) throw notForYou();
    if (invite.accepted_at) {
      // A replay only confirms access the caller still has; after removal the used invite is dead.
      const { rows: [member] } = await client.query<{ role: MemberRole }>("SELECT role FROM locker_members WHERE locker_id = $1 AND user_id = $2", [invite.locker_id, user.id]);
      if (invite.accepted_by === user.id && member) return { lockerId: invite.locker_id, role: member.role, alreadyAccepted: true };
      throw notForYou();
    }
    if (invite.expires_at <= now.toISOString()) throw new LockerError("This invite expired. Ask the owner for a new one.", 410, "INVITE_EXPIRED");
    if (invite.locker_id === user.id) throw new LockerError("You already own this locker.", 400, "OWN_LOCKER");
    const iso = now.toISOString();
    // The invite email already matches the Identity email (normalized), so it is the member's email.
    // An existing editor who accepts a viewer invite stays an editor: accepting never lowers a role.
    const { rows: [member] } = await client.query<{ role: MemberRole }>(
      "INSERT INTO locker_members (locker_id, user_id, role, invited_by, created_at, email, display_name) SELECT locker_id, $2, role, invited_by, $3, email, $4 FROM locker_invites WHERE id = $1 ON CONFLICT (locker_id, user_id) DO UPDATE SET role = CASE WHEN locker_members.role = 'editor' THEN 'editor' ELSE EXCLUDED.role END, email = EXCLUDED.email, display_name = EXCLUDED.display_name RETURNING role",
      [invite.id, user.id, iso, cleanName(user.name)]);
    await client.query("UPDATE locker_invites SET accepted_at = $1, accepted_by = $2 WHERE id = $3", [iso, user.id, invite.id]);
    return { lockerId: invite.locker_id, role: member.role, alreadyAccepted: false };
  });
}

/**
 * Unexpired, unaccepted, unrevoked invites addressed to the caller's Identity email, for the in-app banner.
 * Skips the caller's own locker and invites that would not raise a role they already have.
 */
export async function listPendingInvites(store: LockerStore, user: InviteUser, now = new Date()): Promise<PendingInvite[]> {
  const email = userEmail(user);
  if (!email) return [];
  const { rows } = await store.db.query<PendingInvite>(
    `SELECT i.id, i.locker_id AS "lockerId", l.owner_name AS "ownerName", i.role, i.expires_at
     FROM locker_invites i LEFT JOIN lockers l ON l.owner_id = i.locker_id
     WHERE i.email = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > $2 AND i.locker_id <> $3
       AND NOT EXISTS (SELECT 1 FROM locker_members m WHERE m.locker_id = i.locker_id AND m.user_id = $3 AND (m.role = 'editor' OR m.role = i.role))
     ORDER BY i.created_at`,
    [email, now.toISOString(), user.id]);
  return rows.map(row => ({ id: row.id, lockerId: row.lockerId, ownerName: row.ownerName ?? null, role: row.role, expires_at: row.expires_at }));
}
