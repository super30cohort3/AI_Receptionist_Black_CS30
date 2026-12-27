import { after } from "next/server";
import { confirmIdentity, serverDeps } from "@/lib.nixi-api";

export const POST = (req: Request) => confirmIdentity(req, serverDeps(after));
