/**
 * Access-control matrix for every /api route (K-09, issue #19).
 *
 * Each matrix row is one route + method. The real `handleApi` is driven once per
 * actor against owner-a's locker (`?locker=owner-a` where the route takes it):
 *
 *   owner     owns the locker
 *   editor    accepted an editor invite
 *   viewer    accepted a viewer invite
 *   removed   accepted an invite, then the owner removed them
 *   stranger  signed in, never a member
 *   anonymous no Identity session (user = null)
 *
 * The database is wiped and reseeded through the API before every cell, so a
 * write in one cell can never change the outcome of another.
 *
 * Route guard: the last tests parse `lib/server/api-handler.ts` and fail when a
 * route/method there has no row in MATRIX (or a row no longer has a route).
 * When you add a route, add a row here with the status every actor must get.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleApi, type Owner } from "../lib/server/api-handler";
import { handleRemoteMcp } from "../lib/server/mcp-handler";
import { createInvite } from "../lib/server/sharing";
import { emptyLocker } from "../lib/locker";
import { fixture } from "./helpers/postgres";

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Method = "GET" | "PUT" | "POST" | "DELETE";
type RouteKey = `${Method} /${string}`;
type SignedIn = "owner" | "editor" | "viewer" | "removed" | "stranger";
type Actor = SignedIn | "anonymous";
type Result = { status: number; body: Record<string, unknown>; text: string };
type Seed = { version: number; ownerKeyId: string; pendingInviteId: string };
type Ctx = { f: Fixture; seed: Seed; actor: Actor; user: Owner | null };
type Row = {
  /** Status each actor must get. */
  expect: Record<Actor, number>;
  /** Query string and JSON body for this actor's request. */
  build?: (ctx: Ctx) => Promise<{ query?: string; body?: unknown }> | { query?: string; body?: unknown };
  /** Extra assertions on the response and the database afterwards. */
  check?: (ctx: Ctx, result: Result) => Promise<void> | void;
};

const ORIGIN = "https://keepsake.example";
const LOCKER = "owner-a";
const NOTE = "Owner private note 7f3c";
const PENDING_EMAIL = "pending-invitee@example.com";
const ACTORS: Actor[] = ["owner", "editor", "viewer", "removed", "stranger", "anonymous"];
const USERS: Record<SignedIn, Owner> = {
  owner: { id: LOCKER, email: "owner@example.com" },
  editor: { id: "member-editor", email: "editor@example.com" },
  viewer: { id: "member-viewer", email: "viewer@example.com" },
  removed: { id: "member-removed", email: "removed@example.com" },
  stranger: { id: "stranger-s", email: "stranger@example.com" },
};
/** A second viewer that the sharing DELETE row tries to remove. */
const BYSTANDER: Owner = { id: "member-bystander", email: "bystander@example.com" };
const MEMBERS_ONLY = { owner: 200, editor: 200, viewer: 200, removed: 404, stranger: 404, anonymous: 401 };
const EVERY_SIGNED_IN = (status: number) => ({ owner: status, editor: status, viewer: status, removed: status, stranger: status, anonymous: 401 });
const SCOPED = { query: `?locker=${LOCKER}` };

