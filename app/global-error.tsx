"use client";
import { useLayoutEffect, type ReactNode } from "react";
import "./globals.css";
import { appearanceBootstrap, appearanceStorageKey, resolveAppearance, validAppearance, type Appearance } from "../lib/appearance";
import { StatusPage } from "./components/status-page";

// Replaces the root layout when it fails, so it renders its own document,
// styles and theme bootstrap. Error details are deliberately never rendered.
export default function GlobalError(): ReactNode {
  // The inline bootstrap only runs when this page is server-rendered; when the
  // root layout fails in the browser, apply the saved theme here instead.
  useLayoutEffect(() => {
    let preference: Appearance = "system";
    try { preference = validAppearance(localStorage.getItem(appearanceStorageKey)); } catch { /* storage unavailable */ }
    const systemDark = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.dataset.appearance = preference;
    document.documentElement.dataset.theme = resolveAppearance(preference, systemDark);
  }, []);
  return <html lang="en" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: appearanceBootstrap }} /><title>Something went wrong — Keepsake</title><meta name="robots" content="noindex, nofollow" /></head>
    <body>
      <StatusPage title="Something didn’t load." description="Keepsake ran into a problem opening this page. Reloading usually sorts it out. If it keeps happening, please come back a little later.">
        <button type="button" className="button primary full-button" onClick={() => window.location.reload()}>Reload page</button>
        {/* A full navigation, not a client transition: the app shell itself failed. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="quiet-button" href="/">Back to your locker</a>
      </StatusPage>
    </body>
  </html>;
}
