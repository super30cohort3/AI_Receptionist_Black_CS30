import { after } from "next/server";
import { slots, serverDeps } from "@/lib.nixi-api";

export const POST = (req: Request) => slots(req, serverDeps(after));
