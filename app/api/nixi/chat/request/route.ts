import { after } from "next/server";
import { createRequest, serverDeps, unavailable } from "@/lib.nixi-api";
import { guardJson } from "@/lib/http-server";
import { linkConversationRequest } from "@/lib/conversation-log";
import { flushNotifications } from "@/lib/notifications/flush";
import { enforceRateLimit } from "@/lib/rate-limit";

// The form in Nixi's chat. Public, and it sends emails, so it is limited per visitor, per address and for the whole site.
// It can only create a PENDING request. The database checks the clinic, doctor and slot again.
export const POST = async (req: Request) => {
  const bad = await guardJson(req, 8 * 1024);
  if (bad) return bad;
  const hour = { windowSeconds: 3600, failClosed: true };
  const limited = await enforceRateLimit(req, "nixi:chat:request", 20, hour);
  if (limited) return limited;

  const { db } = serverDeps(after);
  if (!db) return unavailable();
  const body = await req.json().catch(() => null);
  const email = String(body?.patientEmail ?? "").trim().toLowerCase();
  const full = await enforceRateLimit(req, "nixi:chat:request:email", 5, { ...hour, identifier: `email:${email}` })
    ?? await enforceRateLimit(req, "nixi:chat:request:global", 100, { ...hour, identifier: "global" });
  if (full) return full;

  const res = await createRequest(db, body ?? {});
  if (res.ok) {
    // Link the request and the form's contact details to the chat conversation.
    const created = await res.clone().json().catch(() => null) as { requestId?: string } | null;
    const conversationId = typeof body?.conversationId === "string" ? body.conversationId : undefined;
    if (created?.requestId) {
      await linkConversationRequest(db, conversationId, {
        requestId: created.requestId,
        clinicId: String(body?.clinicId ?? ""),
        patientName: String(body?.patientName ?? "").trim().slice(0, 200),
        patientPhone: String(body?.patientPhone ?? "").replace(/[^\d+]/g, "").slice(0, 16),
        patientEmail: email.slice(0, 254),
      });
    }
    after(flushNotifications);
  }
  return res;
};
