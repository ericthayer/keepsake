import test from "node:test";
import assert from "node:assert/strict";
import { lockerSchema, emptyLocker } from "../lib/locker";
import { assembleSnapshot, backupKey, backupStoreName, runBackup, selectKeysToPrune, BACKUP_FORMAT, BACKUP_VERSION, type BackupBlobStore, type BackupSnapshot } from "../lib/server/backup";
import { fixture } from "./helpers/postgres";

const NOW = new Date("2026-12-11T09:00:03.000Z");

async function seed(f: Awaited<ReturnType<typeof fixture>>): Promise<void> {
  await f.store.save("owner-a", { ...emptyLocker, message: "Call the lawyer first." }, 0);
  await f.pg.query("INSERT INTO lockers (owner_id, updated_at) VALUES ('owner-b', '2026-12-01T00:00:00.000Z')");
  await f.pg.query("INSERT INTO locker_members (locker_id, user_id, role, invited_by, created_at) VALUES ('owner-a', 'member-1', 'viewer', 'owner-a', '2026-12-01T00:00:00.000Z')");
  const invite = "INSERT INTO locker_invites (id, locker_id, email, role, token_hash, invited_by, created_at, expires_at, accepted_at, accepted_by, revoked_at) VALUES ($1, 'owner-a', $2, 'editor', $3, 'owner-a', '2026-12-10T00:00:00.000Z', $4, $5, $6, $7)";
  await f.pg.query(invite, ["inv-open", "open@example.com", "SECRET-HASH-open", "2026-12-17T00:00:00.000Z", null, null, null]);
  await f.pg.query(invite, ["inv-accepted", "accepted@example.com", "SECRET-HASH-accepted", "2026-12-17T00:00:00.000Z", "2026-12-10T01:00:00.000Z", "member-1", null]);
  await f.pg.query(invite, ["inv-revoked", "revoked@example.com", "SECRET-HASH-revoked", "2026-12-17T00:00:00.000Z", null, null, "2026-12-10T02:00:00.000Z"]);
  await f.pg.query(invite, ["inv-expired", "expired@example.com", "SECRET-HASH-expired", "2026-12-11T09:00:00.000Z", null, null, null]);
  await f.pg.query("INSERT INTO agent_api_keys (id, owner_id, name, key_hash, created_at) VALUES ('key-1', 'owner-a', 'AGENT-KEY-NAME', 'SECRET-KEY-HASH', '2026-12-01T00:00:00.000Z')");
  await f.pg.query("INSERT INTO agent_proposals (id, owner_id, candidate_json, preview_json, expected_version, created_at, expires_at) VALUES ('prop-1', 'owner-a', '\"PROPOSAL-CANDIDATE\"', '\"PROPOSAL-PREVIEW\"', 1, '2026-12-11T00:00:00.000Z', '2026-12-12T00:00:00.000Z')");
}

function memoryStore(initial: string[] = []): BackupBlobStore & { blobs: Map<string, string> } {
  const blobs = new Map(initial.map(key => [key, "{}"]));
  return {
    blobs,
    async set(key, value) { blobs.set(key, value); },
    async list({ prefix }) { return { blobs: [...blobs.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })) }; },
    async delete(key) { blobs.delete(key); },
  };
}

test("snapshots hold lockers, members and open invites only, never secrets or agent data", async () => {
  const f = await fixture();
  try {
    await seed(f);
    const snapshot = await assembleSnapshot(f.store.db, NOW);
    assert.equal(snapshot.format, BACKUP_FORMAT);
    assert.equal(snapshot.version, BACKUP_VERSION);
    assert.equal(snapshot.createdAt, NOW.toISOString());
    assert.deepEqual(snapshot.counts, { lockers: 2, lockerMembers: 1, lockerInvites: 1 });
    assert.deepEqual(snapshot.lockers.map(l => [l.ownerId, l.version]), [["owner-a", 1], ["owner-b", 0]]);
    assert.equal(snapshot.lockers[1].stateJson, null);
    assert.deepEqual(snapshot.lockerInvites.map(i => i.id), ["inv-open"]);
    assert.deepEqual(Object.keys(snapshot.lockerInvites[0]).sort(), ["createdAt", "email", "expiresAt", "id", "invitedBy", "lockerId", "role"]);
    const json = JSON.stringify(snapshot);
    for (const secret of ["SECRET-", "token_hash", "tokenHash", "AGENT-KEY-NAME", "key-1", "PROPOSAL-", "prop-1", "accepted@", "revoked@", "expired@"]) assert.ok(!json.includes(secret), `snapshot must not contain ${secret}`);
  } finally { await f.pg.close(); }
});

