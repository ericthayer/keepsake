import test from "node:test";
import assert from "node:assert/strict";
import { inviteMessage, isInviteToken, tokenFromHash } from "../lib/invites";

const token = `ksi_${"A".repeat(40)}-_9`;

test("invite links carry the token in the hash, and nothing else is read as a token", () => {
  assert.equal(tokenFromHash(`#${token}`), token);
  assert.equal(tokenFromHash(token), token);
  assert.equal(tokenFromHash(""), null);
  assert.equal(tokenFromHash("#access_token=abc"), null);
  assert.equal(tokenFromHash(`#${token}x`), null);
  assert.equal(isInviteToken("ksi_short"), false);
});

test("the banner names the owner and role in plain language", () => {
  assert.equal(inviteMessage({ ownerName: "Ana", role: "viewer" }), "Ana invited you to their locker as a Viewer.");
  assert.equal(inviteMessage({ ownerName: "  ", role: "editor" }), "Someone invited you to their locker as an Editor.");
  assert.equal(inviteMessage({ ownerName: null, role: "viewer" }), "Someone invited you to their locker as a Viewer.");
});
