import { after } from "next/server";
import { clinics, serverDeps } from "@/lib.nixi-api";

export const POST = (req: Request) => clinics(req, serverDeps(after));
