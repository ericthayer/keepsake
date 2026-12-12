import type { Metadata } from "next";
import type { ReactElement } from "react";
import { InviteAcceptance } from "../components/invite-acceptance";

export const metadata: Metadata = { title: "Your invitation — Keepsake", referrer: "no-referrer" };

export default function Invite(): ReactElement { return <InviteAcceptance />; }
