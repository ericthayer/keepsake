import test from "node:test";
import assert from "node:assert/strict";
import { chooseLocker, fetchLockers, leaveLocker, lockerLabel, lockerListSchema, lockerName, lockerPermissions, lockerQuery, roleLabel, type LockerEntry } from "../lib/locker-roles";

test("viewers cannot edit; editors cannot share, manage agents, or restore; owners can do everything but leave", () => {
  assert.deepEqual(lockerPermissions("viewer"), { canEdit: false, canShare: false, canManageAgent: false, canRestore: false, canExploreExample: false, canLeave: true });
  assert.deepEqual(lockerPermissions("editor"), { canEdit: true, canShare: false, canManageAgent: false, canRestore: false, canExploreExample: false, canLeave: true });
  assert.deepEqual(lockerPermissions("owner"), { canEdit: true, canShare: true, canManageAgent: true, canRestore: true, canExploreExample: true, canLeave: false });
});

test("locker labels use the owner name, then fall back by role", () => {
  assert.equal(lockerLabel({ role: "viewer", ownerName: "Mom" }), "Mom’s locker, Viewer");
  assert.equal(lockerName({ role: "owner" }), "Your locker");
  assert.equal(lockerName({ role: "owner", ownerName: null }), "Your locker");
  assert.equal(lockerName({ role: "editor", ownerName: "  " }), "Shared locker");
  assert.equal(lockerLabel({ role: "editor" }), "Shared locker, Editor");
  assert.equal(roleLabel("owner"), "Owner");
});

test("lockerQuery encodes the locker id and omits it when absent", () => {
  assert.equal(lockerQuery(undefined), "");
  assert.equal(lockerQuery("a b&c"), "?locker=a%20b%26c");
});

test("chooseLocker keeps a remembered locker only while the caller still has access", () => {
  const lockers: LockerEntry[] = [{ id: "me", role: "owner" }, { id: "mom", role: "viewer", ownerName: "Mom" }];
  assert.equal(chooseLocker(lockers, "mom")?.id, "mom");
  assert.equal(chooseLocker(lockers, "gone")?.id, "me");
  assert.equal(chooseLocker(lockers, null)?.id, "me");
  assert.equal(chooseLocker([{ id: "mom", role: "editor" }], null)?.id, "mom");
  assert.equal(chooseLocker([], "mom"), null);
});

test("the locker list accepts entries with or without ownerName and rejects unknown roles", () => {
  assert.deepEqual(lockerListSchema.parse({ lockers: [{ id: "me", role: "owner" }, { id: "mom", role: "viewer", ownerName: null }] }).lockers.map(l => l.id), ["me", "mom"]);
  assert.throws(() => lockerListSchema.parse({ lockers: [{ id: "x", role: "admin" }] }));
});

test("fetchLockers and leaveLocker call the sharing API with the selected locker", async t => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const responses = [new Response(JSON.stringify({ lockers: [{ id: "me", role: "owner", ownerName: "Ann" }] })), new Response(JSON.stringify({ removed: true })), new Response(JSON.stringify({ error: "Member not found." }), { status: 404 })];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => { calls.push({ url, init }); return responses.shift()!; });
  assert.deepEqual(await fetchLockers(), [{ id: "me", role: "owner", ownerName: "Ann" }]);
  await leaveLocker("mom", "me");
  assert.equal(calls[1].url, "/api/locker-sharing?locker=mom");
  assert.equal(calls[1].init?.method, "DELETE");
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { userId: "me" });
  await assert.rejects(leaveLocker("mom", "me"), /Member not found/);
});
