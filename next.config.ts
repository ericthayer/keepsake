import type { NextConfig } from "next";

/*
 * Security headers for HTML routes (docs/LAUNCH_READINESS.md item 5).
 *
 * These live here rather than in netlify.toml [[headers]]: Netlify applies custom
 * headers only to files it serves from its own store, not to function or SSR
 * responses, and every Next.js route on Netlify is answered by the Next.js server
 * handler. Next applies headers() to those responses itself.
 *
 * The CSP ships as Report-Only first. What the app loads, and why each source is allowed:
 * - script-src 'unsafe-inline': the appearance bootstrap in app/layout.tsx and Next's
 *   inline RSC payload scripts. Development adds 'unsafe-eval' for React's dev tooling.
 * - style-src 'unsafe-inline': React style props (progress bar width) render as style attributes.
 * - img-src data:: the select chevron in app/globals.css is an SVG data: URI.
 * - connect-src 'self': /api/*, /.netlify/identity (@netlify/identity) and the Netlify
 *   Forms POST to /__forms.html (lib/feedback.ts) are all same-origin.
 * Fonts are system stacks, so font-src falls back to 'self'. The backup export's blob:
 * download and window.print() for the family guide are not governed by CSP.
 */
const isDev = process.env.NODE_ENV === "development";

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders: { key: string; value: string }[] = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Content-Security-Policy-Report-Only", value: contentSecurityPolicy },
];

const nextConfig: NextConfig = {
  async headers(): Promise<{ source: string; headers: { key: string; value: string }[] }[]> {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
