"use client";
import { useEffect, useState, type ReactElement } from "react";
import { hydrateSession } from "@netlify/identity";
import { completeAuthCallback } from "../../lib/auth-client";
import { LockerApp } from "./locker-app";
import { LockerSwitcher } from "./locker-switcher";
import { InviteBanner } from "./invite-banner";
import { firstName } from "../../lib/account";
import { chooseLocker, fetchLockers, leaveLocker, lockerName, readLastLocker, rememberLocker, type LockerEntry } from "../../lib/locker-roles";

/** Route Identity callbacks to the password/invitation flow before rendering private data. */
export function SessionLocker(): ReactElement {
  const [owner, setOwner] = useState({ id: "initial", name: "Your" });
  const [lockers, setLockers] = useState<LockerEntry[]>([]);
  const [activeId, setActiveId] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (/(?:^#|&)(?:access_token|invite_token|recovery_token|confirmation_token|email_change_token)=/.test(window.location.hash)) {
      window.location.replace(`/login${window.location.hash}`);
      return;
    }
    let active = true;
    async function hydrate() {
      await completeAuthCallback();
      await hydrateSession().catch(() => null);
      const [response, list] = await Promise.all([fetch("/api/session", { cache: "no-store" }), fetchLockers().catch(() => null)]);
      if (response.ok) {
        const data = await response.json() as { user: { id: string; name: string } };
        if (!active) return;
        // Without a locker list the app falls back to the caller's own locker, as before sharing existed.
        setLockers(list ?? []);
        setActiveId(list ? chooseLocker(list, readLastLocker())?.id : undefined);
        setOwner({ id: data.user.id, name: firstName(data.user.name) });
      }
    }
    void hydrate().catch(() => { /* The locker request presents the connection state. */ });
    return () => { active = false; };
  }, []);
  const current = lockers.find(entry => entry.id === activeId);
  function select(lockerId: string): void { rememberLocker(lockerId); setActiveId(lockerId); }
  /** After accepting an invite from the banner, refresh the list and open that locker. */
  async function openAcceptedLocker(lockerId: string): Promise<void> {
    const list = await fetchLockers().catch(() => null);
    if (list) setLockers(list);
    select(lockerId);
  }
  async function leave(): Promise<void> {
    if (!current || current.role === "owner") return;
    await leaveLocker(current.id, owner.id);
    setLockers(previous => previous.filter(entry => entry.id !== current.id));
    select(owner.id);
  }
  return <LockerApp
    key={`${owner.id}:${current?.id ?? "own"}`}
    ownerName={owner.name}
    access={current ? { id: current.id, role: current.role, name: lockerName(current) } : undefined}
    switcher={current ? <LockerSwitcher lockers={lockers} activeId={current.id} onSelect={select} /> : null}
    onLeave={current && current.role !== "owner" ? leave : undefined}
    banner={owner.id === "initial" ? null : <InviteBanner onAccepted={openAcceptedLocker} />}
    onProfileSaved={profile => setOwner(previous => ({ ...previous, name: firstName(profile.fullName) }))} />;
}
