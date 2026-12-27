import { after } from "next/server";
import { startIdentity, serverDeps } from "@/lib.nixi-api";

export const POST = (req: Request) => startIdentity(req, serverDeps(after));
