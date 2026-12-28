import { after } from "next/server";
import { newRequest, serverDeps } from "@/lib.nixi-api";
import { flushNotifications } from "@/lib/notifications/flush";
import { guardJson } from "@/lib/http-server";
import { enforceRateLimit } from "@/lib/rate-limit";

export const POST = async (req: Request) => {
  const bad = await guardJson(req);
  if (bad) return bad;
  const limited = await enforceRateLimit(req, "nixi:requests", 120, {
    identifier: `nixi:${req.headers.get("authorization") ?? ""}`,
  });
  if (limited) return limited;
  const res = await newRequest(req, serverDeps(after));
  if (res.ok) after(flushNotifications);
  return res;
};
