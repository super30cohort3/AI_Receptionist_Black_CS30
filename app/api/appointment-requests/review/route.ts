import { after } from "next/server";
import { reviewRequest } from "@/lib.staff-api";
import { flushNotifications } from "@/lib/notifications/flush";
import { guardJson } from "@/lib/http-server";
import { enforceRateLimit } from "@/lib/rate-limit";

export const POST = async (req: Request) => {
  const bad = await guardJson(req);
  if (bad) return bad;
  const limited = await enforceRateLimit(req, "staff:review", 120, {
    identifier: `staff:${req.headers.get("authorization") ?? ""}`,
  });
  if (limited) return limited;
  const res = await reviewRequest(req);
  // Only after the database has committed the decision.
  if (res.ok) after(flushNotifications);
  return res;
};