function request(path: string, method: string, body?: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}${path}`, { method, headers: { "Content-Type": "application/json", Origin: origin }, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function call(f: Fixture, user: Owner | null, path: string, method: string = "GET", body?: unknown, origin?: string): Promise<Result> {
  const response = await handleApi(request(path, method, body, origin), user, () => f.store);
  const text = await response.text();
  return { status: response.status, text, body: text ? JSON.parse(text) as Record<string, unknown> : {} };
}
async function callAnonymously(path: string, method: string, body?: unknown): Promise<Result> {
  const response = await handleApi(request(path, method, body), null, () => { throw new Error("Anonymous requests must not reach the database."); });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as Record<string, unknown> };
}
async function memberRole(f: Fixture, userId: string): Promise<string | undefined> {
  const { rows: [row] } = await f.pg.query<{ role: string }>("SELECT role FROM locker_members WHERE locker_id = $1 AND user_id = $2", [LOCKER, userId]);
  return row?.role;
}

/** Wipe every table (including ones added by later migrations) and rebuild the shared starting state through the API. */
async function reset(f: Fixture): Promise<Seed> {
  const { rows } = await f.pg.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
  if (rows.length) await f.pg.exec(`TRUNCATE ${rows.map(row => `"${row.tablename}"`).join(", ")} CASCADE`);
  const owner = USERS.owner;
  const expectStatus = (result: Result, status: number, step: string): Result => { assert.equal(result.status, status, `seed step "${step}" returned ${result.status}: ${result.text}`); return result; };
  const saved = expectStatus(await call(f, owner, "/api/locker", "PUT", { locker: { ...emptyLocker, message: NOTE }, version: 0 }), 200, "owner saves");
  const join = async (user: Owner, role: "editor" | "viewer"): Promise<void> => {
    const invite = expectStatus(await call(f, owner, "/api/locker-sharing", "POST", { email: user.email, role }), 201, `invite ${user.id}`);
    expectStatus(await call(f, user, "/api/locker-invites/accept", "POST", { token: invite.body.token }), 200, `${user.id} accepts`);
  };
  await join(USERS.editor, "editor");
  await join(USERS.viewer, "viewer");
  await join(USERS.removed, "editor");
  await join(BYSTANDER, "viewer");
  expectStatus(await call(f, owner, "/api/locker-sharing", "DELETE", { userId: USERS.removed.id }), 200, "owner removes member");
  const pending = expectStatus(await call(f, owner, "/api/locker-sharing", "POST", { email: PENDING_EMAIL, role: "viewer" }), 201, "pending invite");
  const key = expectStatus(await call(f, owner, "/api/agent-keys", "POST", { name: "Owner agent" }), 201, "owner agent key");
  return { version: saved.body.version as number, ownerKeyId: key.body.id as string, pendingInviteId: pending.body.id as string };
}

function idAndRole(lockers: unknown): { id: string; role: string }[] {
  return (lockers as { id: string; role: string }[]).map(({ id, role }) => ({ id, role }));
}

const MATRIX: Record<RouteKey, Row> = {
  // Public by design (K-07): no session, no data, never touches a locker. The anonymous fixture here has no
  // database on purpose (it proves other routes refuse before touching one), so health answers 503 with
  // {ok:false} and nothing else. The anonymous 200 path is covered in tests/netlify.test.ts.
  "GET /api/health": {
    expect: { owner: 200, editor: 200, viewer: 200, removed: 200, stranger: 200, anonymous: 503 },
    check: (_ctx, result) => { assert.deepEqual(result.body, { ok: result.status === 200 }); },
  },
  "GET /api/session": {
    expect: EVERY_SIGNED_IN(200),
    check: ({ user }, result) => { assert.deepEqual(result.body, { user: { id: user!.id, name: "", email: user!.email } }); },
  },
  "GET /api/lockers": {
    expect: EVERY_SIGNED_IN(200),
    check: ({ actor, user }, result) => {
      const roles: Partial<Record<Actor, string>> = { editor: "editor", viewer: "viewer" };
      const expected = [{ id: user!.id, role: "owner" }, ...(roles[actor] ? [{ id: LOCKER, role: roles[actor] }] : [])];
      // Compare id and role only; display fields such as ownerName (K-03) are covered in sharing tests.
      assert.deepEqual(idAndRole(result.body.lockers), expected);
    },
  },
  "GET /api/locker": {
    expect: MEMBERS_ONLY,
    build: () => SCOPED,
    check: (_ctx, result) => { if (result.status === 200) assert.equal((result.body.locker as { message: string }).message, NOTE); },
  },
  "PUT /api/locker": {
    expect: { owner: 200, editor: 200, viewer: 403, removed: 404, stranger: 404, anonymous: 401 },
    build: ({ seed, actor }) => ({ ...SCOPED, body: { locker: { ...emptyLocker, message: `written by ${actor}` }, version: seed.version } }),
    check: async ({ f, actor }, result) => {
      assert.equal((await f.store.read(LOCKER)).locker?.message, result.status === 200 ? `written by ${actor}` : NOTE);
    },
  },
  "GET /api/locker-sharing": {
    expect: { owner: 200, editor: 403, viewer: 403, removed: 404, stranger: 404, anonymous: 401 },
    build: () => SCOPED,
    check: (_ctx, result) => {
      if (result.status !== 200) return;
      assert.deepEqual((result.body.members as { user_id: string }[]).map(m => m.user_id).sort(), [USERS.editor.id, USERS.viewer.id, BYSTANDER.id].sort());
      assert.deepEqual((result.body.invites as { email: string }[]).map(i => i.email), [PENDING_EMAIL]);
    },
  },
  "POST /api/locker-sharing": {
    expect: { owner: 201, editor: 403, viewer: 403, removed: 404, stranger: 404, anonymous: 401 },
    build: () => ({ ...SCOPED, body: { email: "new-person@example.com", role: "editor" } }),
    check: async ({ f }, result) => {
      const { rows } = await f.pg.query("SELECT id FROM locker_invites WHERE email = 'new-person@example.com'");
      assert.equal(rows.length, result.status === 201 ? 1 : 0);
    },
  },
  "DELETE /api/locker-sharing": {
    expect: { owner: 200, editor: 403, viewer: 403, removed: 404, stranger: 404, anonymous: 401 },
    build: () => ({ ...SCOPED, body: { userId: BYSTANDER.id } }),
    check: async ({ f }, result) => { assert.equal(await memberRole(f, BYSTANDER.id), result.status === 200 ? undefined : "viewer"); },
  },
  "POST /api/locker-invites/accept": {
    // Each actor presents a fresh viewer invite addressed to their own email.
    // The owner hits OWN_LOCKER; everyone else (including a removed member) may join.
    expect: { owner: 400, editor: 200, viewer: 200, removed: 200, stranger: 200, anonymous: 401 },
    build: async ({ f, user }) => {
      if (!user) return { body: { token: `ksi_${"a".repeat(43)}` } };
      const invite = await createInvite(f.store, { lockerId: LOCKER, userId: LOCKER, role: "owner" }, user.email!, "viewer");
      return { body: { token: invite.token } };
    },
    check: async ({ f, actor, user }, result) => {
      if (actor === "owner") assert.equal(result.body.code, "OWN_LOCKER");
      // Accepting never lowers a role: the editor stays an editor.
      if (result.status === 200) assert.equal(await memberRole(f, user!.id), actor === "editor" ? "editor" : "viewer");
    },
  },
  "GET /api/locker-invites/pending": {
    // Pending invites are addressed by email, never by ?locker: each actor sees only invites to their own email.
    // The seed leaves one pending invite, for PENDING_EMAIL, which no actor has; tokens never appear.
    expect: EVERY_SIGNED_IN(200),
    build: async ({ f, actor, user }) => {
      if (actor === "stranger") await createInvite(f.store, { lockerId: LOCKER, userId: LOCKER, role: "owner" }, user!.email!, "editor");
      return SCOPED;
    },
    check: ({ actor }, result) => {
      const invites = result.body.invites as { lockerId: string; role: string }[];
      assert.deepEqual(invites.map(({ lockerId, role }) => ({ lockerId, role })), actor === "stranger" ? [{ lockerId: LOCKER, role: "editor" }] : []);
      assert.ok(!/token|ksi_/.test(result.text), "pending invites must never include a token or its hash");
    },
  },
  "POST /api/locker-invites/accept-pending": {
    // Like the token route: each actor presents the id of a fresh viewer invite to their own email.
    // Ids of invites addressed to someone else are refused (404) in tests/sharing.test.ts.
    expect: { owner: 400, editor: 200, viewer: 200, removed: 200, stranger: 200, anonymous: 401 },
    build: async ({ f, user, seed }) => {
      if (!user) return { body: { inviteId: seed.pendingInviteId } };
      const invite = await createInvite(f.store, { lockerId: LOCKER, userId: LOCKER, role: "owner" }, user.email!, "viewer");
      return { body: { inviteId: invite.id } };
    },
    check: async ({ f, actor, user }, result) => {
      if (actor === "owner") assert.equal(result.body.code, "OWN_LOCKER");
      // Accepting never lowers a role: the editor stays an editor.
      if (result.status === 200) assert.equal(await memberRole(f, user!.id), actor === "editor" ? "editor" : "viewer");
      if (result.status === 200) assert.equal(result.body.role, actor === "editor" ? "editor" : "viewer");
    },
  },
  "POST /api/agent": {
    // Agent tools are owner-scoped: ?locker is ignored, so nobody but the owner sees the owner's note.
    expect: EVERY_SIGNED_IN(200),
    build: () => ({ ...SCOPED, body: { name: "keepsake_get_family_guide", arguments: {} } }),
    check: ({ actor }, result) => {
      const content = result.body.structuredContent as { message?: string };
      assert.equal(content.message, actor === "owner" ? NOTE : "");
    },
  },
  "GET /api/agent-keys": {
    expect: EVERY_SIGNED_IN(200),
    check: ({ actor }, result) => { assert.equal((result.body.keys as unknown[]).length, actor === "owner" ? 1 : 0); },
  },
  "POST /api/agent-keys": {
    expect: EVERY_SIGNED_IN(201),
    build: () => ({ body: { name: "New agent" } }),
    check: async ({ f, user }, result) => {
      if (result.status !== 201) return;
      const { rows: [row] } = await f.pg.query<{ owner_id: string }>("SELECT owner_id FROM agent_api_keys WHERE id = $1", [result.body.id]);
      assert.equal(row.owner_id, user!.id);
    },
  },
  "DELETE /api/agent-keys": {
    // Everyone targets the owner's key; only the owner may revoke it.
    expect: { owner: 200, editor: 404, viewer: 404, removed: 404, stranger: 404, anonymous: 401 },
    build: ({ seed }) => ({ body: { id: seed.ownerKeyId } }),
    check: async ({ f, seed }, result) => {
      const { rows: [row] } = await f.pg.query<{ revoked_at: string | null }>("SELECT revoked_at FROM agent_api_keys WHERE id = $1", [seed.ownerKeyId]);
      assert.equal(row.revoked_at !== null, result.status === 200);
    },
  },
};

test("access matrix: every route and method returns the expected status for every actor", async t => {
  const f = await fixture();
  try {
    for (const [key, row] of Object.entries(MATRIX) as [RouteKey, Row][]) {
      const [method, path] = key.split(" ") as [Method, string];
      for (const actor of ACTORS) {
        await t.test(`${key} as ${actor} -> ${row.expect[actor]}`, async () => {
          const seed = await reset(f);
          const user = actor === "anonymous" ? null : USERS[actor];
          const ctx: Ctx = { f, seed, actor, user };
          const { query = "", body } = (await row.build?.(ctx)) ?? {};
          const result = user ? await call(f, user, `${path}${query}`, method, body) : await callAnonymously(`${path}${query}`, method, body);
          assert.equal(result.status, row.expect[actor], `${key} as ${actor}: expected ${row.expect[actor]}, got ${result.status} ${result.text}`);
          // Whatever the status, nothing of the owner's private data reaches a non-member.
          if (actor === "removed" || actor === "stranger" || actor === "anonymous") {
            assert.ok(!result.text.includes(NOTE) && !result.text.includes(PENDING_EMAIL), `${key} leaked owner data to ${actor}`);
          }
          // Anonymous requests are refused before any database access (the store here throws if touched).
          if (user) await row.check?.(ctx, result);
        });
      }
    }
  } finally { await f.pg.close(); }
});

test("every state-changing route rejects a cross-origin request before touching data", async () => {
  const f = await fixture();
  try {
    for (const key of Object.keys(MATRIX) as RouteKey[]) {
      const [method, path] = key.split(" ") as [Method, string];
      if (method === "GET") continue;
      const seed = await reset(f);
      const ctx: Ctx = { f, seed, actor: "owner", user: USERS.owner };
      const { query = "", body } = (await MATRIX[key].build?.(ctx)) ?? {};
      assert.equal((await call(f, USERS.owner, `${path}${query}`, method, body, "https://attacker.example")).status, 403, key);
    }
    assert.equal((await f.store.read(LOCKER)).locker?.message, NOTE);
    assert.equal((await call(f, USERS.owner, "/api/locker", "PATCH", {})).status, 405);
  } finally { await f.pg.close(); }
});

test("a removed member is denied on the very next request, and replaying their old invite does not restore access", async () => {
  const f = await fixture();
  try {
    await reset(f);
    const owner = USERS.owner, mom: Owner = { id: "member-mom", email: "mom@example.com" };
    const invite = await call(f, owner, "/api/locker-sharing", "POST", { email: mom.email, role: "editor" });
    assert.equal((await call(f, mom, "/api/locker-invites/accept", "POST", { token: invite.body.token })).status, 200);
    assert.equal((await call(f, mom, `/api/locker?locker=${LOCKER}`)).status, 200);
    const { version } = await f.store.read(LOCKER);
    assert.equal((await call(f, owner, "/api/locker-sharing", "DELETE", { userId: mom.id })).status, 200);

    assert.equal((await call(f, mom, `/api/locker?locker=${LOCKER}`)).status, 404);
    assert.equal((await call(f, mom, `/api/locker?locker=${LOCKER}`, "PUT", { locker: emptyLocker, version })).status, 404);
    assert.equal((await call(f, mom, `/api/locker-sharing?locker=${LOCKER}`)).status, 404);
    assert.equal((await call(f, mom, `/api/locker-sharing?locker=${LOCKER}`, "DELETE", { userId: mom.id })).status, 404);
    assert.deepEqual(idAndRole((await call(f, mom, "/api/lockers")).body.lockers), [{ id: mom.id, role: "owner" }]);

    // The used token is dead after removal: it answers 404 and does not re-create the membership.
    const replay = await call(f, mom, "/api/locker-invites/accept", "POST", { token: invite.body.token });
    assert.equal(replay.status, 404);
    assert.equal(await memberRole(f, mom.id), undefined);
    assert.equal((await call(f, mom, `/api/locker?locker=${LOCKER}`)).status, 404);
    assert.equal((await f.store.read(LOCKER)).locker?.message, NOTE);
  } finally { await f.pg.close(); }
});

test("revoked, expired and wrong-email invites grant nothing", async t => {
  const f = await fixture();
  try {
    const owner = USERS.owner, invitee: Owner = { id: "invitee-i", email: "invitee@example.com" };
    const fresh = async (): Promise<{ id: string; token: string }> => {
      const created = await call(f, owner, "/api/locker-sharing", "POST", { email: "Invitee@Example.com", role: "editor" });
      assert.equal(created.status, 201);
      return created.body as { id: string; token: string };
    };
    const assertNoAccess = async (user: Owner): Promise<void> => {
      assert.equal(await memberRole(f, user.id), undefined);
      assert.equal((await call(f, user, `/api/locker?locker=${LOCKER}`)).status, 404);
    };

    await t.test("revoked invite -> 404", async () => {
      await reset(f);
      const invite = await fresh();
      assert.equal((await call(f, owner, "/api/locker-sharing", "DELETE", { inviteId: invite.id })).status, 200);
      const result = await call(f, invitee, "/api/locker-invites/accept", "POST", { token: invite.token });
      assert.equal(result.status, 404);
      assert.equal(result.body.code, "NOT_FOUND");
      await assertNoAccess(invitee);
    });

    await t.test("expired invite -> 410", async () => {
      await reset(f);
      const invite = await fresh();
      await f.pg.query("UPDATE locker_invites SET expires_at = $1 WHERE id = $2", [new Date(Date.now() - 1000).toISOString(), invite.id]);
      const result = await call(f, invitee, "/api/locker-invites/accept", "POST", { token: invite.token });
      assert.equal(result.status, 410);
      assert.equal(result.body.code, "INVITE_EXPIRED");
      await assertNoAccess(invitee);
      // Expired invites also drop out of the owner's pending list.
      assert.ok(!((await call(f, owner, "/api/locker-sharing")).body.invites as { id: string }[]).some(i => i.id === invite.id));
    });

    await t.test("wrong-email, email-less and existing members' accounts -> 404", async () => {
      await reset(f);
      const invite = await fresh();
      for (const user of [USERS.stranger, USERS.viewer, USERS.removed, { id: "no-email-user" }] as Owner[]) {
        const result = await call(f, user, "/api/locker-invites/accept", "POST", { token: invite.token });
        assert.equal(result.status, 404, `${user.id} accepted someone else's invite`);
      }
      assert.equal(await memberRole(f, USERS.stranger.id), undefined);
      assert.equal(await memberRole(f, USERS.viewer.id), "viewer", "a failed accept must not change an existing role");
      assert.equal(await memberRole(f, USERS.removed.id), undefined);
      // The rightful invitee can still use it afterwards, exactly once per account.
      assert.equal((await call(f, invitee, "/api/locker-invites/accept", "POST", { token: invite.token })).status, 200);
      assert.equal(await memberRole(f, invitee.id), "editor");
      const sameEmailOtherAccount: Owner = { id: "invitee-second-account", email: invitee.email };
      assert.equal((await call(f, sameEmailOtherAccount, "/api/locker-invites/accept", "POST", { token: invite.token })).status, 404);
    });

    await t.test("malformed and unknown tokens -> 400 / 404", async () => {
      await reset(f);
      assert.equal((await call(f, invitee, "/api/locker-invites/accept", "POST", { token: "not-a-token" })).status, 400);
      assert.equal((await call(f, invitee, "/api/locker-invites/accept", "POST", { token: `ksi_${"b".repeat(43)}` })).status, 404);
      await assertNoAccess(invitee);
    });
  } finally { await f.pg.close(); }
});

