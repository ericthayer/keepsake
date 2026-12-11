import test from "node:test";
import assert from "node:assert/strict";
import { handleApi, type Owner } from "../lib/server/api-handler";
import { emptyLocker } from "../lib/locker";
import { fixture } from "./helpers/postgres";

const owner: Owner = { id: "owner-a", email: "owner@example.com" };
const mom: Owner = { id: "member-b", email: "Mom@Example.com", name: "  Mom Rivera  " };
const stranger: Owner = { id: "stranger-c", email: "stranger@example.com" };

function request(path: string, method = "GET", body?: unknown) {
  return new Request(`https://keepsake.example${path}`, { method, headers: { "Content-Type": "application/json", Origin: "https://keepsake.example" }, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function call(f: Awaited<ReturnType<typeof fixture>>, user: Owner, path: string, method = "GET", body?: unknown) {
  const response = await handleApi(request(path, method, body), user, () => f.store);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}
async function invite(f: Awaited<ReturnType<typeof fixture>>, role: "editor" | "viewer", email = "mom@example.com") {
  const created = await call(f, owner, "/api/locker-sharing", "POST", { email, role });
  assert.equal(created.status, 201);
  return created.body as { id: string; token: string; acceptUrl: string };
}

test("non-members cannot read, write or inspect someone else's locker", async () => {
  const f = await fixture();
  try {
    await f.store.save("owner-a", { ...emptyLocker, message: "Private" }, 0);
    assert.equal((await call(f, stranger, "/api/locker?locker=owner-a")).status, 404);
    assert.equal((await call(f, stranger, "/api/locker?locker=owner-a", "PUT", { locker: emptyLocker, version: 1 })).status, 404);
    assert.equal((await call(f, stranger, "/api/locker-sharing?locker=owner-a")).status, 404);
    assert.equal((await call(f, stranger, "/api/locker-sharing?locker=owner-a", "POST", { email: "x@example.com", role: "editor" })).status, 404);
    assert.equal((await f.store.read("owner-a")).locker?.message, "Private");
  } finally { await f.pg.close(); }
});

test("invites are email-bound, single-use and stored only as a hash", async () => {
  const f = await fixture();
  try {
    const created = await invite(f, "viewer");
    assert.ok(created.acceptUrl.startsWith("https://keepsake.example/?invite=ksi_"));
    assert.ok(!JSON.stringify((await f.pg.query("SELECT * FROM locker_invites")).rows).includes(created.token));
    assert.ok(!JSON.stringify((await call(f, owner, "/api/locker-sharing")).body).includes(created.token));
    assert.equal((await call(f, stranger, "/api/locker-invites/accept", "POST", { token: created.token })).status, 404);
    const accepted = await call(f, mom, "/api/locker-invites/accept", "POST", { token: created.token });
    assert.deepEqual(accepted.body, { lockerId: "owner-a", role: "viewer", alreadyAccepted: false });
    assert.equal((await call(f, mom, "/api/locker-invites/accept", "POST", { token: created.token })).body.alreadyAccepted, true);
    const { body } = await call(f, mom, "/api/lockers");
    assert.deepEqual(body.lockers, [{ id: "member-b", role: "owner", ownerName: "Mom Rivera" }, { id: "owner-a", role: "viewer", ownerName: null }]);
  } finally { await f.pg.close(); }
});

test("viewers can read but not write; editors can write; only the owner manages sharing", async () => {
  const f = await fixture();
  try {
    await call(f, mom, "/api/locker-invites/accept", "POST", { token: (await invite(f, "viewer")).token });
    assert.equal((await call(f, mom, "/api/locker?locker=owner-a")).status, 200);
    assert.equal((await call(f, mom, "/api/locker?locker=owner-a", "PUT", { locker: emptyLocker, version: 0 })).status, 403);
    const editor: Owner = { id: "member-d", email: "dad@example.com" };
    await call(f, editor, "/api/locker-invites/accept", "POST", { token: (await invite(f, "editor", "dad@example.com")).token });
    assert.equal((await call(f, editor, "/api/locker?locker=owner-a", "PUT", { locker: { ...emptyLocker, message: "From Dad" }, version: 0 })).status, 200);
    assert.equal((await f.store.read("owner-a")).locker?.message, "From Dad");
    assert.equal((await call(f, editor, "/api/locker-sharing?locker=owner-a")).status, 403);
    assert.equal((await call(f, editor, "/api/locker-sharing?locker=owner-a", "POST", { email: "x@example.com", role: "editor" })).status, 403);
    assert.equal((await call(f, editor, "/api/locker-sharing?locker=owner-a", "DELETE", { userId: "member-b" })).status, 403);
    const sharing = await call(f, owner, "/api/locker-sharing");
    assert.equal((sharing.body.members as unknown[]).length, 2);
  } finally { await f.pg.close(); }
});

test("removal and revocation take effect immediately; members can leave", async () => {
  const f = await fixture();
  try {
    await call(f, mom, "/api/locker-invites/accept", "POST", { token: (await invite(f, "editor")).token });
    assert.equal((await call(f, owner, "/api/locker-sharing", "DELETE", { userId: "member-b" })).status, 200);
    assert.equal((await call(f, mom, "/api/locker?locker=owner-a")).status, 404);
    const pending = await invite(f, "viewer");
    assert.equal((await call(f, owner, "/api/locker-sharing", "DELETE", { inviteId: pending.id })).status, 200);
    assert.equal((await call(f, mom, "/api/locker-invites/accept", "POST", { token: pending.token })).status, 404);
    await call(f, mom, "/api/locker-invites/accept", "POST", { token: (await invite(f, "viewer")).token });
    assert.equal((await call(f, mom, "/api/locker-sharing?locker=owner-a", "DELETE", { userId: "member-b" })).status, 200);
    assert.equal((await call(f, mom, "/api/locker?locker=owner-a")).status, 404);
  } finally { await f.pg.close(); }
});

test("expired invites cannot be accepted and owners cannot invite themselves", async () => {
  const f = await fixture();
  try {
    const created = await invite(f, "viewer");
    await f.pg.query("UPDATE locker_invites SET expires_at = '2000-01-01T00:00:00.000Z'");
    assert.equal((await call(f, mom, "/api/locker-invites/accept", "POST", { token: created.token })).status, 410);
    assert.equal((await call(f, owner, "/api/locker-sharing", "POST", { email: "OWNER@example.com", role: "editor" })).status, 400);
  } finally { await f.pg.close(); }
});

test("sharing lists member emails and names captured at accept time", async () => {
  const f = await fixture();
  try {
    await call(f, mom, "/api/locker-invites/accept", "POST", { token: (await invite(f, "viewer")).token });
    const unnamed: Owner = { id: "member-d", email: "dad@example.com", name: "   " };
    await call(f, unnamed, "/api/locker-invites/accept", "POST", { token: (await invite(f, "editor", "dad@example.com")).token });
    const { body } = await call(f, owner, "/api/locker-sharing");
    const members = body.members as Array<Record<string, unknown>>;
    assert.deepEqual(members.map(({ user_id, role, email, name }) => ({ user_id, role, email, name })), [
      { user_id: "member-b", role: "viewer", email: "mom@example.com", name: "Mom Rivera" },
      { user_id: "member-d", role: "editor", email: "dad@example.com", name: null },
    ]);
    assert.equal(typeof members[0].created_at, "string");
  } finally { await f.pg.close(); }
});

test("members added before names were stored still list with null email and name", async () => {
  const f = await fixture();
  try {
    await f.pg.query("INSERT INTO lockers (owner_id, updated_at) VALUES ('owner-a', '2026-01-01T00:00:00.000Z')");
    await f.pg.query("INSERT INTO locker_members (locker_id, user_id, role, invited_by, created_at) VALUES ('owner-a', 'legacy-e', 'viewer', 'owner-a', '2026-01-01T00:00:00.000Z')");
    const { status, body } = await call(f, owner, "/api/locker-sharing");
    assert.equal(status, 200);
    assert.deepEqual(body.members, [{ user_id: "legacy-e", role: "viewer", created_at: "2026-01-01T00:00:00.000Z", email: null, name: null }]);
    const legacy: Owner = { id: "legacy-e", email: "legacy@example.com" };
    assert.deepEqual((await call(f, legacy, "/api/lockers")).body.lockers, [{ id: "legacy-e", role: "owner", ownerName: null }, { id: "owner-a", role: "viewer", ownerName: null }]);
  } finally { await f.pg.close(); }
});

test("the owner's name is recorded on their own read and write without changing the version", async () => {
  const f = await fixture();
  try {
    const named: Owner = { ...owner, name: "Ana Rivera" };
    await call(f, mom, "/api/locker-invites/accept", "POST", { token: (await invite(f, "editor")).token });
    const lockers = async () => (await call(f, mom, "/api/lockers")).body.lockers as Array<Record<string, unknown>>;
    assert.equal((await lockers())[1].ownerName, null);

    // A member's read never records their name as the owner's.
    assert.equal((await call(f, mom, "/api/locker?locker=owner-a")).status, 200);
    assert.equal((await lockers())[1].ownerName, null);

    const row = async () => (await f.pg.query<{ owner_name: string | null; version: number; updated_at: string }>("SELECT owner_name, version, updated_at FROM lockers WHERE owner_id = 'owner-a'")).rows[0];
    const before = await row();
    assert.equal((await call(f, named, "/api/locker")).status, 200);
    const afterRead = await row();
    assert.deepEqual(afterRead, { ...before, owner_name: "Ana Rivera" });
    assert.deepEqual(await lockers(), [{ id: "member-b", role: "owner", ownerName: "Mom Rivera" }, { id: "owner-a", role: "editor", ownerName: "Ana Rivera" }]);

    // An unchanged name causes no write: the row's system xmin stays the same.
    const xmin = async () => (await f.pg.query<{ xmin: string }>("SELECT xmin::text AS xmin FROM lockers WHERE owner_id = 'owner-a'")).rows[0].xmin;
    const stable = await xmin();
    await call(f, named, "/api/locker");
    assert.equal(await xmin(), stable);

    // A write records a renamed owner; the version moves only because of the save itself.
    const renamed: Owner = { ...owner, name: "Ana R." };
    const saved = await call(f, renamed, "/api/locker", "PUT", { locker: { ...emptyLocker, message: "Hi" }, version: 0 });
    assert.deepEqual(saved.body, { version: 1 });
    assert.equal((await row()).owner_name, "Ana R.");
    assert.equal((await lockers())[1].ownerName, "Ana R.");

    // An editor's write does not overwrite the owner's name.
    assert.equal((await call(f, mom, "/api/locker?locker=owner-a", "PUT", { locker: emptyLocker, version: 1 })).status, 200);
    assert.equal((await row()).owner_name, "Ana R.");
  } finally { await f.pg.close(); }
});
