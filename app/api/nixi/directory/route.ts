import { after } from "next/server";
import { directory, serverDeps } from "@/lib.nixi-api";

export const POST = (req: Request) => directory(req, serverDeps(after));
