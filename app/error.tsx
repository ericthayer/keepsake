"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { StatusPage } from "./components/status-page";

// Error details are deliberately never rendered: they can carry ids or locker data.
export default function ErrorPage({ retry }: { error: unknown; retry: () => void; reset: () => void }): ReactNode {
  return <>
    <title>Something went wrong — Keepsake</title>
    <StatusPage title="Something didn’t load." description="This page ran into a problem. Trying again often helps. If it keeps happening, please come back a little later.">
      <button type="button" className="button primary full-button" onClick={() => retry()}>Try again</button>
      <Link className="quiet-button" href="/">Back to your locker</Link>
    </StatusPage>
  </>;
}
