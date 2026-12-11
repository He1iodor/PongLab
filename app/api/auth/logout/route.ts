
import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { isTrustedOrigin } from "@/lib/security/origin";

export const runtime = "nodejs";

function privateJson(body: unknown, init?: ResponseInit): NextResponse {
  const response = NextResponse.json(body, init);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function clearAuthCookies(response: NextResponse) {
  response.cookies.set("ponglab_session", "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });

  response.cookies.set("ponglab_owner", "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
}

export async function POST(request: NextRequest) {
  if (!isTrustedOrigin(request.headers.get("origin"))) {
    return privateJson(
      { error: "Недопустимый запрос." },
      { status: 403 },
    );
  }

  const sessionToken = request.cookies.get("ponglab_session")?.value;

  if (!sessionToken || !/^[a-f0-9]{64}$/i.test(sessionToken)) {
    const response = privateJson({ success: true });
    clearAuthCookies(response);
    return response;
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseKey) {
    const response = privateJson(
      { error: "Не настроены переменные Supabase." },
      { status: 500 },
    );
    clearAuthCookies(response);
    return response;
  }

  const tokenHash = createHash("sha256")
    .update(sessionToken)
    .digest("hex");

  try {
    const supabaseResponse = await fetch(
      `${supabaseUrl}/rest/v1/user_sessions?token_hash=eq.${tokenHash}`,
      {
        method: "DELETE",
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
          Prefer: "return=minimal",
        },
        cache: "no-store",
      },
    );

    if (!supabaseResponse.ok) {
      console.error(
        "Logout session deletion failed:",
        supabaseResponse.status,
      );

      const response = privateJson(
        { error: "Не удалось завершить серверную сессию." },
        { status: 503 },
      );

      clearAuthCookies(response);
      return response;
    }

    const response = privateJson({ success: true });
    clearAuthCookies(response);
    return response;
  } catch {
    console.error("Logout request failed.");

    const response = privateJson(
      { error: "Ошибка при завершении сессии." },
      { status: 503 },
    );

    clearAuthCookies(response);
    return response;
  }
}