test("a locker's saved state restores through the app's version 1 import format", async () => {
  const f = await fixture();
  try {
    await seed(f);
    const snapshot = JSON.parse(JSON.stringify(await assembleSnapshot(f.store.db, NOW))) as BackupSnapshot;
    const saved = snapshot.lockers.find(l => l.ownerId === "owner-a");
    assert.ok(saved?.stateJson);
    // Mirrors the jq command in docs/BACKUPS.md and the checks in importLocker().
    const importFile = { format: "keepsake-backup", schemaVersion: 1, locker: JSON.parse(saved.stateJson) as unknown };
    assert.deepEqual(lockerSchema.parse(importFile.locker), (await f.store.read("owner-a")).locker);
  } finally { await f.pg.close(); }
});

test("backup keys are one per UTC day", () => {
  assert.equal(backupKey(NOW), "backups/2026-12-11.json");
  assert.equal(backupKey(new Date("2026-12-31T23:59:59.999Z")), "backups/2026-12-31.json");
  assert.equal(backupKey(new Date("2027-01-01T00:00:00.000Z")), "backups/2027-01-01.json");
});

test("pruning keeps the last 30 UTC days and ignores unrelated or future keys", () => {
  const keys = ["backups/2026-11-11.json", "backups/2026-11-12.json", "backups/2026-10-01.json", "backups/2026-12-11.json", "backups/2027-01-01.json", "backups/notes.txt", "backups/2020-01-01.json.bak", "other/2020-01-01.json"];
  assert.deepEqual(selectKeysToPrune(keys, NOW), ["backups/2026-10-01.json", "backups/2026-11-11.json"]);
  assert.deepEqual(selectKeysToPrune(keys, new Date("2026-12-11T00:00:00.000Z")), ["backups/2026-10-01.json", "backups/2026-11-11.json"]);
  assert.deepEqual(selectKeysToPrune(["backups/2026-12-10.json"], NOW, 1), ["backups/2026-12-10.json"]);
  assert.throws(() => selectKeysToPrune(keys, NOW, 0), RangeError);
});

test("previews write to their own store, never the production store", () => {
  assert.equal(backupStoreName("production"), "keepsake-backups");
  assert.equal(backupStoreName("deploy-preview"), "keepsake-backups-deploy-preview");
  assert.equal(backupStoreName("branch-deploy"), "keepsake-backups-branch-deploy");
  assert.notEqual(backupStoreName("dev"), backupStoreName("production"));
});

test("a run writes today's blob, prunes after writing and logs counts only", async () => {
  const f = await fixture();
  try {
    await seed(f);
    const store = memoryStore(["backups/2026-11-01.json", "backups/2026-11-12.json", "backups/2026-12-11.json"]);
    const logs: string[] = [];
    const result = await runBackup({ db: f.store.db, store, now: () => NOW, log: entry => logs.push(JSON.stringify(entry)) });
    assert.deepEqual([...store.blobs.keys()].sort(), ["backups/2026-11-12.json", "backups/2026-12-11.json"]);
    const written = JSON.parse(store.blobs.get("backups/2026-12-11.json") ?? "") as BackupSnapshot;
    assert.deepEqual(written.counts, { lockers: 2, lockerMembers: 1, lockerInvites: 1 });
    assert.deepEqual({ kept: result.kept, pruned: result.pruned }, { kept: 2, pruned: 1 });
    assert.equal(logs.length, 1);
    for (const leak of ["owner-", "member-1", "inv-", "@example.com", "lawyer", "backups/"]) assert.ok(!logs[0].includes(leak), `log must not contain ${leak}`);
    assert.match(logs[0], /"lockers":2/);
    assert.match(logs[0], /"total":\d+/);
  } finally { await f.pg.close(); }
});

test("a failed write prunes nothing", async () => {
  const f = await fixture();
  try {
    await seed(f);
    const store = memoryStore(["backups/2026-01-01.json"]);
    store.set = async () => { throw new Error("blobs unavailable"); };
    await assert.rejects(() => runBackup({ db: f.store.db, store, now: () => NOW }), /blobs unavailable/);
    assert.deepEqual([...store.blobs.keys()], ["backups/2026-01-01.json"]);
  } finally { await f.pg.close(); }
});
