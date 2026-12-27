import { after } from "next/server";
import { newRequest, serverDeps } from "@/lib.nixi-api";

export const POST = (req: Request) => newRequest(req, serverDeps(after));
