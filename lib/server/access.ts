import { LockerError, type Database } from "./locker-store";

export type Role = "owner" | "editor" | "viewer";
export type LockerAccess = { lockerId: string; userId: string; role: Role };
export type LockerSummary = { id: string; role: Role; ownerName: string | null };

const rank: Record<Role, number> = { viewer: 1, editor: 2, owner: 3 };

/** Every locker read or write resolves access here first. A locker id is its owner's user id. */
export async function resolveAccess(db: Pick<Database, "query">, userId: string, lockerId = userId): Promise<LockerAccess> {
  if (lockerId === userId) return { lockerId, userId, role: "owner" };
  const { rows: [row] } = await db.query<{ role: "editor" | "viewer" }>("SELECT role FROM locker_members WHERE locker_id = $1 AND user_id = $2", [lockerId, userId]);
  // Non-members get the same answer as a locker that does not exist.
  if (!row) throw new LockerError("Locker not found.", 404, "NOT_FOUND");
  return { lockerId, userId, role: row.role };
}

export function requireRole(access: LockerAccess, needed: Role): LockerAccess {
  if (rank[access.role] < rank[needed]) throw new LockerError(needed === "owner" ? "Only the locker owner can do this." : "You have view-only access to this locker.", 403, "FORBIDDEN");
  return access;
}

export async function authorize(db: Pick<Database, "query">, userId: string, lockerId: string | undefined, needed: Role): Promise<LockerAccess> {
  return requireRole(await resolveAccess(db, userId, lockerId), needed);
}

/** Identity display names are free text: trim, cap the length, and treat blank as unknown. */
export function cleanName(name: string | null | undefined): string | null {
  const trimmed = name?.trim().slice(0, 200) ?? "";
  return trimmed || null;
}

/** `ownName` is the signed-in user's current Identity name, used for their own locker. */
export async function listLockers(db: Pick<Database, "query">, userId: string, ownName?: string): Promise<LockerSummary[]> {
  const [own, shared] = await Promise.all([
    db.query<{ owner_name: string | null }>("SELECT owner_name FROM lockers WHERE owner_id = $1", [userId]),
    db.query<{ locker_id: string; role: "editor" | "viewer"; owner_name: string | null }>(
      "SELECT m.locker_id, m.role, l.owner_name FROM locker_members m LEFT JOIN lockers l ON l.owner_id = m.locker_id WHERE m.user_id = $1 ORDER BY m.created_at", [userId]),
  ]);
  return [
    { id: userId, role: "owner", ownerName: cleanName(ownName) ?? own.rows[0]?.owner_name ?? null },
    ...shared.rows.map(row => ({ id: row.locker_id, role: row.role, ownerName: row.owner_name ?? null })),
  ];
}

/**
 * Records the owner's display name so members can see whose locker they are in.
 * Writes only when the stored name differs, and never touches version or updated_at.
 */
export async function recordOwnerName(db: Pick<Database, "query">, access: LockerAccess, name: string | undefined): Promise<void> {
  if (access.role !== "owner") return;
  const cleaned = cleanName(name);
  if (cleaned === null) {
    await db.query("UPDATE lockers SET owner_name = NULL WHERE owner_id = $1 AND owner_name IS NOT NULL", [access.lockerId]);
    return;
  }
  await db.query(
    "INSERT INTO lockers (owner_id, updated_at, owner_name) VALUES ($1, $2, $3) ON CONFLICT (owner_id) DO UPDATE SET owner_name = EXCLUDED.owner_name WHERE lockers.owner_name IS DISTINCT FROM EXCLUDED.owner_name",
    [access.lockerId, new Date().toISOString(), cleaned]);
}
