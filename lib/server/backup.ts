import type { Database } from "./locker-store";

/**
 * Nightly backups of locker data to Netlify Blobs. This module has no Netlify
 * imports: the scheduled function in netlify/functions/backup.mts supplies the
 * database pool and the blob store.
 *
 * What is backed up: lockers, locker_members, and open locker_invites (not
 * accepted, revoked, or expired). What is never backed up: agent_api_keys,
 * agent_proposals, and invite token hashes.
 */

export const BACKUP_FORMAT = "keepsake-db-backup";
export const BACKUP_VERSION = 1;
export const BACKUP_PREFIX = "backups/";
export const RETENTION_DAYS = 30;
const KEY_PATTERN = /^backups\/(\d{4}-\d{2}-\d{2})\.json$/;
const DAY_MS = 86_400_000;

export type BackupLocker = { ownerId: string; stateJson: string | null; version: number; updatedAt: string };
export type BackupMember = { lockerId: string; userId: string; role: string; invitedBy: string; createdAt: string };
export type BackupInvite = { id: string; lockerId: string; email: string; role: string; invitedBy: string; createdAt: string; expiresAt: string };
export type BackupCounts = { lockers: number; lockerMembers: number; lockerInvites: number };
export type BackupSnapshot = {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  createdAt: string;
  counts: BackupCounts;
  lockers: BackupLocker[];
  lockerMembers: BackupMember[];
  lockerInvites: BackupInvite[];
};

/** The subset of a Netlify Blobs store that a backup run uses. */
export type BackupBlobStore = {
  set: (key: string, value: string) => Promise<unknown>;
  list: (options: { prefix: string }) => Promise<{ blobs: { key: string }[] }>;
  delete: (key: string) => Promise<void>;
};

export type BackupResult = { counts: BackupCounts; kept: number; pruned: number; durationMs: { snapshot: number; write: number; prune: number; total: number } };

/** Calendar day in UTC, e.g. 2026-12-11. */
function utcDay(date: Date): string { return date.toISOString().slice(0, 10); }

/** Blob key for the backup taken on `date` (UTC day), e.g. backups/2026-12-11.json. */
export function backupKey(date: Date): string { return `${BACKUP_PREFIX}${utcDay(date)}.json`; }

/**
 * Previews share the site-wide Blobs namespace with production, so a manual
 * run on a Deploy Preview (which reads the preview database) must not write
 * into, or prune, the production store.
 */
export function backupStoreName(deployContext: string): string {
  return deployContext === "production" ? "keepsake-backups" : `keepsake-backups-${deployContext.replace(/[^a-z0-9-]/gi, "-").toLowerCase() || "unknown"}`;
}

/**
 * Keys to delete so that only the last `retentionDays` UTC days (today
 * included) remain. Keys that do not look like a daily backup are never
 * selected, and neither are future-dated keys.
 */
export function selectKeysToPrune(keys: readonly string[], now: Date, retentionDays = RETENTION_DAYS): string[] {
  if (!Number.isInteger(retentionDays) || retentionDays < 1) throw new RangeError("retentionDays must be a positive integer.");
  const oldestKept = utcDay(new Date(Date.parse(`${utcDay(now)}T00:00:00.000Z`) - (retentionDays - 1) * DAY_MS));
  return keys.filter(key => {
    const day = KEY_PATTERN.exec(key)?.[1];
    return day !== undefined && day < oldestKept;
  }).sort();
}

type LockerRow = { owner_id: string; state_json: string | null; version: number; updated_at: string };
type MemberRow = { locker_id: string; user_id: string; role: string; invited_by: string; created_at: string };
type InviteRow = { id: string; locker_id: string; email: string; role: string; invited_by: string; created_at: string; expires_at: string };

/**
 * Reads all three tables in one read-only, repeatable-read transaction so the
 * snapshot is consistent. Columns are listed explicitly: token_hash,
 * accepted_*, and revoked_at are never selected.
 */
export async function assembleSnapshot(db: Pick<Database, "connect">, now: Date): Promise<BackupSnapshot> {
  const client = await db.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const lockers = await client.query<LockerRow>("SELECT owner_id, state_json, version, updated_at FROM lockers ORDER BY owner_id");
    const members = await client.query<MemberRow>("SELECT locker_id, user_id, role, invited_by, created_at FROM locker_members ORDER BY locker_id, user_id");
    const invites = await client.query<InviteRow>(
      "SELECT id, locker_id, email, role, invited_by, created_at, expires_at FROM locker_invites WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $1 ORDER BY locker_id, id",
      [now.toISOString()],
    );
    await client.query("COMMIT");
    const snapshot: BackupSnapshot = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      createdAt: now.toISOString(),
      counts: { lockers: lockers.rows.length, lockerMembers: members.rows.length, lockerInvites: invites.rows.length },
      lockers: lockers.rows.map(row => ({ ownerId: row.owner_id, stateJson: row.state_json, version: Number(row.version), updatedAt: row.updated_at })),
      lockerMembers: members.rows.map(row => ({ lockerId: row.locker_id, userId: row.user_id, role: row.role, invitedBy: row.invited_by, createdAt: row.created_at })),
      lockerInvites: invites.rows.map(row => ({ id: row.id, lockerId: row.locker_id, email: row.email, role: row.role, invitedBy: row.invited_by, createdAt: row.created_at, expiresAt: row.expires_at })),
    };
    return snapshot;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
}

/**
 * Takes today's snapshot, writes it (overwriting a same-day run), then prunes
 * keys older than the retention window. Pruning only happens after a
 * successful write. `log` receives counts and durations only.
 */
export async function runBackup(options: { db: Pick<Database, "connect">; store: BackupBlobStore; now?: () => Date; log?: (entry: Record<string, unknown>) => void; retentionDays?: number }): Promise<BackupResult> {
  const now = options.now ?? (() => new Date());
  const clock = (): number => performance.now();
  const started = clock();
  const takenAt = now();
  const snapshot = await assembleSnapshot(options.db, takenAt);
  const snapshotDone = clock();
  await options.store.set(backupKey(takenAt), JSON.stringify(snapshot));
  const writeDone = clock();
  const { blobs } = await options.store.list({ prefix: BACKUP_PREFIX });
  const keys = blobs.map(blob => blob.key);
  if (!keys.includes(backupKey(takenAt))) keys.push(backupKey(takenAt));
  const doomed = selectKeysToPrune(keys, takenAt, options.retentionDays);
  for (const key of doomed) await options.store.delete(key);
  const finished = clock();
  const ms = (value: number): number => Math.round(value);
  const result: BackupResult = {
    counts: snapshot.counts,
    kept: keys.filter(key => KEY_PATTERN.test(key)).length - doomed.length,
    pruned: doomed.length,
    durationMs: { snapshot: ms(snapshotDone - started), write: ms(writeDone - snapshotDone), prune: ms(finished - writeDone), total: ms(finished - started) },
  };
  options.log?.({ event: "backup.completed", ...result });
  return result;
}
