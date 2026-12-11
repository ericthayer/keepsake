"use client";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement } from "react";
import { Copy, Eye, LockKeyhole, Mail, Pencil, RefreshCw, UserPlus } from "lucide-react";
import { Modal } from "./ui";
import { formatDate, type TrustedContact } from "../../lib/locker";
import { SharingError, createShareInvite, fetchSharing, invitableContacts, inviteLink, memberDisplayName, removeShareMember, revokeShareInvite, shareRoleDescription, shareRoleLabel, type CreatedInvite, type ShareRole, type SharingInvite, type SharingMember, type SharingState } from "../../lib/sharing-client";

type Confirm = { kind: "invite"; invite: SharingInvite } | { kind: "member"; member: SharingMember };

function errorText(error: unknown, fallback: string): string {
  if (error instanceof SharingError && error.code === "SHARE_LIMIT") return `You can share this locker with up to 20 people, including pending invites. ${error.message}`;
  return error instanceof Error && error.message ? error.message : fallback;
}

function initials(label: string): string {
  return label.split(/[\s@.]+/).filter(Boolean).map(part => part[0]).slice(0, 2).join("").toUpperCase() || "?";
}

/** Owner-only: invite people to the locker, see who has access, and revoke or remove access. */
export function SharingPanel({ lockerId, contacts }: { lockerId?: string; contacts: readonly TrustedContact[] }): ReactElement {
  const [sharing, setSharing] = useState<SharingState | null>(null);
  const [loadError, setLoadError] = useState("");
  const [status, setStatus] = useState("");
  const [inviteEmail, setInviteEmail] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();

  const loadFailed = (error: unknown): void => setLoadError(errorText(error, "Could not load who has access. Try again."));
  async function load(): Promise<void> {
    try { setSharing(await fetchSharing(lockerId)); setLoadError(""); } catch (error) { loadFailed(error); }
  }
  useEffect(() => {
    let active = true;
    fetchSharing(lockerId).then(next => { if (active) { setSharing(next); setLoadError(""); } }).catch((error: unknown) => { if (active) loadFailed(error); });
    return () => { active = false; };
  }, [lockerId]);
  useEffect(() => { if (!status) return; const timer = setTimeout(() => setStatus(""), 6000); return () => clearTimeout(timer); }, [status]);

  const suggestions = invitableContacts(contacts, sharing);

  async function confirmRemoval(): Promise<void> {
    if (!confirm) return;
    if (confirm.kind === "invite") { await revokeShareInvite(confirm.invite.id, lockerId); setStatus(`Invite for ${confirm.invite.email} revoked.`); }
    else { await removeShareMember(confirm.member.user_id, lockerId); setStatus(`${memberDisplayName(confirm.member)} no longer has access.`); }
    setConfirm(null);
    await load();
    // The row that opened the dialog is gone, so move focus to a stable place.
    window.setTimeout(() => headingRef.current?.focus(), 0);
  }

  return <section className="sharing-panel" aria-labelledby={headingId}>
    <div className="section-title">
      <div><h2 id={headingId} ref={headingRef} tabIndex={-1}>Who can open this locker</h2><p>Invite family to view your locker or help keep it up to date. Only you can change who has access.</p></div>
      <button type="button" className="button secondary" onClick={() => setInviteEmail("")}><UserPlus size={16} />Invite someone</button>
    </div>
    <p className="form-status" role="status">{status}</p>
    {loadError && <div className="form-error" role="alert">{loadError} <button type="button" className="text-button" onClick={() => void load()}><RefreshCw size={13} />Try again</button></div>}

    {suggestions.length > 0 && <div className="sharing-group">
      <h3>From your trusted circle</h3>
      <div className="records-list" role="list">{suggestions.map((contact, index) => <div className="record-row" role="listitem" key={contact.id}>
        <span className={`person-avatar color-${index % 3}`} aria-hidden="true">{initials(contact.name)}</span>
        <div className="record-main"><span className="record-title">{contact.name}</span><span className="record-subtitle">{contact.email}</span></div>
        <button type="button" className="button secondary" onClick={() => setInviteEmail(contact.email)}>Give access<span className="sr-only"> to {contact.name}</span></button>
      </div>)}</div>
    </div>}

    <div className="sharing-group">
      <h3>People with access</h3>
      {!sharing ? <p className="account-hint">{loadError ? "Not available right now." : "Loading…"}</p> : sharing.members.length === 0 ? <p className="account-hint">No one else has access yet.</p> :
        <div className="records-list" role="list">{sharing.members.map((member, index) => { const name = memberDisplayName(member); return <div className="record-row" role="listitem" key={member.user_id}>
          <span className={`person-avatar color-${index % 3}`} aria-hidden="true">{initials(name)}</span>
          <div className="record-main"><span className="record-title">{name}</span><span className="record-subtitle">{member.name?.trim() && member.email ? <>{member.email}<span className="record-dot">·</span></> : null}Joined {formatDate(member.created_at)}</span></div>
          <span className="badge">{shareRoleLabel(member.role)}</span>
          <button type="button" className="text-button danger" onClick={() => setConfirm({ kind: "member", member })}>Remove<span className="sr-only"> {name}</span></button>
        </div>; })}</div>}
    </div>

    {sharing && sharing.invites.length > 0 && <div className="sharing-group">
      <h3>Pending invites</h3>
      <div className="records-list" role="list">{sharing.invites.map(invite => <div className="record-row" role="listitem" key={invite.id}>
        <span className="person-avatar add-avatar" aria-hidden="true"><Mail size={15} /></span>
        <div className="record-main"><span className="record-title">{invite.email}</span><span className="record-subtitle">Invited {formatDate(invite.created_at)}<span className="record-dot">·</span>Expires {formatDate(invite.expires_at)}</span></div>
        <span className="badge amber">{shareRoleLabel(invite.role)}<span className="sr-only">, pending</span></span>
        <button type="button" className="text-button danger" onClick={() => setConfirm({ kind: "invite", invite })}>Revoke<span className="sr-only"> invite for {invite.email}</span></button>
      </div>)}</div>
    </div>}

    {inviteEmail !== null && <InviteDialog initialEmail={inviteEmail} lockerId={lockerId} onCreated={() => void load()} onClose={() => setInviteEmail(null)} />}
    {confirm && <ConfirmDialog
      title={confirm.kind === "invite" ? "Revoke this invite?" : `Remove ${memberDisplayName(confirm.member)}?`}
      subtitle={confirm.kind === "invite" ? `The link sent to ${confirm.invite.email} will stop working. You can invite them again later.` : "They will lose access to this locker right away. You can invite them again later."}
      action={confirm.kind === "invite" ? "Revoke invite" : "Remove access"}
      busyAction={confirm.kind === "invite" ? "Revoking…" : "Removing…"}
      onConfirm={confirmRemoval}
      onClose={() => setConfirm(null)} />}
  </section>;
}

