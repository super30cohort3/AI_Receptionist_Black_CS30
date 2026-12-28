import { after } from "next/server";
import { serverDeps } from "@/lib.nixi-api";
import { staffStartIdentity } from "@/lib.staff-api";
import { guardJson } from "@/lib/http-server";
import { enforceRateLimit } from "@/lib/rate-limit";

export const POST = async (req: Request) => {
  const bad = await guardJson(req);
  if (bad) return bad;
  const limited = await enforceRateLimit(req, "staff:identity:start", 60, {
    identifier: `staff:${req.headers.get("authorization") ?? ""}`,
  });
  if (limited) return limited;
  return staffStartIdentity(req, serverDeps(after));
};
