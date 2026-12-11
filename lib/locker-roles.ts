import { z } from "zod";

/** Client-side view of shared-locker access. The server (lib/server/access.ts) remains the authority. */
export type LockerRole = "owner" | "editor" | "viewer";

export const lockerEntrySchema = z.object({
  id: z.string().min(1).max(200),
  role: z.enum(["owner", "editor", "viewer"]),
  ownerName: z.string().nullable().optional(),
});
export type LockerEntry = z.infer<typeof lockerEntrySchema>;
export const lockerListSchema = z.object({ lockers: z.array(lockerEntrySchema) });

export type LockerPermissions = {
  /** Add, edit, delete, mark reviewed, write the family note. */
  canEdit: boolean;
  canShare: boolean;
  /** Agent connection details, agent keys, and agent change review. */
  canManageAgent: boolean;
  canRestore: boolean;
  canExploreExample: boolean;
  /** Members can leave a shared locker; owners cannot leave their own. */
  canLeave: boolean;
};

export function lockerPermissions(role: LockerRole): LockerPermissions {
  const owner = role === "owner";
  return { canEdit: role !== "viewer", canShare: owner, canManageAgent: owner, canRestore: owner, canExploreExample: owner, canLeave: !owner };
}

export function roleLabel(role: LockerRole): string {
  return role === "owner" ? "Owner" : role === "editor" ? "Editor" : "Viewer";
}

/** "Mom’s locker", else "Your locker" for the caller's own, else "Shared locker". */
export function lockerName(entry: Pick<LockerEntry, "role" | "ownerName">): string {
  const name = entry.ownerName?.trim();
  if (name) return `${name}’s locker`;
  return entry.role === "owner" ? "Your locker" : "Shared locker";
}

/** For example "Mom’s locker, Viewer". */
export function lockerLabel(entry: Pick<LockerEntry, "role" | "ownerName">): string {
  return `${lockerName(entry)}, ${roleLabel(entry.role)}`;
}

/** Query string that selects a locker on /api/locker and /api/locker-sharing. */
export function lockerQuery(lockerId: string | undefined): string {
  return lockerId ? `?locker=${encodeURIComponent(lockerId)}` : "";
}

/** The remembered locker if the caller still has access, otherwise their own, otherwise the first. */
export function chooseLocker(lockers: readonly LockerEntry[], preferredId: string | null | undefined): LockerEntry | null {
  return lockers.find(entry => entry.id === preferredId) ?? lockers.find(entry => entry.role === "owner") ?? lockers[0] ?? null;
}

export const lastLockerStorageKey = "keepsake:last-locker";

export function readLastLocker(): string | null {
  try { return window.localStorage.getItem(lastLockerStorageKey); } catch { return null; }
}

export function rememberLocker(lockerId: string): void {
  try { window.localStorage.setItem(lastLockerStorageKey, lockerId); } catch { /* Private browsing: fall back to the owner's locker next time. */ }
}

export async function fetchLockers(): Promise<LockerEntry[] | null> {
  const response = await fetch("/api/lockers", { cache: "no-store" });
  if (!response.ok) return null;
  return lockerListSchema.parse(await response.json()).lockers;
}

/** A member removes their own membership. */
export async function leaveLocker(lockerId: string, userId: string): Promise<void> {
  const response = await fetch(`/api/locker-sharing${lockerQuery(lockerId)}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }) });
  if (!response.ok) {
    const data = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(data.error || "Could not leave this locker. Try again.");
  }
}
