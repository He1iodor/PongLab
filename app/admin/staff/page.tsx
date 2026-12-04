
"use client";

import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import Link from "next/link";

type AdminRole = "super_owner" | "club_owner" | "staff";

type Club = {
  id: string;
  name: string;
  address: string | null;
  is_active: boolean;
};

type ClubAccess = {
  studio_id: string;
  membership_type: "club_owner" | "staff";
  permissions: string[];
};

type AdminAccessResponse = {
  success?: boolean;
  role?: AdminRole;
  is_super_owner?: boolean;
  clubs?: ClubAccess[];
  platform_permissions?: string[];
};

type Employee = {
  user_id: string;
  studio_id: string;
  full_name: string | null;
  phone: string | null;
  user_created_at: string | null;
  membership_type: "staff";
  status: "active" | "suspended" | "revoked";
  created_at: string;
  updated_at: string;
  reason: string | null;
};

type Permission = {
  permission_key: string;
  scope_type: "club" | "platform";
  category: string;
  display_name: string;
  description: string | null;
  is_assignable: boolean;
  is_deprecated: boolean;
  is_sensitive: boolean;
  granted: boolean;
};

type TemplatePermission = {
  permission_key: string;
  scope_type: "club";
};

type Template = {
  id: string;
  studio_id: null;
  template_key: string;
  title: string;
  description: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  staff_permission_template_items: TemplatePermission[];
};

type TemplateAvailablePermission = {
  permission_key: string;
  category: string;
  display_name: string;
  description: string | null;
  is_sensitive: boolean;
};

type NotificationGrant = {
  user_id: string;
  studio_id: string;
  event_type: string;
  channel: "panel" | "telegram" | "max";
  enabled: boolean;
  is_mandatory: boolean;
  reason: string | null;
};

type NotificationEvent = {
  key: string;
  title: string;
};

const NOTIFICATION_EVENTS: NotificationEvent[] = [
  { key: "booking", title: "Новые бронирования" },
  { key: "payment", title: "Оплаты" },
  { key: "support", title: "Обращения в поддержку" },
  { key: "equipment", title: "Оборудование" },
  { key: "system", title: "Системные события" },
  { key: "extension_offer", title: "Предложения продления" },
  { key: "training", title: "Тренировки" },
  { key: "schedule", title: "Расписание" },
  { key: "booking_cancelled", title: "Отмена бронирования" },
  { key: "booking_transfer", title: "Перенос бронирования" },
  { key: "payment_status", title: "Изменение статуса оплаты" },
  { key: "refund_request", title: "Запросы на возврат" },
  { key: "task", title: "Задачи" },
];

const CHANNELS = [
  { key: "panel", title: "Панель" },
  { key: "telegram", title: "Telegram" },
  { key: "max", title: "MAX" },
] as const;

type Tab = "employees" | "templates";

async function apiRequest<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(init?.body
        ? { "Content-Type": "application/json" }
        : {}),
      ...init?.headers,
    },
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      data && typeof data.error === "string"
        ? data.error
        : `Ошибка запроса (${response.status}).`;

    throw new Error(message);
  }

  return data as T;
}

