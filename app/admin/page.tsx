
"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import Link from "next/link";

type AdminRole = "super_owner" | "club_owner" | "staff";

type Profile = {
  id: string;
  phone: string;
  role: "owner" | "staff" | "customer";
  createdAt: string;
};

type ProfileAdminAccess = {
  available: boolean;
  role: AdminRole | null;
  isSuperOwner: boolean;
  memberships: {
    studio_id: string;
    membership_type: "club_owner" | "staff";
    status: "active";
  }[];
};

type PermissionAccess = {
  success?: boolean;
  role?: AdminRole;
  is_super_owner?: boolean;
  platform_permissions?: string[];
  clubs?: {
    studio_id: string;
    membership_type: "club_owner" | "staff";
    permissions: string[];
  }[];
};

type Screen =
  | "loading"
  | "login-required"
  | "forbidden"
  | "password"
  | "dashboard"
  | "club-owner-dashboard"
  | "staff-dashboard"
  | "error";

type DashboardItem = {
  title: string;
  description: string;
  href: string;
  permission: string;
  platform?: boolean;
};

const dashboardItems: DashboardItem[] = [
  {
    title: "Бронирования",
    description: "Просмотр, поиск и работа с бронированиями клуба",
    href: "/admin/bookings",
    permission: "bookings.view",
  },
  {
    title: "Расписание",
    description: "Рабочие часы и исключения в расписании",
    href: "/admin/schedule",
    permission: "schedule.view",
  },
  {
    title: "Цены",
    description: "Тарифы и стоимость игровых слотов",
    href: "/admin/prices",
    permission: "prices.view",
  },
  {
    title: "Настройки бронирования",
    description: "Параметры слотов, резервирования и продления",
    href: "/admin/booking-settings",
    permission: "booking_settings.view",
  },
  {
    title: "Клиенты",
    description: "Клиентские профили и доступная история",
    href: "/admin/customers",
    permission: "clients.list.view",
  },
  {
    title: "Оборудование",
    description: "Состояние контроллеров и доступ к управлению",
    href: "/admin/equipment",
    permission: "equipment.view",
  },
  {
    title: "Дополнительные услуги",
    description: "Просмотр и настройка услуг клуба",
    href: "/admin/services",
    permission: "services.view",
  },
  {
    title: "Города и клубы",
    description: "Управление городами и клубами платформы",
    href: "/admin/locations",
    permission: "clubs.manage",
    platform: true,
  },
  {
    title: "Мои клубы и столы",
    description: "Назначенные клубы и управление игровыми столами",
    href: "/admin/locations",
    permission: "tables.view",
  },
  
  {
    title: "Сотрудники",
    description: "Управление доступом сотрудников и должностными шаблонами",
    href: "/admin/staff",
    permission: "staff.manage",
  },

];

const legacyDashboardItems = [
  {
    title: "Бронирования",
    description: "Просмотр, поиск и отмена временных резервов",
    href: "/admin/bookings",
  },
  {
    title: "Расписание",
    description: "Рабочие часы и исключения в расписании",
    href: "/admin/schedule",
  },
  {
    title: "Цены",
    description: "Тарифы и стоимость игровых слотов",
    href: "/admin/prices",
  },
  {
    title: "Города и клубы",
    description: "Управление клубами и их параметрами",
    href: "/admin/locations",
  },
  {
    title: "Настройки бронирования",
    description: "Длительности, шаг слотов и время удержания",
    href: "/admin/booking-settings",
  },
  {
    title: "Клиенты",
    description: "Клиентские профили и история бронирований",
    href: "/admin/customers",
  },
];

