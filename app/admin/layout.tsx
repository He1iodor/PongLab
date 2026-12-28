"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";

type AdminAccessResponse = {
  success?: boolean;
  support_enabled?: boolean;
  role?: "super_owner" | "club_owner" | "staff";
  is_super_owner?: boolean;
  platform_permissions?: string[];
  clubs?: Array<{
    studio_id: string;
    membership_type: "club_owner" | "staff";
    permissions: string[];
  }>;
};

export default function AdminLayout({ children }: { children: ReactNode }) {
  const [access, setAccess] = useState<AdminAccessResponse | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadAccess() {
      try {
        const response = await fetch("/api/admin/access", {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
          },
        });

        if (!response.ok) {
          if (!cancelled) {
            setAccess(null);
          }
          return;
        }

        const data = (await response.json()) as AdminAccessResponse;

        if (
          !data.success ||
          !Array.isArray(data.platform_permissions) ||
          !Array.isArray(data.clubs)
        ) {
          if (!cancelled) {
            setAccess(null);
          }
          return;
        }

        if (!cancelled) {
          setAccess(data);
        }
      } catch {
        if (!cancelled) {
          setAccess(null);
        }
      }
    }

    void loadAccess();

    return () => {
      cancelled = true;
    };
  }, []);

  const isSuperOwner =
    access?.role === "super_owner" || access?.is_super_owner === true;

  const platformPermissions = new Set(access?.platform_permissions ?? []);

  const hasClubPermission = (permission: string) => {
    if (isSuperOwner) {
      return true;
    }

    return (
      access?.clubs?.some((club) => club.permissions.includes(permission)) ??
      false
    );
  };

  const canSeePasses = platformPermissions.has("passes.plans.manage");

  const canSeeServices = hasClubPermission("services.view");

  const canSeeStaff = hasClubPermission("staff.manage");

  const canSeeDiscounts =
    platformPermissions.has("discounts.network.manage") &&
    platformPermissions.has("discounts.review");

  return (
    <div className="min-h-screen bg-[#090B18]">
      <nav className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 pb-3 pt-4 sm:px-6">
        <Link
          href="/admin"
          className="rounded-lg border border-white/10 px-3 py-2 text-xs text-white/65 hover:bg-white/[0.05]"
        >
          Административная панель
        </Link>

        {canSeePasses && (
          <Link
            href="/admin/passes"
            className="rounded-lg border border-violet-400/25 px-3 py-2 text-xs text-violet-100 hover:bg-violet-400/[0.08]"
          >
            Абонементы
          </Link>
        )}

        {canSeeServices && (
          <Link
            href="/admin/services"
            className="rounded-lg border border-violet-400/25 px-3 py-2 text-xs text-violet-100 hover:bg-violet-400/[0.08]"
          >
            Дополнительные услуги
          </Link>
        )}

        {access?.support_enabled === true &&
          hasClubPermission("support.view") && (
            <Link
              className="rounded-lg border border-sky-400/40 px-3 py-2 text-xs text-sky-200"
              href="/admin/support"
            >
              Обращения
            </Link>
          )}
        {canSeeStaff && (
          <Link
            href="/admin/staff"
            className="rounded-lg border border-violet-400/25 px-3 py-2 text-xs text-violet-100 hover:bg-violet-400/[0.08]"
          >
            Сотрудники
          </Link>
        )}

        {canSeeDiscounts && (
          <Link
            href="/admin/discounts"
            className="rounded-lg border border-violet-400/25 px-3 py-2 text-xs text-violet-100 hover:bg-violet-400/[0.08]"
          >
            Скидки и промокоды
          </Link>
        )}
      </nav>

      {children}
    </div>
  );
}
