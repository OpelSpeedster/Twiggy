import { requireUser } from "@/lib/auth";
import { createGroup } from "@/lib/groups";
import { errorResponse, json } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    return json({ ok: true, group: createGroup(requireUser(request)) });
  } catch (error) {
    return errorResponse(error);
  }
}
