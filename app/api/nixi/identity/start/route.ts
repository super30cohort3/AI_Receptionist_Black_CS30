import { after } from "next/server";
import { startIdentity, serverDeps } from "@/lib.nixi-api";
import { guardJson } from "@/lib/http-server";
import { enforceRateLimit } from "@/lib/rate-limit";

export const POST = async (req: Request) => {
  const bad = await guardJson(req);
  if (bad) return bad;
  const limited = await enforceRateLimit(req, "nixi:identity:start", 60, {
    identifier: `nixi:${req.headers.get("authorization") ?? ""}`,
  });
  if (limited) return limited;
  return startIdentity(req, serverDeps(after));
};