function InviteDialog({ initialEmail, lockerId, onCreated, onClose }: { initialEmail: string; lockerId?: string; onCreated: () => void; onClose: () => void }): ReactElement {
  const [email, setEmail] = useState(initialEmail);
  const [role, setRole] = useState<ShareRole>("viewer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [copied, setCopied] = useState("");
  const groupId = useId();
  const link = created ? inviteLink(window.location.origin, created.token) : "";

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true); setError("");
    try { setCreated(await createShareInvite(email, role, lockerId)); onCreated(); }
    catch (err) { setError(errorText(err, "Could not create the invite. Try again.")); }
    finally { setBusy(false); }
  }
  async function copy(): Promise<void> {
    try { await navigator.clipboard.writeText(link); setCopied("Invite link copied."); }
    catch { setCopied("Copy didn’t work. Select the link above and copy it."); }
  }

  if (created) return <Modal key="created" title="Your invite link is ready." subtitle={`Send this link to ${created.email} yourself, by email or message.`} onClose={onClose}>
    <label>Invite link, shown only once<input type="text" value={link} readOnly autoComplete="off" spellCheck={false} onFocus={event => event.currentTarget.select()} /></label>
    <p className="form-status" aria-live="polite">{copied}</p>
    <div className="form-note"><LockKeyhole size={17} /><span>{created.email} must sign in with that same email to accept. They’ll be a {shareRoleLabel(created.role)}. The link works once and expires {formatDate(created.expires_at)}. Closing this dialog hides it for good; you can revoke it and send a new one.</span></div>
    <div className="form-actions"><button type="button" className="button secondary" onClick={() => void copy()}><Copy size={15} />Copy link</button><button type="button" className="button primary" onClick={onClose}>Done</button></div>
  </Modal>;

  return <Modal key="form" title="Give someone access." subtitle="Create a private invite link for one person." onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => void submit(event)} aria-busy={busy}>
      <label>Their email<input type="email" required maxLength={200} autoComplete="off" autoFocus={!initialEmail} value={email} onChange={event => setEmail(event.target.value)} placeholder="name@example.com" /><small>They must sign in to Keepsake with this exact email to accept.</small></label>
      <fieldset className="appearance-control feedback-kind sharing-role" disabled={busy}>
        <legend>What can they do?</legend>
        <div className="appearance-options">{(["viewer", "editor"] as const).map(value => { const Icon = value === "editor" ? Pencil : Eye; return <label className="appearance-choice" key={value}><input type="radio" name={`share-role-${groupId}`} value={value} checked={role === value} onChange={() => setRole(value)} aria-describedby={`${groupId}-role-hint`} /><span><Icon size={17} strokeWidth={1.7} /><span>{shareRoleLabel(value)}</span></span></label>; })}</div>
        <p className="appearance-hint" id={`${groupId}-role-hint`}>{shareRoleDescription(role)} Only you can share, connect an agent, or restore backups.</p>
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions"><button type="button" className="button secondary" onClick={onClose} disabled={busy}>Cancel</button><button className="button primary" disabled={busy}><UserPlus size={16} />{busy ? "Creating…" : "Create invite link"}</button></div>
    </form>
  </Modal>;
}

function ConfirmDialog({ title, subtitle, action, busyAction, onConfirm, onClose }: { title: string; subtitle: string; action: string; busyAction: string; onConfirm: () => Promise<void>; onClose: () => void }): ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(): Promise<void> {
    setBusy(true); setError("");
    try { await onConfirm(); }
    catch (err) { setError(errorText(err, "That didn’t work. Try again.")); setBusy(false); }
  }
  return <Modal title={title} subtitle={subtitle} onClose={() => { if (!busy) onClose(); }}>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="form-actions"><button type="button" className="button secondary" onClick={onClose} disabled={busy}>Cancel</button><button type="button" className="button primary" onClick={() => void run()} disabled={busy}>{busy ? busyAction : action}</button></div>
  </Modal>;
}
