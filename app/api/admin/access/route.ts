import { NextRequest, NextResponse } from "next/server";
import {
  requireAdminIdentity,
  type AdminAccess,
} from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PermissionCatalogRow = {
  permission_key: string;
  scope_type: "club" | "platform";
  category: string;
  display_name: string;
  description: string;
  is_assignable: boolean;
  is_deprecated: boolean;
  is_sensitive: boolean;
};

type StaffPermissionRow = {
  studio_id: string;
  permission_key: string;
  revoked_at: string | null;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}

function getConfig() {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY;

  return url && key ? { url, key } : null;
}

function apiHeaders(key: string) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    UUID_PATTERN.test(value)
  );
}

async function selectRows<T>(
  table: string,
  params: Record<string, string>,
): Promise<T[]> {
  const config = getConfig();

  if (!config) {
    throw new Error("Supabase configuration is unavailable.");
  }

  const target = new URL(
    `${config.url}/rest/v1/${table}`,
  );

  for (const [key, value] of Object.entries(params)) {
    target.searchParams.set(key, value);
  }

  const response = await fetch(target, {
    headers: apiHeaders(config.key),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error(
      `Supabase ${table} lookup failed (${response.status}).`,
    );
  }

  const data: unknown = await response.json();

  if (!Array.isArray(data)) {
    throw new Error(
      `Supabase ${table} returned an invalid result.`,
    );
  }

  return data as T[];
}

function unique(values: string[]) {
  return [...new Set(values)];
}

function inFilter(values: string[]) {
  return `in.(${values.join(",")})`;
}

function buildClubPermissions(
  access: AdminAccess,
  catalog: PermissionCatalogRow[],
  grants: StaffPermissionRow[],
) {
  const clubCatalog = catalog.filter(
    (item) => item.scope_type === "club",
  );

  return access.memberships
    .filter(
      (membership) =>
        membership.status === "active" &&
        isUuid(membership.studio_id),
    )
    .map((membership) => {
      const permissions =
        membership.membership_type === "club_owner"
          ? clubCatalog.map(
              (item) => item.permission_key,
            )
          : unique(
              grants
                .filter(
                  (grant) =>
                    grant.studio_id === membership.studio_id &&
                    grant.revoked_at === null,
                )
                .map((grant) => grant.permission_key),
            );

      const allowed = new Set(permissions);

      return {
        studio_id: membership.studio_id,
        membership_type: membership.membership_type,
        permissions: clubCatalog
          .filter((item) => allowed.has(item.permission_key))
          .map((item) => item.permission_key),
      };
    });
}

export async function GET(request: NextRequest) {
  const access = await requireAdminIdentity(request);

  if (!access.ok) {
    return access.response;
  }

  try {
    const catalog = await selectRows<PermissionCatalogRow>(
      "permission_catalog",
      {
        select:
          "permission_key,scope_type,category,display_name,description,is_assignable,is_deprecated,is_sensitive",
        is_deprecated: "eq.false",
        order: "scope_type.asc,category.asc,display_name.asc",
      },
    );

    const activeCatalog = catalog.filter(
      (item) =>
        !item.is_deprecated &&
        (
          item.scope_type === "club" ||
          item.scope_type === "platform"
        ),
    );

    const platformPermissions =
      access.role === "super_owner"
        ? activeCatalog
            .filter(
              (item) => item.scope_type === "platform",
            )
            .map((item) => item.permission_key)
        : [];

    const staffStudioIds = unique(
      access.memberships
        .filter(
          (membership) =>
            membership.status === "active" &&
            membership.membership_type === "staff" &&
            isUuid(membership.studio_id),
        )
        .map((membership) => membership.studio_id),
    );

    let grants: StaffPermissionRow[] = [];

    if (
      access.role !== "super_owner" &&
      staffStudioIds.length > 0
    ) {
      grants = await selectRows<StaffPermissionRow>(
        "staff_permissions",
        {
          select: "studio_id,permission_key,revoked_at",
          user_id: `eq.${access.userId}`,
          studio_id: inFilter(staffStudioIds),
          revoked_at: "is.null",
        },
      );
    }

    const clubs = buildClubPermissions(
      access,
      activeCatalog,
      grants,
    );

    return json({
      success: true,
      support_enabled: process.env.SUPPORT_ENABLED === "true",
      user_id: access.userId,
      role: access.role,
      is_super_owner: access.role === "super_owner",
      platform_permissions: platformPermissions,
      clubs,
      catalog: activeCatalog.map((item) => ({
        key: item.permission_key,
        scope: item.scope_type,
        category: item.category,
        name: item.display_name,
        description: item.description,
        assignable: item.is_assignable,
        sensitive: item.is_sensitive,
      })),
    });
  } catch (error) {
    console.error("Admin access GET failed:", error);

    return json(
      {
        error: "Не удалось загрузить административные разрешения.",
      },
      503,
    );
  }
}
