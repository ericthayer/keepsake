import test from "node:test";
import assert from "node:assert/strict";
import { SharingError, createShareInvite, fetchSharing, invitableContacts, inviteLink, memberDisplayName, removeShareMember, revokeShareInvite, shareRoleLabel, type SharingState } from "../lib/sharing-client";

test("inviteLink puts the token in the hash of /invite", () => {
  assert.equal(inviteLink("https://keep5ake.netlify.app", "ksi_abc-_123"), "https://keep5ake.netlify.app/invite#ksi_abc-_123");
});

test("memberDisplayName falls back from name to email to Family member", () => {
  assert.equal(memberDisplayName({ name: "Ann Lee", email: "ann@example.com" }), "Ann Lee");
  assert.equal(memberDisplayName({ name: "  ", email: "ann@example.com" }), "ann@example.com");
  assert.equal(memberDisplayName({ name: null, email: null }), "Family member");
  assert.equal(shareRoleLabel("viewer"), "Viewer");
  assert.equal(shareRoleLabel("editor"), "Editor");
});

test("invitableContacts skips contacts without email and people already invited or with access", () => {
  const contacts = [{ id: "1", email: "" }, { id: "2", email: "Ann@Example.com" }, { id: "3", email: "bo@example.com" }, { id: "4", email: "cy@example.com" }];
  const sharing: SharingState = {
    members: [{ user_id: "u1", role: "viewer", created_at: "2026-12-01T00:00:00.000Z", email: "ann@example.com", name: null }, { user_id: "u2", role: "editor", created_at: "2026-12-01T00:00:00.000Z", email: null, name: "No email" }],
    invites: [{ id: "i1", email: "bo@example.com", role: "editor", created_at: "2026-12-01T00:00:00.000Z", expires_at: "2026-12-08T00:00:00.000Z" }],
  };
  assert.deepEqual(invitableContacts(contacts, sharing).map(c => c.id), ["4"]);
  assert.deepEqual(invitableContacts(contacts, null).map(c => c.id), ["2", "3", "4"]);
});

test("sharing requests target the selected locker and surface the server's error and code", async t => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const invite = { id: "i1", email: "mom@example.com", role: "viewer", created_at: "2026-12-11T00:00:00.000Z", expires_at: "2026-12-18T00:00:00.000Z" };
  const responses = [
    new Response(JSON.stringify({ members: [], invites: [invite] })),
    new Response(JSON.stringify({ ...invite, token: "ksi_token", acceptUrl: "https://x/?invite=ksi_token" }), { status: 201 }),
    new Response(JSON.stringify({ error: "Remove a member or invite before adding another.", code: "SHARE_LIMIT" }), { status: 429 }),
    new Response(JSON.stringify({ removed: true })),
    new Response(JSON.stringify({ removed: true })),
    new Response("not json", { status: 503 }),
  ];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => { calls.push({ url, init }); return responses.shift()!; });

  assert.deepEqual(await fetchSharing("me"), { members: [], invites: [invite] });
  assert.equal(calls[0].url, "/api/locker-sharing?locker=me");

  const created = await createShareInvite(" mom@example.com ", "viewer");
  assert.equal(created.token, "ksi_token");
  assert.equal(calls[1].url, "/api/locker-sharing");
  assert.equal(calls[1].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { email: "mom@example.com", role: "viewer" });

  await assert.rejects(createShareInvite("x@example.com", "editor"), (error: unknown) => error instanceof SharingError && error.status === 429 && error.code === "SHARE_LIMIT" && /Remove a member/.test(error.message));

  await revokeShareInvite("i1");
  assert.deepEqual(JSON.parse(String(calls[3].init?.body)), { inviteId: "i1" });
  await removeShareMember("u1");
  assert.equal(calls[4].init?.method, "DELETE");
  assert.deepEqual(JSON.parse(String(calls[4].init?.body)), { userId: "u1" });

  await assert.rejects(fetchSharing(), /Could not load who has access/);
});
