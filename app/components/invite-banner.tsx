"use client";
import { useEffect, useState, type ReactElement } from "react";
import { UsersRound } from "lucide-react";
import { acceptPendingInvite, dismissInvite, fetchPendingInvites, inviteMessage, readDismissedInvites, type AcceptResult, type PendingInvite } from "../../lib/invites";

const failureMessages: Record<Exclude<AcceptResult, { ok: true }>["reason"], string> = {
  "signin": "Your session ended. Sign in again to accept this invite.",
  "not-for-you": "This invite is no longer available. The owner may have cancelled it.",
  "expired": "This invite expired. Ask the owner to send a new one.",
  "invalid": "This invite could not be accepted. Ask the owner to send a new one.",
  "own-locker": "This is already your locker.",
  "unavailable": "We couldn’t accept the invite just now. Please try again.",
};

/**
 * Shown after sign-in when someone has invited the signed-in person to their locker.
 * One invite at a time; "Not now" hides that invite on this device.
 */
export function InviteBanner({ onAccepted }: { onAccepted: (lockerId: string) => Promise<void> | void }): ReactElement | null {
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    fetchPendingInvites()
      .then(list => { if (active) { const dismissed = new Set(readDismissedInvites()); setInvites(list.filter(invite => !dismissed.has(invite.id))); } })
      .catch(() => { /* No banner when invites cannot be loaded; the invite link still works. */ });
    return () => { active = false; };
  }, []);
  const invite = invites[0];
  if (!invite) return null;
  function hide(id: string): void { setError(""); setInvites(previous => previous.filter(entry => entry.id !== id)); }
  function notNow(): void { dismissInvite(invite.id); hide(invite.id); }
  async function accept(): Promise<void> {
    setBusy(true); setError("");
    const result = await acceptPendingInvite(invite.id);
    if (result.ok) { hide(invite.id); await onAccepted(result.invite.lockerId); setBusy(false); return; }
    setBusy(false);
    setError(failureMessages[result.reason]);
    // An invite that can never be accepted stays out of the way next time.
    if (result.reason === "expired" || result.reason === "not-for-you" || result.reason === "own-locker") dismissInvite(invite.id);
  }
  return <section className="circle-notice invite-banner" aria-label="Locker invitation">
    <UsersRound size={17} aria-hidden="true" />
    <div className="invite-banner-copy">
      <p><strong>{inviteMessage(invite)}</strong> Accept to see it alongside your own locker.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
    <div className="invite-banner-actions">
      <button type="button" className="button secondary" onClick={notNow} disabled={busy}>Not now</button>
      <button type="button" className="button primary" onClick={() => void accept()} disabled={busy}>{busy ? "Accepting…" : "Accept"}</button>
    </div>
  </section>;
}
