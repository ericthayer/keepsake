import { getStore } from "@netlify/blobs";
import type { Config, Context } from "@netlify/functions";
import { getLockerStore } from "../../db/index";
import { backupStoreName, runBackup } from "../../lib/server/backup";

/**
 * Daily locker backup to Netlify Blobs. See docs/BACKUPS.md.
 * Logs carry counts and durations only, never contents, ids, or emails.
 */
export default async function backup(_request: Request, context: Context): Promise<Response> {
  const deployContext = context.deploy.context;
  try {
    const store = getStore({ name: backupStoreName(deployContext), consistency: "strong" });
    await runBackup({ db: getLockerStore().db, store, log: entry => console.log(JSON.stringify({ ...entry, deployContext })) });
    return new Response(null, { status: 204 });
  } catch (error) {
    // Database and Blobs errors can echo values; log only the error class.
    console.error(JSON.stringify({ event: "backup.failed", deployContext, error: error instanceof Error ? error.name : "unknown" }));
    return new Response(null, { status: 500 });
  }
}

export const config: Config = { schedule: "0 9 * * *" };
