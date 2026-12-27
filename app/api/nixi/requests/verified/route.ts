import { after } from "next/server";
import { verifiedRequest, serverDeps } from "@/lib.nixi-api";

export const POST = (req: Request) => verifiedRequest(req, serverDeps(after));
