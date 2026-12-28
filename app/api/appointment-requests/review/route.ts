import { after } from "next/server";
import { reviewRequest } from "@/lib.staff-api";
import { flushNotifications } from "@/lib/notifications/flush";

export const POST = async (req: Request) => {
  const res = await reviewRequest(req);
  // Only after the database has committed the decision.
  if (res.ok) after(flushNotifications);
  return res;
};