export default function AdminPage() {
  const [screen, setScreen] = useState<Screen>("loading");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [adminAccess, setAdminAccess] =
    useState<ProfileAdminAccess | null>(null);
  const [permissionAccess, setPermissionAccess] =
    useState<PermissionAccess | null>(null);
  const [legacyMode, setLegacyMode] = useState(false);
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function loadPermissionAccess(): Promise<PermissionAccess> {
    const response = await fetch("/api/admin/access", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(
        "Не удалось загрузить административные разрешения.",
      );
    }

    const data =
      (await response.json()) as PermissionAccess;

    if (
      data.success !== true ||
      !Array.isArray(data.platform_permissions) ||
      !Array.isArray(data.clubs)
    ) {
      throw new Error(
        "Сервер вернул некорректные административные разрешения.",
      );
    }

    return data;
  }

  useEffect(() => {
    let cancelled = false;

    async function checkAccess() {
      try {
        const profileResponse = await fetch(
          "/api/account/profile",
          {
            cache: "no-store",
            credentials: "same-origin",
          },
        );

        if (profileResponse.status === 401) {
          if (!cancelled) setScreen("login-required");
          return;
        }

        if (!profileResponse.ok) {
          throw new Error("Не удалось проверить профиль.");
        }

        const profileData = await profileResponse.json();
        const currentProfile = profileData.profile as
          | Profile
          | undefined;
        const currentAdminAccess = profileData.adminAccess as
          | ProfileAdminAccess
          | undefined;

        if (!currentProfile) {
          throw new Error("Профиль не найден.");
        }

        if (cancelled) return;

        setProfile(currentProfile);

        if (
          currentAdminAccess?.available === true &&
          currentAdminAccess.role
        ) {
          setAdminAccess(currentAdminAccess);

          if (currentAdminAccess.role === "super_owner") {
            const statusResponse = await fetch(
              "/api/admin/owner-status",
              {
                cache: "no-store",
                credentials: "same-origin",
              },
            );

            if (cancelled) return;

            if (statusResponse.status === 401) {
              setScreen("password");
              return;
            }

            if (!statusResponse.ok) {
              throw new Error(
                "Не удалось проверить доступ владельца платформы.",
              );
            }

            const permissions = await loadPermissionAccess();

            if (cancelled) return;

            setPermissionAccess(permissions);
            setScreen("dashboard");
            return;
          }

          const permissions = await loadPermissionAccess();

          if (cancelled) return;

          setPermissionAccess(permissions);

          setScreen(
            currentAdminAccess.role === "club_owner"
              ? "club-owner-dashboard"
              : "staff-dashboard",
          );
          return;
        }

        // Совместимость со старой системой до активации
        // новой схемы ролей в Supabase.
        if (currentProfile.role === "staff") {
          setLegacyMode(true);
          setScreen("staff-dashboard");
          return;
        }

        if (currentProfile.role !== "owner") {
          setScreen("forbidden");
          return;
        }

        const statusResponse = await fetch(
          "/api/admin/owner-status",
          {
            cache: "no-store",
            credentials: "same-origin",
          },
        );

        if (cancelled) return;

        if (statusResponse.ok) {
          setLegacyMode(true);
          setScreen("dashboard");
          return;
        }

        if (statusResponse.status === 401) {
          setScreen("password");
          return;
        }

        throw new Error(
          "Не удалось проверить доступ владельца.",
        );
      } catch (error) {
        if (!cancelled) {
          setMessage(
            error instanceof Error
              ? error.message
              : "Не удалось связаться с сервером.",
          );
          setScreen("error");
        }
      }
    }

    void checkAccess();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handlePasswordSubmit(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    if (!password || submitting) return;

    setSubmitting(true);
    setMessage("");

    try {
      const response = await fetch("/api/admin/owner-login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ password }),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        setMessage(
          typeof data.error === "string"
            ? data.error
            : "Не удалось выполнить вход.",
        );
        return;
      }

      const statusResponse = await fetch(
        "/api/admin/owner-status",
        {
          cache: "no-store",
          credentials: "same-origin",
        },
      );

      if (!statusResponse.ok) {
        setMessage(
          "Пароль принят, но подтвердить доступ не удалось. Обновите страницу.",
        );
        return;
      }

      setPassword("");

      if (!legacyMode) {
        try {
          const permissions = await loadPermissionAccess();
          setPermissionAccess(permissions);
        } catch {
          setMessage(
            "Пароль принят, но разрешения платформы не загрузились. Обновите страницу.",
          );
          return;
        }
      }

      setScreen("dashboard");
    } catch {
      setMessage("Ошибка соединения. Попробуйте ещё раз.");
    } finally {
      setSubmitting(false);
    }
  }

  const allowedItems = useMemo(() => {
    if (legacyMode) {
      return legacyDashboardItems;
    }

    if (!permissionAccess) {
      return [];
    }

    const platformPermissions = new Set(
      permissionAccess.platform_permissions ?? [],
    );

    const isSuperOwner =
      permissionAccess.role === "super_owner" ||
      permissionAccess.is_super_owner === true;

    const clubPermissions = new Set(
      (permissionAccess.clubs ?? []).flatMap(
        (club) => club.permissions,
      ),
    );

    return dashboardItems.filter((item) => {
      if (item.platform) {
        return (
          isSuperOwner ||
          platformPermissions.has(item.permission)
        );
      }

      // Для super_owner уже есть отдельная карточка
      // управления городами и клубами платформы.
      if (
        isSuperOwner &&
        item.href === "/admin/locations"
      ) {
        return false;
      }

      if (isSuperOwner) {
        return true;
      }

      if (item.permission === "tables.view") {
        return (
          clubPermissions.has("tables.view") ||
          clubPermissions.has("tables.manage")
        );
      }

      return clubPermissions.has(item.permission);
    });
  }, [legacyMode, permissionAccess]);

  function renderPanel(title: string, description: string) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#0b0914] px-5 py-12 text-white">
        <section className="w-full max-w-md rounded-3xl border border-white/10 bg-[#151121] p-7 shadow-2xl sm:p-9">
          <Link
            href="/"
            className="text-sm font-semibold tracking-[0.22em] text-violet-300"
          >
            PONGLAB
          </Link>

          <h1 className="mt-7 text-2xl font-semibold">
            {title}
          </h1>

          <p className="mt-3 text-sm leading-6 text-white/65">
            {description}
          </p>

          {message && (
            <p
              role="alert"
              className="mt-5 rounded-xl border border-red-400/20 bg-red-400/10 p-3 text-sm text-red-200"
            >
              {message}
            </p>
          )}

          <Link
            href="/"
            className="mt-7 inline-flex rounded-xl bg-white px-5 py-3 text-sm font-semibold text-[#151121] transition hover:bg-violet-100"
          >
            Вернуться на сайт
          </Link>
        </section>
      </main>
    );
  }

  if (screen === "loading") {
    return renderPanel(
      "Проверяем доступ",
      "Проверяем сессию и права пользователя. Это может занять несколько секунд.",
    );
  }

  if (screen === "login-required") {
    return renderPanel(
      "Войдите в аккаунт",
      "Сначала откройте личный кабинет на главной странице и подтвердите свой номер телефона. Затем вернитесь сюда.",
    );
  }

  if (screen === "forbidden") {
    return renderPanel(
      "Нет доступа",
      "У пользователя нет активных административных прав. Обратитесь к владельцу платформы.",
    );
  }

  if (screen === "error") {
    return renderPanel(
      "Ошибка проверки",
      message || "Не удалось проверить доступ.",
    );
  }

  if (screen === "password") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#0b0914] px-5 py-12 text-white">
        <section className="w-full max-w-md rounded-3xl border border-white/10 bg-[#151121] p-7 shadow-2xl sm:p-9">
          <Link
            href="/"
            className="text-sm font-semibold tracking-[0.22em] text-violet-300"
          >
            PONGLAB
          </Link>

          <div className="mt-8 flex h-12 w-12 items-center justify-center rounded-2xl border border-violet-300/20 bg-violet-400/10 text-xl text-violet-200">
            ◈
          </div>

          <h1 className="mt-6 text-2xl font-semibold">
            Панель владельца платформы
          </h1>

          <p className="mt-3 text-sm leading-6 text-white/65">
            Номер подтверждён. Введите дополнительный пароль
            для получения доступа к управлению платформой.
          </p>

          {profile && (
            <div className="mt-5 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
              <p className="text-xs text-white/45">
                Вы вошли как
              </p>
              <p className="mt-1 text-sm font-medium">
                {profile.phone}
              </p>
            </div>
          )}

          <form
            onSubmit={handlePasswordSubmit}
            className="mt-6 space-y-4"
          >
            <label
              htmlFor="owner-password"
              className="block text-sm text-white/80"
            >
              Пароль владельца платформы
            </label>

            <input
              id="owner-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) =>
                setPassword(event.target.value)
              }
              required
              maxLength={1024}
              disabled={submitting}
              className="w-full rounded-xl border border-white/15 bg-black/20 px-4 py-3.5 text-white outline-none transition placeholder:text-white/30 focus:border-violet-400 disabled:opacity-60"
              placeholder="Введите пароль"
            />

            {message && (
              <p
                role="alert"
                className="text-sm leading-5 text-red-300"
              >
                {message}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting || !password}
              className="w-full rounded-xl bg-violet-500 px-5 py-3.5 font-semibold text-white transition hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? "Проверяем…" : "Войти в панель"}
            </button>
          </form>

          <Link
            href="/"
            className="mt-5 inline-block text-sm text-white/50 transition hover:text-white"
          >
            Вернуться на сайт
          </Link>
        </section>
      </main>
    );
  }

  const isClubOwner = screen === "club-owner-dashboard";
  const isStaff = screen === "staff-dashboard";

  const roleTitle = isClubOwner
    ? "Панель владельца клуба"
    : isStaff
      ? "Панель сотрудника"
      : "Панель управления";

  const roleDescription = isClubOwner
    ? "Разделы управления клубами, в которых у вас есть права владельца."
    : isStaff
      ? "Рабочие разделы, доступные по назначенным разрешениям."
      : "Управление платформой PongLab.";

  const activeMemberships =
    permissionAccess?.clubs ?? [];

  return (
    <main className="min-h-screen bg-[#0b0914] px-5 py-8 text-white sm:px-8">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-6">
        <div>
          <Link
            href="/"
            className="text-sm font-semibold tracking-[0.22em] text-violet-300"
          >
            PONGLAB
          </Link>

          <h1 className="mt-3 text-2xl font-semibold">
            {roleTitle}
          </h1>

          <p className="mt-1 text-sm text-white/50">
            {profile
              ? `Аккаунт: ${profile.phone}`
              : "Административная панель"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/"
            className="inline-flex items-center justify-center rounded-xl border border-white/15 px-4 py-2.5 text-sm font-medium text-white/80 transition hover:border-violet-300/40 hover:bg-white/5 hover:text-white"
          >
            ← Вернуться на сайт
          </Link>

          <span className="rounded-full border border-emerald-300/20 bg-emerald-300/10 px-3 py-1.5 text-xs text-emerald-200">
            Доступ подтверждён
          </span>
        </div>
      </header>

      <section className="mt-8">
        <h2 className="text-lg font-semibold">
          {isClubOwner || isStaff
            ? "Ваши рабочие разделы"
            : "Управление PongLab"}
        </h2>

        <p className="mt-2 max-w-2xl text-sm leading-6 text-white/60">
          {roleDescription}
        </p>

        {!legacyMode && (
          <p className="mt-3 text-xs text-white/40">
            Активных клубных назначений: {activeMemberships.length}
          </p>
        )}

        {allowedItems.length > 0 ? (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {allowedItems.map((item) => (
              <Link
                key={item.title}
                href={item.href}
                className="group rounded-2xl border border-white/10 bg-[#151121] p-5 transition hover:border-violet-300/30 hover:bg-[#1a1527]"
              >
                <h3 className="font-semibold">
                  {item.title}
                </h3>

                <p className="mt-2 text-sm leading-6 text-white/55">
                  {item.description}
                </p>

                <span className="mt-4 inline-block text-xs text-violet-300">
                  Открыть раздел →
                </span>
              </Link>
            ))}
          </div>
        ) : (
          <div className="mt-6 rounded-2xl border border-white/10 bg-[#151121] p-5">
            <h3 className="font-semibold">
              Нет доступных разделов
            </h3>

            <p className="mt-2 text-sm leading-6 text-white/55">
              Для этой учётной записи пока не назначены разрешения
              на рабочие разделы. Обратитесь к владельцу платформы.
            </p>
          </div>
        )}
      </section>
    </main>
  );
}
