import { NextRequest, NextResponse } from "next/server";
import { requireAdminIdentity } from "@/app/lib/admin-auth";
import { isTrustedOrigin } from "@/lib/security/origin";
export async function POST(req: NextRequest) {
  const fail = (status: number) => NextResponse.json({ ok: false }, { status });
  if (process.env.SUPPORT_ENABLED !== "true") return fail(404);
  if (
    !isTrustedOrigin(req.headers.get("origin")) ||
    !req.headers.get("content-type")?.startsWith("application/json")
  )
    return fail(403);
  const a = await requireAdminIdentity(req);
  if (!a.ok) return a.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body.cmd !== "string") return fail(400);
  const { cmd, id, val, key } = body;
  const uuid = (v: unknown) =>
    typeof v === "string" &&
    /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
  if (
    (cmd !== "list" && !uuid(id)) ||
    (cmd === "reply" && !uuid(key)) ||
    (val != null && (typeof val !== "string" || val.length > 4000))
  )
    return fail(400);
  const token = process.env.SUPABASE_SECRET_KEY,
    base = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  if (!token || !base) return fail(503);
  const reply = cmd === "reply";
  try {
    const r = await fetch(
      base + "/rest/v1/rpc/" + (reply ? "support_send_reply" : "support_panel"),
      {
        method: "POST",
        headers: {
          apikey: token,
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          reply
            ? {
                p_actor_id: a.userId,
                p_ticket_id: id,
                p_request_id: key,
                p_content: val,
              }
            : { actor: a.userId, cmd, target: id ?? null, val: val ?? null },
        ),
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!r.ok)
      return fail(r.status === 403 ? 403 : r.status === 400 ? 409 : 502);
    return NextResponse.json(await r.json(), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return fail(503);
  }
}
