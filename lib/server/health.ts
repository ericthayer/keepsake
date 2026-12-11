import { logServerError } from "./http";
import type { LockerStore } from "./locker-store";

const healthHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const timeoutMs = 5000;

function healthResponse(ok: boolean, status: number, extra: Record<string, string> = {}): Response {
  return Response.json({ ok }, { status, headers: { ...healthHeaders, ...extra } });
}

/** Unauthenticated liveness probe: proves the function can reach the database. Never returns data or error details. */
export async function handleHealth(request: Request, getStore: () => LockerStore): Promise<Response> {
  if (request.method !== "GET") return healthResponse(false, 405, { Allow: "GET" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Health check timed out after ${timeoutMs}ms`)), timeoutMs); });
    await Promise.race([getStore().db.query("SELECT 1"), timeout]);
    return healthResponse(true, 200);
  } catch (error) {
    logServerError("api", request, error);
    return healthResponse(false, 503);
  } finally {
    clearTimeout(timer);
  }
}