function formatDate(value: string | null | undefined) {
  if (!value) return "—";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("ru-RU", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function statusLabel(status: Employee["status"]) {
  if (status === "active") return "Активен";
  if (status === "suspended") return "Приостановлен";
  return "Доступ отозван";
}

function statusClass(status: Employee["status"]) {
  if (status === "active") {
    return "border-emerald-400/20 bg-emerald-400/10 text-emerald-200";
  }

  if (status === "suspended") {
    return "border-amber-400/20 bg-amber-400/10 text-amber-200";
  }

  return "border-red-400/20 bg-red-400/10 text-red-200";
}

export default function AdminStaffPage() {
  const [role, setRole] = useState<AdminRole | null>(null);
  const [clubs, setClubs] = useState<Club[]>([]);
  const [clubAccess, setClubAccess] = useState<ClubAccess[]>([]);
  const [selectedClubId, setSelectedClubId] = useState("");

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState("");

  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [notifications, setNotifications] = useState<NotificationGrant[]>([]);

  const [templates, setTemplates] = useState<Template[]>([]);
  const [availableTemplatePermissions, setAvailableTemplatePermissions] =
    useState<TemplateAvailablePermission[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");

  const [tab, setTab] = useState<Tab>("employees");
  const [employeePanel, setEmployeePanel] = useState<
    "permissions" | "notifications"
  >("permissions");

  const [loading, setLoading] = useState(true);
  const [loadingEmployees, setLoadingEmployees] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [saving, setSaving] = useState(false);

  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [reason, setReason] = useState("");
  const [membershipReason, setMembershipReason] = useState("");

  const [templateKey, setTemplateKey] = useState("");
  const [templateTitle, setTemplateTitle] = useState("");
  const [templateDescription, setTemplateDescription] = useState("");
  const [templatePermissionKey, setTemplatePermissionKey] = useState("");
  const [templateReason, setTemplateReason] = useState("");

  const [editingTemplateId, setEditingTemplateId] = useState("");
  const [editingTemplateTitle, setEditingTemplateTitle] = useState("");
  const [editingTemplateDescription, setEditingTemplateDescription] =
    useState("");

  const [confirmSync, setConfirmSync] = useState(false);

  const isSuperOwner = role === "super_owner";

  const selectedClub = useMemo(
    () => clubs.find((club) => club.id === selectedClubId) ?? null,
    [clubs, selectedClubId],
  );

  const selectedEmployee = useMemo(
    () =>
      employees.find(
        (employee) => employee.user_id === selectedEmployeeId,
      ) ?? null,
    [employees, selectedEmployeeId],
  );

  const selectedTemplate = useMemo(
    () =>
      templates.find(
        (template) => template.id === selectedTemplateId,
      ) ?? null,
    [templates, selectedTemplateId],
  );

  const canManageStaff = useMemo(() => {
    if (isSuperOwner) return true;

    return clubAccess.some(
      (club) =>
        club.studio_id === selectedClubId &&
        club.permissions.includes("staff.manage"),
    );
  }, [clubAccess, isSuperOwner, selectedClubId]);

  const canManageTemplates = isSuperOwner;

  const activeEmployees = useMemo(
    () => employees.filter((employee) => employee.status === "active"),
    [employees],
  );

  const loadEmployees = useCallback(async (studioId: string) => {
    if (!studioId) {
      setEmployees([]);
      setSelectedEmployeeId("");
      return;
    }

    setLoadingEmployees(true);
    setError("");

    try {
      const data = await apiRequest<{
        success: boolean;
        employees: Employee[];
      }>(
        `/api/admin/staff?studio_id=${encodeURIComponent(studioId)}`,
      );

      const nextEmployees = Array.isArray(data.employees)
        ? data.employees
        : [];

      setEmployees(nextEmployees);

      setSelectedEmployeeId((current) => {
        if (
          current &&
          nextEmployees.some((employee) => employee.user_id === current)
        ) {
          return current;
        }

        return nextEmployees.find(
          (employee) => employee.status === "active",
        )?.user_id ?? "";
      });
    } catch (e) {
      setEmployees([]);
      setSelectedEmployeeId("");
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось загрузить сотрудников.",
      );
    } finally {
      setLoadingEmployees(false);
    }
  }, []);

  const loadTemplates = useCallback(async (studioId: string) => {
    if (!studioId) {
      setTemplates([]);
      setAvailableTemplatePermissions([]);
      return;
    }

    setLoadingTemplates(true);

    try {
      const suffix = isSuperOwner ? "&include_inactive=true" : "";

      const data = await apiRequest<{
        success: boolean;
        templates: Template[];
        available_permissions: TemplateAvailablePermission[];
      }>(
        `/api/admin/staff/templates?studio_id=${encodeURIComponent(
          studioId,
        )}${suffix}`,
      );

      setTemplates(
        Array.isArray(data.templates) ? data.templates : [],
      );

      setAvailableTemplatePermissions(
        Array.isArray(data.available_permissions)
          ? data.available_permissions
          : [],
      );

      setSelectedTemplateId((current) => {
        if (
          current &&
          data.templates?.some((item) => item.id === current)
        ) {
          return current;
        }

        return data.templates?.find((item) => item.is_active)?.id ?? "";
      });
    } catch (e) {
      setTemplates([]);
      setAvailableTemplatePermissions([]);
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось загрузить шаблоны.",
      );
    } finally {
      setLoadingTemplates(false);
    }
  }, [isSuperOwner]);

  const loadEmployeeDetails = useCallback(
    async (studioId: string, userId: string) => {
      if (!studioId || !userId) {
        setPermissions([]);
        setNotifications([]);
        return;
      }

      setLoadingDetails(true);
      setError("");

      try {
        const [permissionData, notificationData] = await Promise.all([
          apiRequest<{
            success: boolean;
            permissions: Permission[];
          }>(
            `/api/admin/staff/permissions?studio_id=${encodeURIComponent(
              studioId,
            )}&user_id=${encodeURIComponent(userId)}`,
          ),

          apiRequest<{
            success: boolean;
            grants: NotificationGrant[];
          }>(
            `/api/admin/staff/notifications?studio_id=${encodeURIComponent(
              studioId,
            )}&user_id=${encodeURIComponent(userId)}`,
          ),
        ]);

        setPermissions(
          Array.isArray(permissionData.permissions)
            ? permissionData.permissions
            : [],
        );

        setNotifications(
          Array.isArray(notificationData.grants)
            ? notificationData.grants
            : [],
        );
      } catch (e) {
        setPermissions([]);
        setNotifications([]);
        setError(
          e instanceof Error
            ? e.message
            : "Не удалось загрузить настройки сотрудника.",
        );
      } finally {
        setLoadingDetails(false);
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;

    async function initialize() {
      setLoading(true);
      setError("");

      try {
        const access = await apiRequest<AdminAccessResponse>(
          "/api/admin/access",
        );

        if (
          access.success !== true ||
          !Array.isArray(access.clubs)
        ) {
          throw new Error(
            "Сервер не вернул административные разрешения.",
          );
        }

        const nextRole = access.role ?? null;
        const nextAccess = access.clubs ?? [];

        const clubsData = await apiRequest<{ clubs: Club[] }>(
          "/api/admin/clubs",
        );

        const allClubs = Array.isArray(clubsData.clubs)
          ? clubsData.clubs
          : [];

        const permittedClubs = allClubs.filter((club) => {
          if (nextRole === "super_owner") return true;

          const membership = nextAccess.find(
            (item) => item.studio_id === club.id,
          );

          return membership?.permissions.includes("staff.manage") === true;
        });

        if (cancelled) return;

        setRole(nextRole);
        setClubAccess(nextAccess);
        setClubs(permittedClubs);

        const initialClub =
          permittedClubs.find((club) => club.is_active) ??
          permittedClubs[0];

        setSelectedClubId(initialClub?.id ?? "");

        if (!initialClub) {
          setEmployees([]);
          setSelectedEmployeeId("");
        }
      } catch (e) {
        if (!cancelled) {
          setError(
            e instanceof Error
              ? e.message
              : "Не удалось проверить административный доступ.",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void initialize();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedClubId) return;

    void loadEmployees(selectedClubId);
    void loadTemplates(selectedClubId);
  }, [selectedClubId, loadEmployees, loadTemplates]);

  useEffect(() => {
    if (!selectedClubId || !selectedEmployeeId) {
      setPermissions([]);
      setNotifications([]);
      return;
    }

    const employee = employees.find(
      (item) => item.user_id === selectedEmployeeId,
    );

    if (!employee || employee.status !== "active") {
      setPermissions([]);
      setNotifications([]);
      return;
    }

    void loadEmployeeDetails(selectedClubId, selectedEmployeeId);
  }, [
    selectedClubId,
    selectedEmployeeId,
    employees,
    loadEmployeeDetails,
  ]);

  function clearFeedback() {
    setError("");
    setMessage("");
  }

  async function changeMembership(
    action: "grant" | "suspend" | "revoke",
  ) {
    if (!selectedClubId || !selectedEmployeeId || saving) return;

    if (
      (action === "suspend" || action === "revoke") &&
      !membershipReason.trim()
    ) {
      setError("Укажите причину изменения статуса.");
      return;
    }

    const confirmation =
      action === "revoke"
        ? "Отозвать доступ сотрудника к этому клубу?"
        : action === "suspend"
          ? "Приостановить доступ сотрудника?"
          : "Активировать доступ сотрудника?";

    if (!window.confirm(confirmation)) return;

    setSaving(true);
    clearFeedback();

    try {
      await apiRequest("/api/admin/staff", {
        method: "POST",
        body: JSON.stringify({
          studio_id: selectedClubId,
          target_user_id: selectedEmployeeId,
          action,
          reason: membershipReason.trim() || null,
        }),
      });

      setMembershipReason("");
      setMessage("Статус сотрудника обновлён.");
      await loadEmployees(selectedClubId);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось изменить статус сотрудника.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function changePermission(
    permissionKey: string,
    action: "grant" | "revoke",
  ) {
    if (!selectedClubId || !selectedEmployeeId || saving) return;

    setSaving(true);
    clearFeedback();

    try {
      await apiRequest("/api/admin/staff/permissions", {
        method: "POST",
        body: JSON.stringify({
          studio_id: selectedClubId,
          target_user_id: selectedEmployeeId,
          permission_key: permissionKey,
          action,
          reason: reason.trim() || null,
        }),
      });

      setMessage(
        action === "grant"
          ? "Разрешение выдано."
          : "Разрешение отозвано.",
      );

      await loadEmployeeDetails(selectedClubId, selectedEmployeeId);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось изменить разрешение.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function changeNotification(
    eventType: string,
    channel: "panel" | "telegram" | "max",
    enabled: boolean,
    isMandatory: boolean,
  ) {
    if (!selectedClubId || !selectedEmployeeId || saving) return;

    setSaving(true);
    clearFeedback();

    try {
      await apiRequest("/api/admin/staff/notifications", {
        method: "POST",
        body: JSON.stringify({
          studio_id: selectedClubId,
          target_user_id: selectedEmployeeId,
          event_type: eventType,
          channel,
          enabled,
          is_mandatory: isMandatory,
          reason: reason.trim() || null,
        }),
      });

      setMessage("Настройки уведомлений обновлены.");

      const data = await apiRequest<{
        grants: NotificationGrant[];
      }>(
        `/api/admin/staff/notifications?studio_id=${encodeURIComponent(
          selectedClubId,
        )}&user_id=${encodeURIComponent(selectedEmployeeId)}`,
      );

      setNotifications(data.grants ?? []);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось изменить настройки уведомлений.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function applyTemplate(action: "apply" | "sync") {
    if (
      !selectedClubId ||
      !selectedEmployeeId ||
      !selectedTemplateId ||
      saving
    ) {
      return;
    }

    if (action === "sync" && !confirmSync) {
      setConfirmSync(true);
      return;
    }

    setSaving(true);
    clearFeedback();

    try {
      const result = await apiRequest<{
        success: boolean;
        template_permission_count: number;
        granted_or_reactivated_count: number;
        revoked_count: number;
        full_replacement: boolean;
      }>("/api/admin/staff/templates/apply", {
        method: "POST",
        body: JSON.stringify({
          studio_id: selectedClubId,
          target_user_id: selectedEmployeeId,
          template_id: selectedTemplateId,
          action,
          reason: reason.trim() || null,
        }),
      });

      setConfirmSync(false);

      setMessage(
        `Шаблон обработан. Прав в шаблоне: ${
          result.template_permission_count
        }; выдано или восстановлено: ${
          result.granted_or_reactivated_count
        }; отозвано: ${result.revoked_count}.`,
      );

      await loadEmployeeDetails(selectedClubId, selectedEmployeeId);
    } catch (e) {
      setConfirmSync(false);
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось применить шаблон.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function createTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!templateKey.trim() || !templateTitle.trim() || saving) return;

    setSaving(true);
    clearFeedback();

    try {
      const result = await apiRequest<{ template: Template }>(
        "/api/admin/staff/templates",
        {
          method: "POST",
          body: JSON.stringify({
            template_key: templateKey.trim(),
            title: templateTitle.trim(),
            description: templateDescription.trim() || null,
          }),
        },
      );

      setTemplateKey("");
      setTemplateTitle("");
      setTemplateDescription("");
      setSelectedTemplateId(result.template.id);
      setMessage("Глобальный шаблон создан.");

      await loadTemplates(selectedClubId);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось создать шаблон.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function updateTemplate(
    templateId: string,
    data: Record<string, unknown>,
  ) {
    if (saving) return;

    setSaving(true);
    clearFeedback();

    try {
      await apiRequest(
        `/api/admin/staff/templates?id=${encodeURIComponent(templateId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(data),
        },
      );

      setMessage("Шаблон обновлён.");
      setEditingTemplateId("");

      await loadTemplates(selectedClubId);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось изменить шаблон.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function addTemplatePermission() {
    if (
      !selectedTemplateId ||
      !templatePermissionKey ||
      saving
    ) {
      return;
    }

    setSaving(true);
    clearFeedback();

    try {
      await apiRequest("/api/admin/staff/templates/permissions", {
        method: "POST",
        body: JSON.stringify({
          template_id: selectedTemplateId,
          permission_key: templatePermissionKey,
          reason: templateReason.trim() || null,
        }),
      });

      setTemplatePermissionKey("");
      setTemplateReason("");
      setMessage("Разрешение добавлено в шаблон.");

      await loadTemplates(selectedClubId);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось добавить разрешение.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function removeTemplatePermission(permissionKey: string) {
    if (!selectedTemplateId || saving) return;

    if (!window.confirm("Удалить разрешение из шаблона?")) return;

    setSaving(true);
    clearFeedback();

    try {
      await apiRequest(
        `/api/admin/staff/templates/permissions?template_id=${encodeURIComponent(
          selectedTemplateId,
        )}&permission_key=${encodeURIComponent(permissionKey)}`,
        {
          method: "DELETE",
          body: JSON.stringify({
            reason: templateReason.trim() || null,
          }),
        },
      );

      setMessage("Разрешение удалено из шаблона.");
      await loadTemplates(selectedClubId);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось удалить разрешение.",
      );
    } finally {
      setSaving(false);
    }
  }

  function renderNotice() {
    return (
      <>
        {error && (
          <div
            role="alert"
            className="mb-5 rounded-xl border border-red-400/20 bg-red-400/10 p-4 text-sm text-red-200"
          >
            {error}
          </div>
        )}

        {message && (
          <div
            role="status"
            className="mb-5 rounded-xl border border-emerald-400/20 bg-emerald-400/10 p-4 text-sm text-emerald-200"
          >
            {message}
          </div>
        )}
      </>
    );
  }

  if (loading) {
    return (
      <main className="min-h-screen bg-[#0b0914] px-5 py-12 text-white">
        <div className="mx-auto max-w-6xl">
          <p className="text-sm text-white/60">
            Проверяем доступ и загружаем клубы…
          </p>
        </div>
      </main>
    );
  }

  if (error && clubs.length === 0) {
    return (
      <main className="min-h-screen bg-[#0b0914] px-5 py-12 text-white">
        <div className="mx-auto max-w-3xl">
          <h1 className="text-2xl font-semibold">Сотрудники</h1>
          <div className="mt-5 rounded-xl border border-red-400/20 bg-red-400/10 p-4 text-sm text-red-200">
            {error}
          </div>
          <Link
            href="/admin"
            className="mt-6 inline-flex rounded-xl border border-white/15 px-4 py-2 text-sm text-white/70 hover:bg-white/5"
          >
            Вернуться в панель
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#0b0914] px-4 py-8 text-white sm:px-8">
      <div className="mx-auto max-w-6xl">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-6">
          <div>
            <Link
              href="/admin"
              className="text-sm text-violet-300 hover:text-violet-200"
            >
              ← Административная панель
            </Link>

            <h1 className="mt-4 text-2xl font-semibold">
              Сотрудники и разрешения
            </h1>

            <p className="mt-2 max-w-2xl text-sm leading-6 text-white/55">
              Управление доступом сотрудников к функциям выбранного клуба,
              настройка уведомлений и использование должностных шаблонов.
            </p>
          </div>

          <span className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-white/60">
            {isSuperOwner ? "Super Owner" : "Клубный доступ"}
          </span>
        </header>

        <section className="mt-6 rounded-2xl border border-white/10 bg-[#151121] p-5">
          <label
            htmlFor="staff-club"
            className="mb-2 block text-sm font-medium text-white/75"
          >
            Клуб
          </label>

          <select
            id="staff-club"
            value={selectedClubId}
            onChange={(event) => {
              setSelectedClubId(event.target.value);
              setSelectedEmployeeId("");
              clearFeedback();
            }}
            className="w-full max-w-xl rounded-xl border border-white/15 bg-[#0d0a18] px-4 py-3 text-sm text-white outline-none focus:border-violet-400"
          >
            <option value="">Выберите клуб</option>
            {clubs.map((club) => (
              <option key={club.id} value={club.id}>
                {club.name}
                {!club.is_active ? " — неактивен" : ""}
              </option>
            ))}
          </select>

          {selectedClub && (
            <p className="mt-2 text-xs text-white/40">
              {selectedClub.address || "Адрес не указан"}
            </p>
          )}
        </section>

        {!selectedClubId ? (
          <div className="mt-6 rounded-2xl border border-white/10 bg-[#151121] p-6">
            <h2 className="font-semibold">Нет доступных клубов</h2>
            <p className="mt-2 text-sm leading-6 text-white/55">
              Для управления сотрудниками требуется разрешение
              staff.manage хотя бы в одном клубе.
            </p>
          </div>
        ) : (
          <>
            {renderNotice()}

            <nav className="mt-6 flex flex-wrap gap-2 border-b border-white/10 pb-3">
              <button
                type="button"
                onClick={() => setTab("employees")}
                className={`rounded-xl px-4 py-2.5 text-sm transition ${
                  tab === "employees"
                    ? "bg-violet-500 text-white"
                    : "border border-white/10 text-white/65 hover:bg-white/5"
                }`}
              >
                Сотрудники
              </button>

              <button
                type="button"
                onClick={() => setTab("templates")}
                className={`rounded-xl px-4 py-2.5 text-sm transition ${
                  tab === "templates"
                    ? "bg-violet-500 text-white"
                    : "border border-white/10 text-white/65 hover:bg-white/5"
                }`}
              >
                Шаблоны разрешений
              </button>
            </nav>

            {tab === "employees" && (
              <section className="mt-6 grid gap-5 lg:grid-cols-[minmax(280px,0.8fr)_minmax(0,1.5fr)]">
                <div className="rounded-2xl border border-white/10 bg-[#151121] p-4">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="font-semibold">Список сотрудников</h2>

                    <span className="text-xs text-white/40">
                      {employees.length}
                    </span>
                  </div>

                  <div className="mt-2 text-xs text-white/40">
                    Активных: {activeEmployees.length}
                  </div>

                  {loadingEmployees ? (
                    <p className="mt-5 text-sm text-white/50">
                      Загружаем список…
                    </p>
                  ) : employees.length === 0 ? (
                    <p className="mt-5 text-sm leading-6 text-white/50">
                      В этом клубе пока нет записей о сотрудниках.
                    </p>
                  ) : (
                    <div className="mt-4 space-y-2">
                      {employees.map((employee) => {
                        const selected =
                          employee.user_id === selectedEmployeeId;

                        return (
                          <button
                            key={employee.user_id}
                            type="button"
                            onClick={() => {
                              setSelectedEmployeeId(employee.user_id);
                              setEmployeePanel("permissions");
                              setConfirmSync(false);
                              clearFeedback();
                            }}
                            className={`w-full rounded-xl border p-3 text-left transition ${
                              selected
                                ? "border-violet-400/40 bg-violet-400/10"
                                : "border-white/10 bg-black/10 hover:bg-white/[0.04]"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="text-sm font-medium">
                                {employee.full_name || "Имя не указано"}
                              </span>

                              <span
                                className={`shrink-0 rounded-full border px-2 py-1 text-[10px] ${statusClass(
                                  employee.status,
                                )}`}
                              >
                                {statusLabel(employee.status)}
                              </span>
                            </div>

                            <p className="mt-1 text-xs text-white/50">
                              {employee.phone || "Телефон не указан"}
                            </p>

                            <p className="mt-2 text-[11px] text-white/35">
                              Назначен: {formatDate(employee.created_at)}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="min-w-0 rounded-2xl border border-white/10 bg-[#151121] p-4 sm:p-5">
                  {!selectedEmployee ? (
                    <div className="py-8 text-center">
                      <h2 className="font-semibold">
                        Выберите сотрудника
                      </h2>
                      <p className="mt-2 text-sm text-white/50">
                        Здесь будут доступны индивидуальные разрешения,
                        уведомления и действия с членством.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
                        <div>
                          <h2 className="text-lg font-semibold">
                            {selectedEmployee.full_name || "Сотрудник"}
                          </h2>
                          <p className="mt-1 text-sm text-white/50">
                            {selectedEmployee.phone || "Телефон не указан"}
                          </p>
                          <p className="mt-2 text-xs text-white/40">
                            ID: {selectedEmployee.user_id}
                          </p>
                        </div>

                        <span
                          className={`rounded-full border px-3 py-1.5 text-xs ${statusClass(
                            selectedEmployee.status,
                          )}`}
                        >
                          {statusLabel(selectedEmployee.status)}
                        </span>
                      </div>

                      <div className="mt-4 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setEmployeePanel("permissions")}
                          className={`rounded-lg px-3 py-2 text-xs ${
                            employeePanel === "permissions"
                              ? "bg-violet-500 text-white"
                              : "border border-white/10 text-white/60"
                          }`}
                        >
                          Разрешения
                        </button>

                        <button
                          type="button"
                          onClick={() => setEmployeePanel("notifications")}
                          className={`rounded-lg px-3 py-2 text-xs ${
                            employeePanel === "notifications"
                              ? "bg-violet-500 text-white"
                              : "border border-white/10 text-white/60"
                          }`}
                        >
                          Уведомления
                        </button>
                      </div>

                      {selectedEmployee.status === "active" &&
                        employeePanel === "permissions" && (
                          <div className="mt-5">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <h3 className="font-semibold">
                                Индивидуальные разрешения
                              </h3>

                              <span className="text-xs text-white/40">
                                {permissions.filter((item) => item.granted).length}{" "}
                                активно
                              </span>
                            </div>

                            {loadingDetails ? (
                              <p className="mt-4 text-sm text-white/50">
                                Загружаем разрешения…
                              </p>
                            ) : (
                              <>
                                <div className="mt-4 space-y-2">
                                  {permissions.map((permission) => (
                                    <div
                                      key={permission.permission_key}
                                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/10 p-3"
                                    >
                                      <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span className="text-sm font-medium">
                                            {permission.display_name}
                                          </span>

                                          {permission.is_sensitive && (
                                            <span className="rounded-full border border-amber-400/20 bg-amber-400/10 px-2 py-0.5 text-[10px] text-amber-200">
                                              Чувствительное
                                            </span>
                                          )}
                                        </div>

                                        <p className="mt-1 text-xs text-white/45">
                                          {permission.description ||
                                            permission.permission_key}
                                        </p>

                                        <p className="mt-1 text-[10px] text-white/30">
                                          {permission.category} ·{" "}
                                          {permission.permission_key}
                                        </p>
                                      </div>

                                      <button
                                        type="button"
                                        disabled={saving}
                                        onClick={() =>
                                          void changePermission(
                                            permission.permission_key,
                                            permission.granted
                                              ? "revoke"
                                              : "grant",
                                          )
                                        }
                                        className={`rounded-lg px-3 py-2 text-xs disabled:opacity-50 ${
                                          permission.granted
                                            ? "border border-red-400/20 text-red-200 hover:bg-red-400/10"
                                            : "border border-emerald-400/20 text-emerald-200 hover:bg-emerald-400/10"
                                        }`}
                                      >
                                        {permission.granted
                                          ? "Отозвать"
                                          : "Выдать"}
                                      </button>
                                    </div>
                                  ))}
                                </div>

                                {permissions.length === 0 && (
                                  <p className="mt-4 text-sm text-white/45">
                                    Нет доступных для назначения разрешений.
                                  </p>
                                )}
                              </>
                            )}
                          </div>
                        )}

                      {selectedEmployee.status === "active" &&
                        employeePanel === "notifications" && (
                          <div className="mt-5">
                            <h3 className="font-semibold">
                              Настройки уведомлений
                            </h3>

                            <p className="mt-2 text-xs leading-5 text-white/45">
                              Обязательные уведомления нельзя отключить.
                              Настройки относятся только к выбранному клубу.
                            </p>

                            {loadingDetails ? (
                              <p className="mt-4 text-sm text-white/50">
                                Загружаем настройки…
                              </p>
                            ) : (
                              <div className="mt-4 space-y-4">
                                {NOTIFICATION_EVENTS.map((event) => (
                                  <div
                                    key={event.key}
                                    className="rounded-xl border border-white/10 bg-black/10 p-3"
                                  >
                                    <h4 className="text-sm font-medium">
                                      {event.title}
                                    </h4>

                                    <div className="mt-3 grid gap-2 sm:grid-cols-3">
                                      {CHANNELS.map((channel) => {
                                        const grant = notifications.find(
                                          (item) =>
                                            item.event_type === event.key &&
                                            item.channel === channel.key,
                                        );

                                        const enabled =
                                          grant?.enabled ?? false;

                                        const mandatory =
                                          grant?.is_mandatory ?? false;

                                        return (
                                          <label
                                            key={channel.key}
                                            className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                                              mandatory
                                                ? "border-amber-400/20 bg-amber-400/[0.05]"
                                                : "border-white/10"
                                            }`}
                                          >
                                            <input
                                              type="checkbox"
                                              checked={enabled}
                                              disabled={
                                                saving ||
                                                (mandatory && enabled)
                                              }
                                              onChange={(eventInput) =>
                                                void changeNotification(
                                                  event.key,
                                                  channel.key,
                                                  eventInput.target.checked,
                                                  mandatory,
                                                )
                                              }
                                              className="accent-violet-500"
                                            />

                                            <span>{channel.title}</span>

                                            {mandatory && (
                                              <span className="ml-auto text-[9px] text-amber-200">
                                                Обязательное
                                              </span>
                                            )}
                                          </label>
                                        );
                                      })}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                      {selectedEmployee.status !== "active" && (
                        <div className="mt-5 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] p-4">
                          <p className="text-sm text-amber-100">
                            Для просмотра и изменения разрешений необходимо
                            активное членство сотрудника.
                          </p>
                        </div>
                      )}

                      <div className="mt-6 border-t border-white/10 pt-5">
                        <h3 className="font-semibold">
                          Изменение доступа
                        </h3>

                        <label
                          htmlFor="membership-reason"
                          className="mt-3 block text-xs text-white/50"
                        >
                          Причина приостановки или отзыва
                        </label>

                        <textarea
                          id="membership-reason"
                          value={membershipReason}
                          onChange={(event) =>
                            setMembershipReason(event.target.value)
                          }
                          maxLength={1000}
                          rows={2}
                          placeholder="Укажите причину"
                          className="mt-2 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-white outline-none focus:border-violet-400"
                        />

                        <div className="mt-3 flex flex-wrap gap-2">
                          {selectedEmployee.status !== "active" && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void changeMembership("grant")}
                              className="rounded-lg border border-emerald-400/20 px-3 py-2 text-xs text-emerald-200 hover:bg-emerald-400/10 disabled:opacity-50"
                            >
                              Активировать
                            </button>
                          )}

                          {selectedEmployee.status === "active" && (
                            <>
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() =>
                                  void changeMembership("suspend")
                                }
                                className="rounded-lg border border-amber-400/20 px-3 py-2 text-xs text-amber-200 hover:bg-amber-400/10 disabled:opacity-50"
                              >
                                Приостановить
                              </button>

                              <button
                                type="button"
                                disabled={saving}
                                onClick={() =>
                                  void changeMembership("revoke")
                                }
                                className="rounded-lg border border-red-400/20 px-3 py-2 text-xs text-red-200 hover:bg-red-400/10 disabled:opacity-50"
                              >
                                Отозвать доступ
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {selectedEmployee.status === "active" && (
                        <div className="mt-6 border-t border-white/10 pt-5">
                          <h3 className="font-semibold">
                            Применение должностного шаблона
                          </h3>

                          <p className="mt-2 text-xs leading-5 text-white/45">
                            Применение добавляет права шаблона и сохраняет
                            индивидуальные права. Синхронизация оставляет
                            ровно права шаблона и отзывает остальные.
                          </p>

                          <select
                            value={selectedTemplateId}
                            onChange={(event) =>
                              setSelectedTemplateId(event.target.value)
                            }
                            className="mt-3 w-full rounded-xl border border-white/10 bg-[#0d0a18] px-3 py-2.5 text-sm text-white"
                          >
                            <option value="">Выберите шаблон</option>
                            {templates
                              .filter((item) => item.is_active)
                              .map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.title}
                                </option>
                              ))}
                          </select>

                          <label
                            htmlFor="permission-reason"
                            className="mt-3 block text-xs text-white/50"
                          >
                            Причина применения (необязательно)
                          </label>

                          <input
                            id="permission-reason"
                            value={reason}
                            onChange={(event) =>
                              setReason(event.target.value)
                            }
                            maxLength={1000}
                            className="mt-2 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-white outline-none focus:border-violet-400"
                            placeholder="Например: назначение на должность"
                          />

                          <div className="mt-3 flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={!selectedTemplateId || saving}
                              onClick={() => void applyTemplate("apply")}
                              className="rounded-lg bg-violet-500 px-4 py-2.5 text-xs font-medium text-white hover:bg-violet-400 disabled:opacity-40"
                            >
                              Применить шаблон
                            </button>

                            <button
                              type="button"
                              disabled={!selectedTemplateId || saving}
                              onClick={() => void applyTemplate("sync")}
                              className="rounded-lg border border-amber-400/25 px-4 py-2.5 text-xs text-amber-200 hover:bg-amber-400/10 disabled:opacity-40"
                            >
                              Синхронизировать
                            </button>
                          </div>

                          {confirmSync && (
                            <div className="mt-4 rounded-xl border border-amber-400/30 bg-amber-400/[0.07] p-4">
                              <p className="text-sm font-medium text-amber-100">
                                Подтвердите полную синхронизацию
                              </p>

                              <p className="mt-2 text-xs leading-5 text-amber-100/70">
                                Все активные индивидуальные разрешения,
                                отсутствующие в выбранном шаблоне, будут
                                отозваны. Операция сохранит историю изменений.
                              </p>

                              <div className="mt-3 flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() =>
                                    void applyTemplate("sync")
                                  }
                                  className="rounded-lg bg-amber-500 px-3 py-2 text-xs font-medium text-black disabled:opacity-50"
                                >
                                  Подтвердить синхронизацию
                                </button>

                                <button
                                  type="button"
                                  onClick={() => setConfirmSync(false)}
                                  className="rounded-lg border border-white/15 px-3 py-2 text-xs text-white/70"
                                >
                                  Отмена
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </section>
            )}

            {tab === "templates" && (
              <section className="mt-6 space-y-5">
                {canManageTemplates && (
                  <form
                    onSubmit={createTemplate}
                    className="rounded-2xl border border-white/10 bg-[#151121] p-5"
                  >
                    <h2 className="font-semibold">
                      Создать глобальный шаблон
                    </h2>

                    <p className="mt-2 text-xs leading-5 text-white/45">
                      Шаблон будет доступен владельцам всех клубов PongLab.
                      Он задаёт начальный набор разрешений, который можно
                      индивидуально изменить после применения.
                    </p>

                    <div className="mt-4 grid gap-3 sm:grid-cols-2">
                      <label className="text-xs text-white/55">
                        Системный ключ
                        <input
                          value={templateKey}
                          onChange={(event) =>
                            setTemplateKey(event.target.value)
                          }
                          required
                          maxLength={80}
                          pattern="[a-z0-9][a-z0-9_-]{0,79}"
                          placeholder="cleaner"
                          className="mt-2 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-white outline-none focus:border-violet-400"
                        />
                      </label>

                      <label className="text-xs text-white/55">
                        Название
                        <input
                          value={templateTitle}
                          onChange={(event) =>
                            setTemplateTitle(event.target.value)
                          }
                          required
                          maxLength={120}
                          placeholder="Уборщик"
                          className="mt-2 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-white outline-none focus:border-violet-400"
                        />
                      </label>
                    </div>

                    <label className="mt-3 block text-xs text-white/55">
                      Описание
                      <textarea
                        value={templateDescription}
                        onChange={(event) =>
                          setTemplateDescription(event.target.value)
                        }
                        maxLength={2000}
                        rows={2}
                        placeholder="Описание должности и её задач"
                        className="mt-2 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-white outline-none focus:border-violet-400"
                      />
                    </label>

                    <button
                      type="submit"
                      disabled={saving}
                      className="mt-4 rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-medium text-white hover:bg-violet-400 disabled:opacity-50"
                    >
                      Создать шаблон
                    </button>
                  </form>
                )}

                <div className="grid gap-5 lg:grid-cols-[minmax(260px,0.8fr)_minmax(0,1.5fr)]">
                  <div className="rounded-2xl border border-white/10 bg-[#151121] p-4">
                    <div className="flex items-center justify-between gap-3">
                      <h2 className="font-semibold">Глобальные шаблоны</h2>

                      <span className="text-xs text-white/40">
                        {templates.length}
                      </span>
                    </div>

                    {loadingTemplates ? (
                      <p className="mt-4 text-sm text-white/50">
                        Загружаем шаблоны…
                      </p>
                    ) : templates.length === 0 ? (
                      <p className="mt-4 text-sm text-white/50">
                        Шаблонов пока нет.
                      </p>
                    ) : (
                      <div className="mt-4 space-y-2">
                        {templates.map((template) => (
                          <button
                            key={template.id}
                            type="button"
                            onClick={() => {
                              setSelectedTemplateId(template.id);
                              setEditingTemplateId("");
                            }}
                            className={`w-full rounded-xl border p-3 text-left ${
                              selectedTemplateId === template.id
                                ? "border-violet-400/40 bg-violet-400/10"
                                : "border-white/10 hover:bg-white/[0.04]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-medium">
                                {template.title}
                              </span>

                              <span
                                className={`text-[10px] ${
                                  template.is_active
                                    ? "text-emerald-200"
                                    : "text-white/35"
                                }`}
                              >
                                {template.is_active
                                  ? "Активен"
                                  : "Неактивен"}
                              </span>
                            </div>

                            <p className="mt-1 text-xs text-white/40">
                              {template.template_key}
                            </p>

                            <p className="mt-2 text-[11px] text-white/35">
                              Разрешений:{" "}
                              {template.staff_permission_template_items?.length ?? 0}
                            </p>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 rounded-2xl border border-white/10 bg-[#151121] p-4 sm:p-5">
                    {!selectedTemplate ? (
                      <div className="py-8 text-center">
                        <h3 className="font-semibold">
                          Выберите шаблон
                        </h3>
                        <p className="mt-2 text-sm text-white/45">
                          Здесь можно просмотреть состав шаблона и изменить
                          его, если у вас есть права Super Owner.
                        </p>
                      </div>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <h3 className="text-lg font-semibold">
                              {selectedTemplate.title}
                            </h3>

                            <p className="mt-1 text-xs text-white/40">
                              {selectedTemplate.template_key}
                            </p>

                            {selectedTemplate.description && (
                              <p className="mt-3 text-sm leading-5 text-white/55">
                                {selectedTemplate.description}
                              </p>
                            )}
                          </div>

                          <span
                            className={`rounded-full border px-3 py-1.5 text-xs ${
                              selectedTemplate.is_active
                                ? "border-emerald-400/20 text-emerald-200"
                                : "border-white/10 text-white/45"
                            }`}
                          >
                            {selectedTemplate.is_active
                              ? "Активен"
                              : "Неактивен"}
                          </span>
                        </div>

                        {canManageTemplates && (
                          <div className="mt-5 border-t border-white/10 pt-4">
                            {editingTemplateId === selectedTemplate.id ? (
                              <div className="space-y-3">
                                <label className="block text-xs text-white/50">
                                  Название
                                  <input
                                    value={editingTemplateTitle}
                                    onChange={(event) =>
                                      setEditingTemplateTitle(event.target.value)
                                    }
                                    maxLength={120}
                                    className="mt-2 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-white"
                                  />
                                </label>

                                <label className="block text-xs text-white/50">
                                  Описание
                                  <textarea
                                    value={editingTemplateDescription}
                                    onChange={(event) =>
                                      setEditingTemplateDescription(
                                        event.target.value,
                                      )
                                    }
                                    maxLength={2000}
                                    rows={2}
                                    className="mt-2 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-white"
                                  />
                                </label>

                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() =>
                                      void updateTemplate(
                                        selectedTemplate.id,
                                        {
                                          title: editingTemplateTitle.trim(),
                                          description:
                                            editingTemplateDescription.trim() ||
                                            null,
                                        },
                                      )
                                    }
                                    className="rounded-lg bg-violet-500 px-3 py-2 text-xs text-white disabled:opacity-50"
                                  >
                                    Сохранить
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => setEditingTemplateId("")}
                                    className="rounded-lg border border-white/10 px-3 py-2 text-xs text-white/60"
                                  >
                                    Отмена
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingTemplateId(selectedTemplate.id);
                                    setEditingTemplateTitle(
                                      selectedTemplate.title,
                                    );
                                    setEditingTemplateDescription(
                                      selectedTemplate.description ?? "",
                                    );
                                  }}
                                  className="rounded-lg border border-white/10 px-3 py-2 text-xs text-white/70 hover:bg-white/5"
                                >
                                  Редактировать
                                </button>

                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() =>
                                    void updateTemplate(
                                      selectedTemplate.id,
                                      {
                                        is_active: !selectedTemplate.is_active,
                                      },
                                    )
                                  }
                                  className="rounded-lg border border-amber-400/20 px-3 py-2 text-xs text-amber-200 hover:bg-amber-400/10 disabled:opacity-50"
                                >
                                  {selectedTemplate.is_active
                                    ? "Деактивировать"
                                    : "Активировать"}
                                </button>
                              </div>
                            )}
                          </div>
                        )}

                        <div className="mt-5 border-t border-white/10 pt-5">
                          <div className="flex items-center justify-between gap-3">
                            <h4 className="font-semibold">
                              Состав шаблона
                            </h4>

                            <span className="text-xs text-white/40">
                              {selectedTemplate.staff_permission_template_items?.length ?? 0}
                            </span>
                          </div>

                          <div className="mt-3 space-y-2">
                            {selectedTemplate.staff_permission_template_items?.map(
                              (item) => {
                                const description =
                                  availableTemplatePermissions.find(
                                    (permission) =>
                                      permission.permission_key ===
                                      item.permission_key,
                                  );

                                return (
                                  <div
                                    key={item.permission_key}
                                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/10 p-3"
                                  >
                                    <div>
                                      <p className="text-sm font-medium">
                                        {description?.display_name ??
                                          item.permission_key}
                                      </p>

                                      <p className="mt-1 text-xs text-white/40">
                                        {item.permission_key}
                                      </p>
                                    </div>

                                    {canManageTemplates && (
                                      <button
                                        type="button"
                                        disabled={
                                          saving || !selectedTemplate.is_active
                                        }
                                        onClick={() =>
                                          void removeTemplatePermission(
                                            item.permission_key,
                                          )
                                        }
                                        className="rounded-lg border border-red-400/20 px-3 py-2 text-xs text-red-200 hover:bg-red-400/10 disabled:opacity-40"
                                      >
                                        Удалить
                                      </button>
                                    )}
                                  </div>
                                );
                              },
                            )}

                            {(
                              selectedTemplate.staff_permission_template_items ??
                              []
                            ).length === 0 && (
                              <p className="rounded-xl border border-dashed border-white/10 p-4 text-sm text-white/45">
                                Шаблон пуст. При применении он не добавит
                                разрешений. При синхронизации отзовёт все
                                активные разрешения сотрудника.
                              </p>
                            )}
                          </div>
                        </div>

                        {canManageTemplates &&
                          selectedTemplate.is_active && (
                            <div className="mt-5 border-t border-white/10 pt-5">
                              <h4 className="font-semibold">
                                Добавить разрешение
                              </h4>

                              <select
                                value={templatePermissionKey}
                                onChange={(event) =>
                                  setTemplatePermissionKey(event.target.value)
                                }
                                className="mt-3 w-full rounded-xl border border-white/10 bg-[#0d0a18] px-3 py-2.5 text-sm text-white"
                              >
                                <option value="">
                                  Выберите разрешение
                                </option>

                                {availableTemplatePermissions
                                  .filter(
                                    (permission) =>
                                      !selectedTemplate.staff_permission_template_items.some(
                                        (item) =>
                                          item.permission_key ===
                                          permission.permission_key,
                                      ),
                                  )
                                  .map((permission) => (
                                    <option
                                      key={permission.permission_key}
                                      value={permission.permission_key}
                                    >
                                      {permission.display_name}
                                      {permission.is_sensitive
                                        ? " — чувствительное"
                                        : ""}
                                    </option>
                                  ))}
                              </select>

                              <input
                                value={templateReason}
                                onChange={(event) =>
                                  setTemplateReason(event.target.value)
                                }
                                maxLength={1000}
                                placeholder="Причина изменения (необязательно)"
                                className="mt-3 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-white"
                              />

                              <button
                                type="button"
                                disabled={!templatePermissionKey || saving}
                                onClick={() =>
                                  void addTemplatePermission()
                                }
                                className="mt-3 rounded-lg bg-violet-500 px-4 py-2.5 text-xs font-medium text-white hover:bg-violet-400 disabled:opacity-40"
                              >
                                Добавить в шаблон
                              </button>
                            </div>
                          )}
                      </>
                    )}
                  </div>
                </div>
              </section>
            )}
          </>
        )}

        <footer className="mt-8 border-t border-white/10 pt-5 text-xs leading-5 text-white/35">
          Изменения разрешений и членства выполняются серверными API.
          История изменений сохраняется механизмами аудита базы данных.
        </footer>
      </div>
    </main>
  );
}
