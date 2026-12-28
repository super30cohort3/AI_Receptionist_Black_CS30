import { after } from "next/server";
import { verifiedRequest, serverDeps } from "@/lib.nixi-api";
import { flushNotifications } from "@/lib/notifications/flush";

export const POST = async (req: Request) => {
  const res = await verifiedRequest(req, serverDeps(after));
  if (res.ok) after(flushNotifications);
  return res;
};