test("members can leave, but a member's own agent key never reaches the shared locker over /mcp", async () => {
  const f = await fixture();
  try {
    await reset(f);
    for (const actor of ["editor", "viewer"] as const) {
      assert.equal((await call(f, USERS[actor], `/api/locker-sharing?locker=${LOCKER}`, "DELETE", { userId: USERS[actor].id })).status, 200);
      assert.equal(await memberRole(f, USERS[actor].id), undefined);
    }
    await reset(f);
    const key = await call(f, USERS.editor, "/api/agent-keys", "POST", { name: "Editor agent" });
    const mcp = (token: string | undefined): Request => {
      const r = request("/mcp", "POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "keepsake_get_family_guide", arguments: {} } });
      if (token) r.headers.set("Authorization", `Bearer ${token}`);
      return r;
    };
    assert.equal((await handleRemoteMcp(mcp(undefined), () => f.store)).status, 401);
    const response = await handleRemoteMcp(mcp(key.body.token as string), () => f.store);
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(!text.includes(NOTE), "an editor's agent key must only see the editor's own locker");
    assert.equal((await call(f, USERS.editor, "/api/agent-keys", "DELETE", { id: key.body.id })).status, 200);
    assert.equal((await handleRemoteMcp(mcp(key.body.token as string), () => f.store)).status, 401);
  } finally { await f.pg.close(); }
});

/**
 * Route guard. Parses api-handler.ts for `path === "/api/..."` checks and the
 * `request.method === "X"` checks that follow each one (up to the next path
 * check). A path with no method check answers any method, so it needs a GET row.
 * If this parser stops finding routes after a refactor, update it here rather
 * than deleting the guard.
 */
function routesInHandler(source: string): Set<RouteKey> {
  const routes = new Set<RouteKey>();
  const paths = [...source.matchAll(/(?:path|pathname) === "([^"]+)"/g)];
  paths.forEach((match, i) => {
    const segment = source.slice(match.index, paths[i + 1]?.index ?? source.length);
    const methods = [...segment.matchAll(/request\.method === "([A-Z]+)"/g)].map(m => m[1]);
    for (const method of methods.length ? methods : ["GET"]) routes.add(`${method} ${match[1]}` as RouteKey);
  });
  return routes;
}

test("route guard: every route in api-handler.ts has a matrix row, and every row has a route", () => {
  const source = readFileSync(join(process.cwd(), "lib/server/api-handler.ts"), "utf8");
  const routes = routesInHandler(source);
  assert.ok(routes.has("GET /api/locker") && routes.has("DELETE /api/locker-sharing"), "the route parser found no routes; update routesInHandler() in tests/access-matrix.test.ts");
  const literalPaths = new Set([...source.matchAll(/"(\/api\/[^"?]*)"/g)].map(m => m[1]));
  const parsedPaths = new Set([...routes].map(r => r.split(" ")[1]));
  const unparsed = [...literalPaths].filter(p => !parsedPaths.has(p));
  assert.deepEqual(unparsed, [], `api-handler.ts mentions ${unparsed.join(", ")} but not as \`path === "..."\`; update routesInHandler() in tests/access-matrix.test.ts so the matrix sees it`);
  const missing = [...routes].filter(r => !(r in MATRIX));
  assert.deepEqual(missing, [], `No access-matrix row for: ${missing.join(", ")}. Add a MATRIX entry in tests/access-matrix.test.ts with the expected status for every actor.`);
  const stale = (Object.keys(MATRIX) as RouteKey[]).filter(r => !routes.has(r));
  assert.deepEqual(stale, [], `MATRIX rows with no route in api-handler.ts: ${stale.join(", ")}. Remove them.`);
});

test("route guard: every path the Netlify api function serves has a matrix row", () => {
  const config = readFileSync(join(process.cwd(), "netlify/functions/api.mts"), "utf8");
  const served = [...(config.match(/path:\s*\[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(m => m[1]);
  assert.ok(served.length > 0, "could not read config.path from netlify/functions/api.mts");
  const covered = new Set((Object.keys(MATRIX) as RouteKey[]).map(r => r.split(" ")[1]));
  const missing = served.filter(p => !covered.has(p));
  assert.deepEqual(missing, [], `netlify/functions/api.mts serves ${missing.join(", ")} with no access-matrix row in tests/access-matrix.test.ts`);
});
