import type { ReactNode } from "react";
import { BrandMark } from "./ui";

/**
 * Calm, full-page message used by the error and not-found routes.
 * Shares the sign-in card layout so these pages read as part of Keepsake.
 * Never pass error details (message, digest, stack, ids) into this component.
 */
export function StatusPage({ title, description, children }: { title: string; description: string; children: ReactNode }): ReactNode {
  return <main className="auth-shell"><section className="panel auth-card" aria-labelledby="status-title"><div className="modal-content">
    <div className="brand"><BrandMark /><span>keepsake<span className="brand-period">.</span></span></div>
    <div className="modal-heading"><div><h1 id="status-title">{title}</h1><p>{description}</p></div></div>
    <div className="auth-form">{children}</div>
  </div></section></main>;
}
