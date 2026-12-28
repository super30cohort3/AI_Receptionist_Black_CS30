import { after } from "next/server";
import { confirmIdentity, serverDeps } from "@/lib.nixi-api";
import { guardJson } from "@/lib/http-server";
import { enforceRateLimit } from "@/lib/rate-limit";

export const POST = async (req: Request) => {
  const bad = await guardJson(req);
  if (bad) return bad;
  const limited = await enforceRateLimit(req, "nixi:identity:confirm", 120, {
    identifier: `nixi:${req.headers.get("authorization") ?? ""}`,
  });
  if (limited) return limited;
  return confirmIdentity(req, serverDeps(after));
};
