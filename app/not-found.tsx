import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { StatusPage } from "./components/status-page";

export const metadata: Metadata = { title: "Page not found — Keepsake" };

export default function NotFound(): ReactNode {
  return <StatusPage title="We couldn’t find that page." description="The link may be out of date, or the page may have moved. Let’s get you back to familiar ground.">
    <Link className="button primary full-button" href="/">Back to your locker</Link>
    <Link className="quiet-button" href="/login">Sign in</Link>
  </StatusPage>;
}
