// Sends emails that are still waiting. Call with "Authorization: Bearer <CRON_SECRET>".
import { createHash, timingSafeEqual } from "node:crypto";
import { flushNotifications } from "@/lib/notifications/flush";

const digest = (v: string) => createHash("sha256").update(v).digest();

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16
      || !timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`)))
    return Response.json({ error: "Not authorized." }, { status: 401 });
  const result = await flushNotifications();
  return result ? Response.json(result) : Response.json({ error: "Email is not available." }, { status: 503 });
}
