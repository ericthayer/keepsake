"use client";
import { useState, type ReactElement } from "react";
import { Check, ChevronDown, FolderClosed } from "lucide-react";
import { Modal } from "./ui";
import { lockerLabel, lockerName, roleLabel, type LockerEntry } from "../../lib/locker-roles";

/** Header control for choosing between the caller's own locker and lockers shared with them. Hidden with one locker. */
export function LockerSwitcher({lockers,activeId,onSelect}:{lockers:readonly LockerEntry[];activeId:string;onSelect:(lockerId:string)=>void}):ReactElement|null {
 const [open,setOpen]=useState(false);
 const active=lockers.find(entry=>entry.id===activeId);
 if(lockers.length<2||!active)return null;
 return <>
  <button type="button" className="family-view-button" aria-haspopup="dialog" onClick={()=>setOpen(true)}><FolderClosed size={15}/><span><span className="sr-only">Current locker: </span>{lockerLabel(active)}</span><ChevronDown size={14}/></button>
  {open&&<Modal title="Choose a locker." subtitle="Your own locker and the lockers shared with you." onClose={()=>setOpen(false)}>
   <div className="settings-options">{lockers.map(entry=>{const current=entry.id===activeId;return <button type="button" key={entry.id} aria-current={current?"true":undefined} onClick={()=>{setOpen(false);if(!current)onSelect(entry.id);}}><span className="settings-icon"><FolderClosed size={20}/></span><span><strong>{lockerName(entry)}</strong><small>{entry.role==="owner"?"You own this locker.":entry.role==="editor"?"You can view and edit records.":"You can view records."}</small></span><span className="badge">{current&&<Check size={11} aria-hidden="true"/>}{roleLabel(entry.role)}{current&&<span className="sr-only"> (current)</span>}</span></button>;})}</div>
  </Modal>}
 </>;
}

/** Confirmation for a member leaving a shared locker. */
export function LeaveLockerDialog({name,onConfirm,onClose}:{name:string;onConfirm:()=>Promise<void>;onClose:()=>void}):ReactElement {
 const [busy,setBusy]=useState(false);const [error,setError]=useState("");
 async function leave():Promise<void>{setBusy(true);setError("");try{await onConfirm();}catch(err){setError(err instanceof Error?err.message:"Could not leave this locker.");setBusy(false);}}
 return <Modal title="Leave this locker?" subtitle={`You will lose access to ${name}. The owner can invite you again later.`} onClose={()=>{if(!busy)onClose();}}>
  {error&&<p className="form-error" role="alert">{error}</p>}
  <div className="form-actions"><button type="button" className="button secondary" onClick={onClose} disabled={busy}>Stay</button><button type="button" className="button primary" onClick={()=>void leave()} disabled={busy}>{busy?"Leaving…":"Leave locker"}</button></div>
 </Modal>;
}
