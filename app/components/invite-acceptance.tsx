"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { hydrateSession, logout } from "@netlify/identity";
import { StatusPage } from "./status-page";
import { rememberLocker } from "../../lib/locker-roles";
import { acceptInviteToken, clearStashedInviteToken, readStashedInviteToken, stashInviteToken, tokenFromHash } from "../../lib/invites";

type State =
  | { kind: "checking" }
  | { kind: "signin" }
  | { kind: "not-for-you"; email: string }
  | { kind: "expired" }
  | { kind: "invalid" }
  | { kind: "own-locker" }
  | { kind: "unavailable" };

/**
 * Opens an invite link (/invite#<token>). Signed-in people accept and land in the shared locker.
 * Signed-out people sign in first; the token waits in sessionStorage, never in the URL.
 */
export function InviteAcceptance(): ReactElement {
  const [state, setState] = useState<State>({ kind: "checking" });
  const [attempt, setAttempt] = useState(0);
  // Kept in memory too, so "Try again" works even where sessionStorage is blocked.
  const tokenRef = useRef<string | null>(null);
  useEffect(() => {
    let active = true;
    async function run(): Promise<void> {
      const fromLink = tokenFromHash(window.location.hash);
      if (window.location.hash) {
        // Take the token out of the address bar and history straight away.
        window.history.replaceState(window.history.state, "", window.location.pathname);
      }
      if (fromLink) stashInviteToken(fromLink);
      const token = fromLink ?? tokenRef.current ?? readStashedInviteToken();
      tokenRef.current = token;
      if (!token) { if (active) setState({ kind: "invalid" }); return; }

      await hydrateSession().catch(() => null);
      const session = await fetch("/api/session", { cache: "no-store" });
      if (!active) return;
      if (session.status === 401) { setState({ kind: "signin" }); return; }
      if (!session.ok) { setState({ kind: "unavailable" }); return; }
      const { user } = await session.json() as { user: { email: string } };

      const result = await acceptInviteToken(token);
      if (!active) return;
      if (result.ok) {
        clearStashedInviteToken();
        rememberLocker(result.invite.lockerId);
        window.location.replace("/");
        return;
      }
      if (result.reason === "signin") { setState({ kind: "signin" }); return; }
      if (result.reason === "not-for-you") { setState({ kind: "not-for-you", email: user.email }); return; }
      // These cannot succeed later, so the stashed token is no longer useful.
      if (result.reason !== "unavailable") clearStashedInviteToken();
      setState({ kind: result.reason });
    }
    void run().catch(() => { if (active) setState({ kind: "unavailable" }); });
    return () => { active = false; };
  }, [attempt]);

  async function switchAccount(): Promise<void> {
    // Keep the stashed token so the invite opens again after signing in with the right email.
    await logout().catch(() => null);
    window.location.replace("/login");
  }
  const home = <Link className="button primary full-button" href="/" onClick={clearStashedInviteToken}>Go to your locker</Link>;

  switch (state.kind) {
    case "checking":
      return <StatusPage title="Opening your invitation…" description="This only takes a moment."><p className="sr-only" role="status">Opening your invitation.</p></StatusPage>;
    case "signin":
      return <StatusPage title="You’ve been invited to a locker." description="Sign in with the email address the invite was sent to. We’ll bring you straight back here to accept it.">
        <Link className="button primary full-button" href="/login">Sign in to accept</Link>
        <p className="settings-footnote">New to Keepsake? Look for a separate email from Keepsake to set your password, then open this link again.</p>
      </StatusPage>;
    case "not-for-you":
      return <StatusPage title="This invite isn’t for this account." description={`You’re signed in as ${state.email || "an account without an email address"}. The invite may have been sent to a different email address, or the owner may have cancelled it.`}>
        <button type="button" className="button primary full-button" onClick={() => void switchAccount()}>Sign in with a different account</button>
        <p className="settings-footnote">If this is the right account, ask the owner to send a new invite to this email address.</p>
        <Link className="quiet-button" href="/" onClick={clearStashedInviteToken}>Go to your locker</Link>
      </StatusPage>;
    case "expired":
      return <StatusPage title="This invite has expired." description="Invites last for 7 days. Ask the owner to send you a new one.">{home}</StatusPage>;
    case "invalid":
      return <StatusPage title="This invite link isn’t complete." description="Part of the link may have been lost when it was copied. Open it again from the original message, or ask the owner to send a new one.">{home}</StatusPage>;
    case "own-locker":
      return <StatusPage title="This is your own locker." description="You already own this locker, so there is nothing to accept.">{home}</StatusPage>;
    case "unavailable":
      return <StatusPage title="We couldn’t open your invite right now." description="Please check your connection and try again. Your invite is still waiting.">
        <button type="button" className="button primary full-button" onClick={() => { setState({ kind: "checking" }); setAttempt(value => value + 1); }}>Try again</button>
        <Link className="quiet-button" href="/">Go to your locker</Link>
      </StatusPage>;
  }
}
