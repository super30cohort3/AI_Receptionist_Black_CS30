// Server-only request guards for API route handlers. Never import from a client component.
// No Next.js imports here, so this file can also be used by Node tests.

export const JSON_BODY_LIMIT = 64 * 1024;

export const noStoreHeaders = {
  "Cache-Control": "private, no-store, max-age=0, must-revalidate",
};

export function jsonError(status: number, error: string, extraHeaders: Record<string, string> = {}) {
  return Response.json({ error }, { status, headers: { ...noStoreHeaders, ...extraHeaders } });
}

// Browsers send Origin on cross-site and same-origin state-changing requests.
// Reject an Origin that does not match this host or the configured site URL.
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || req.headers.get("host");
  if (host && parsed.host === host) return true;
  for (const key of ["NEXT_PUBLIC_SITE_URL", "NIVARA_URL"]) {
    const site = process.env[key];
    if (!site) continue;
    try {
      if (new URL(site).origin === parsed.origin) return true;
    } catch {
      // Ignore a malformed configured URL.
    }
  }
  return false;
}

// Returns a safe error response, or null when the request is acceptable.
// Checks origin, Content-Type, and body size before the route parses JSON.
export async function guardJson(req: Request, maxBytes = JSON_BODY_LIMIT): Promise<Response | null> {
  if (!sameOrigin(req)) return jsonError(403, "Request origin is not allowed.");
  const contentType = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return jsonError(415, "Content-Type must be application/json.");
  }
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return jsonError(413, "The request body is too large.");
  }
  try {
    const body = await req.clone().arrayBuffer();
    if (body.byteLength > maxBytes) return jsonError(413, "The request body is too large.");
  } catch {
    return jsonError(400, "Please check the request details.");
  }
  return null;
}
