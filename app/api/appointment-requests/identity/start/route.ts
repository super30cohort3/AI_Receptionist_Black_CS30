import { after } from "next/server";
import { serverDeps } from "@/lib.nixi-api";
import { staffStartIdentity } from "@/lib.staff-api";

export const POST = (req: Request) => staffStartIdentity(req, serverDeps(after));
