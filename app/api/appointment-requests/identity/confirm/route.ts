import { after } from "next/server";
import { serverDeps } from "@/lib.nixi-api";
import { staffConfirmIdentity } from "@/lib.staff-api";

export const POST = (req: Request) => staffConfirmIdentity(req, serverDeps(after));
