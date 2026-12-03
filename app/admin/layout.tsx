
"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";

type ProfileResponse = {
  profile?: {
    role?: "owner" | "staff" | "customer";
  };
  adminAccess?: {
    available?: boolean;
    role?: "super_owner" | "club_owner" | "staff" | null;
  };
};

export default function AdminLayout({
  children,
}: {
  children: ReactNode;
}) {
  const [canSeePlatformLinks, setCanSeePlatformLinks] =
    useState(false);

  useEffect(() => {
    let cancelled = false;

    async function loadAccess() {
      try {
        const response = await fetch("/api/account/profile", {
          cache: "no-store",
          credentials: "same-origin",
        });

        if (!response.ok) return;

        const data = (await response.json()) as ProfileResponse;

        const adminAccess = data.adminAccess;

        const isNewSuperOwner =
          adminAccess?.available === true &&
          adminAccess.role === "super_owner";

        const isLegacyOwner =
          adminAccess?.available !== true &&
          data.profile?.role === "owner";

        if (!cancelled) {
          setCanSeePlatformLinks(
            isNewSuperOwner || isLegacyOwner,
          );
        }
      } catch {
        if (!cancelled) {
          setCanSeePlatformLinks(false);
        }
      }
    }

    void loadAccess();

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="min-h-screen bg-[#090B18]">
      <nav className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 pb-3 pt-4 sm:px-6">
        <Link
          href="/admin"
          className="rounded-lg border border-white/10 px-3 py-2 text-xs text-white/65 hover:bg-white/[0.05]"
        >
          Административная панель
        </Link>

        {canSeePlatformLinks && (
          <>
            <Link
              href="/admin/passes"
              className="rounded-lg border border-violet-400/25 px-3 py-2 text-xs text-violet-100 hover:bg-violet-400/[0.08]"
            >
              Абонементы
            </Link>

            <Link
              href="/admin/services"
              className="rounded-lg border border-violet-400/25 px-3 py-2 text-xs text-violet-100 hover:bg-violet-400/[0.08]"
            >
              Дополнительные услуги
            </Link>

            <Link
              href="/admin/discounts"
              className="rounded-lg border border-violet-400/25 px-3 py-2 text-xs text-violet-100 hover:bg-violet-400/[0.08]"
            >
              Скидки и промокоды
            </Link>
          </>
        )}
      </nav>

      {children}
    </div>
  );
}
