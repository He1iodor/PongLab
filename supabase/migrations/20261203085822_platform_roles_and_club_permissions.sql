
-- ============================================================
-- PongLab
-- Migration: platform roles and club permissions
-- File: 20261203085822_platform_roles_and_club_permissions.sql
--
-- PART 1 OF 3
-- Audit log and permission catalog
--
-- IMPORTANT:
-- 1. This migration must be assembled with parts 2 and 3.
-- 2. Do not execute this part separately.
-- 3. Do not apply before separate approval.
-- 4. Existing booking/payment/refund workflows are not modified here.
-- 5. Actor identity must come from a verified server-side session.
-- ============================================================


-- ============================================================
-- 0. PREFLIGHT
-- ============================================================

DO $$
DECLARE
    v_owner_count integer;
    v_studio_count integer;
BEGIN
    SELECT count(*)
      INTO v_owner_count
      FROM public.users
     WHERE role = 'owner';

    SELECT count(*)
      INTO v_studio_count
      FROM public.studios;

    IF v_owner_count <> 1 THEN
        RAISE EXCEPTION
            'Migration stopped: expected exactly one legacy owner, found %',
            v_owner_count;
    END IF;

    IF v_studio_count <> 1 THEN
        RAISE EXCEPTION
            'Migration stopped: expected exactly one studio, found %',
            v_studio_count;
    END IF;

    IF EXISTS (
        SELECT 1
          FROM public.staff_studio_access
    ) THEN
        RAISE EXCEPTION
            'Migration stopped: staff_studio_access is not empty. Manual membership mapping is required.';
    END IF;

    IF EXISTS (
        SELECT 1
          FROM public.staff_permissions
    ) THEN
        RAISE EXCEPTION
            'Migration stopped: staff_permissions is not empty. Manual scope mapping is required.';
    END IF;

    IF EXISTS (
        SELECT 1
          FROM public.staff_notification_grants
    ) THEN
        RAISE EXCEPTION
            'Migration stopped: staff_notification_grants is not empty. Manual scope mapping is required.';
    END IF;

    IF to_regclass('public.audit_events') IS NOT NULL THEN
        RAISE EXCEPTION
            'Migration stopped: public.audit_events already exists. Review existing audit implementation first.';
    END IF;

    IF to_regclass('public.platform_roles') IS NOT NULL THEN
        RAISE EXCEPTION
            'Migration stopped: public.platform_roles already exists.';
    END IF;

    IF to_regclass('public.permission_catalog') IS NOT NULL THEN
        RAISE EXCEPTION
            'Migration stopped: public.permission_catalog already exists.';
    END IF;
END;
$$;


-- ============================================================
-- 1. IMMUTABLE AUDIT LOG
-- ============================================================

CREATE TABLE public.audit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    occurred_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),

    recorded_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),

    actor_type text NOT NULL,

    actor_user_id uuid NULL,

    actor_role text NULL,

    studio_id uuid NULL,

    action_category text NOT NULL,

    action text NOT NULL,

    object_type text NOT NULL,

    object_id text NULL,

    request_id uuid NULL,

    operation_id uuid NULL,

    before_state jsonb NULL,

    after_state jsonb NULL,

    reason text NULL,

    result text NOT NULL DEFAULT 'success',

    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,

    idempotency_key text NULL,

    CONSTRAINT audit_events_actor_type_check
        CHECK (
            actor_type IN (
                'user',
                'system',
                'device',
                'external_provider'
            )
        ),

    CONSTRAINT audit_events_actor_role_check
        CHECK (
            actor_role IS NULL
            OR actor_role IN (
                'super_owner',
                'club_owner',
                'staff',
                'customer',
                'system'
            )
        ),

    CONSTRAINT audit_events_result_check
        CHECK (
            result IN (
                'success',
                'failure',
                'rejected',
                'pending'
            )
        ),

    CONSTRAINT audit_events_category_length_check
        CHECK (
            char_length(action_category) BETWEEN 1 AND 100
        ),

    CONSTRAINT audit_events_action_length_check
        CHECK (
            char_length(action) BETWEEN 1 AND 160
        ),

    CONSTRAINT audit_events_object_type_length_check
        CHECK (
            char_length(object_type) BETWEEN 1 AND 120
        ),

    CONSTRAINT audit_events_reason_length_check
        CHECK (
            reason IS NULL
            OR char_length(reason) <= 2000
        ),

    CONSTRAINT audit_events_metadata_object_check
        CHECK (
            jsonb_typeof(metadata) = 'object'
        ),

    CONSTRAINT audit_events_idempotency_length_check
        CHECK (
            idempotency_key IS NULL
            OR char_length(idempotency_key) BETWEEN 1 AND 200
        )
);


CREATE UNIQUE INDEX audit_events_idempotency_key_idx
    ON public.audit_events(idempotency_key)
    WHERE idempotency_key IS NOT NULL;


CREATE INDEX audit_events_occurred_at_idx
    ON public.audit_events(occurred_at DESC);


CREATE INDEX audit_events_studio_occurred_at_idx
    ON public.audit_events(studio_id, occurred_at DESC);


CREATE INDEX audit_events_actor_occurred_at_idx
    ON public.audit_events(actor_user_id, occurred_at DESC);


CREATE INDEX audit_events_category_occurred_at_idx
    ON public.audit_events(action_category, occurred_at DESC);


CREATE INDEX audit_events_object_idx
    ON public.audit_events(object_type, object_id);


CREATE INDEX audit_events_request_id_idx
    ON public.audit_events(request_id)
    WHERE request_id IS NOT NULL;


CREATE INDEX audit_events_operation_id_idx
    ON public.audit_events(operation_id)
    WHERE operation_id IS NOT NULL;


-- Ordinary application operations cannot modify or delete
-- previously recorded audit events.
--
-- Corrections must be represented by new compensating events.
-- A database administrator with sufficient privileges can still
-- disable triggers; that is an infrastructure-level action.

CREATE OR REPLACE FUNCTION public.prevent_audit_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION
        'Audit events are immutable. Record a compensating event instead.';
END;
$function$;


CREATE TRIGGER audit_events_immutable_trigger
BEFORE UPDATE OR DELETE
ON public.audit_events
FOR EACH ROW
EXECUTE FUNCTION public.prevent_audit_event_mutation();


COMMENT ON TABLE public.audit_events IS
    'Append-only administrative and operational audit log. Actor identity must be supplied by a trusted server-side operation, never inferred from service_role.';


COMMENT ON COLUMN public.audit_events.actor_user_id IS
    'Verified initiating user ID. Intentionally has no foreign key so historical attribution survives user deletion.';


COMMENT ON COLUMN public.audit_events.studio_id IS
    'Club scope of the event. NULL is allowed for platform-wide events.';


COMMENT ON COLUMN public.audit_events.before_state IS
    'Relevant state before the operation. Must not contain passwords, tokens, OTP codes or other secrets.';


COMMENT ON COLUMN public.audit_events.after_state IS
    'Relevant state after the operation. Must not contain passwords, tokens, OTP codes or other secrets.';


COMMENT ON COLUMN public.audit_events.metadata IS
    'Additional non-secret audit metadata. Never store credentials, access tokens, payment secrets or authentication codes here.';


-- ============================================================
-- 2. PLATFORM ROLES
-- ============================================================

CREATE TABLE public.platform_roles (
    user_id uuid NOT NULL
        REFERENCES public.users(id)
        ON DELETE RESTRICT,

    role_key text NOT NULL
        CHECK (role_key = 'super_owner'),

    granted_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,

    created_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),

    revoked_at timestamptz NULL,

    revoked_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,

    reason text NULL,

    PRIMARY KEY (user_id, role_key),

    CONSTRAINT platform_roles_revocation_check
        CHECK (
            (revoked_at IS NULL AND revoked_by IS NULL)
            OR revoked_at IS NOT NULL
        ),

    CONSTRAINT platform_roles_reason_length_check
        CHECK (
            reason IS NULL
            OR char_length(reason) <= 1000
        )
);


CREATE UNIQUE INDEX platform_roles_single_active_super_owner_idx
    ON public.platform_roles(role_key)
    WHERE role_key = 'super_owner'
      AND revoked_at IS NULL;


CREATE INDEX platform_roles_user_active_idx
    ON public.platform_roles(user_id, revoked_at);


CREATE OR REPLACE FUNCTION public.protect_platform_super_owner_role()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION
        'The super_owner role is immutable through ordinary database operations';
END;
$function$;


CREATE TRIGGER platform_roles_immutable_trigger
BEFORE UPDATE OR DELETE
ON public.platform_roles
FOR EACH ROW
EXECUTE FUNCTION public.protect_platform_super_owner_role();


COMMENT ON TABLE public.platform_roles IS
    'Global platform roles. The active super_owner role is protected from ordinary UPDATE and DELETE operations.';


-- ============================================================
-- 3. PERMISSION CATALOG
-- ============================================================

CREATE TABLE public.permission_catalog (
    permission_key text NOT NULL,

    scope_type text NOT NULL,

    category text NOT NULL,

    display_name text NOT NULL,

    description text NULL,

    is_assignable boolean NOT NULL DEFAULT true,

    is_deprecated boolean NOT NULL DEFAULT false,

    is_sensitive boolean NOT NULL DEFAULT false,

    created_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),

    PRIMARY KEY (permission_key),

    CONSTRAINT permission_catalog_scope_check
        CHECK (scope_type IN ('platform', 'club')),

    CONSTRAINT permission_catalog_key_length_check
        CHECK (
            char_length(permission_key) BETWEEN 3 AND 120
        ),

    CONSTRAINT permission_catalog_name_length_check
        CHECK (
            char_length(display_name) BETWEEN 1 AND 160
        ),

    CONSTRAINT permission_catalog_category_length_check
        CHECK (
            char_length(category) BETWEEN 1 AND 80
        ),

    CONSTRAINT permission_catalog_description_length_check
        CHECK (
            description IS NULL
            OR char_length(description) <= 1000
        ),

    CONSTRAINT permission_catalog_scope_key_unique
        UNIQUE (permission_key, scope_type)
);


CREATE INDEX permission_catalog_scope_category_idx
    ON public.permission_catalog(scope_type, category);


CREATE INDEX permission_catalog_assignable_idx
    ON public.permission_catalog(is_assignable, is_deprecated);


-- ------------------------------------------------------------
-- 3.1 CLUB PERMISSIONS
-- These permissions can be assigned to staff within a club.
-- Club owners receive club permissions automatically through
-- the authorization helper functions in part 2.
-- ------------------------------------------------------------

INSERT INTO public.permission_catalog (
    permission_key,
    scope_type,
    category,
    display_name,
    description,
    is_assignable,
    is_deprecated,
    is_sensitive
)
VALUES

-- Bookings
(
    'bookings.view',
    'club',
    'bookings',
    'Просмотр бронирований',
    'Просмотр бронирований назначенного клуба',
    true, false, false
),
(
    'bookings.create',
    'club',
    'bookings',
    'Создание бронирований',
    'Создание бронирований с серверной проверкой ограничений',
    true, false, false
),
(
    'bookings.create_for_self',
    'club',
    'bookings',
    'Создание бронирования для себя',
    'Создание собственного бронирования сотрудником',
    true, false, false
),
(
    'bookings.update',
    'club',
    'bookings',
    'Изменение бронирований',
    'Изменение разрешённых параметров существующего бронирования',
    true, false, false
),
(
    'bookings.transfer',
    'club',
    'bookings',
    'Перенос бронирований',
    'Перенос бронирований в рамках общих правил сети',
    true, false, false
),
(
    'bookings.change_table',
    'club',
    'bookings',
    'Изменение стола',
    'Изменение назначенного стола',
    true, false, false
),
(
    'bookings.cancel',
    'club',
    'bookings',
    'Отмена бронирований',
    'Отмена с обязательным соблюдением общих правил',
    true, false, false
),
(
    'bookings.history.view',
    'club',
    'bookings',
    'История бронирований',
    'Просмотр истории изменений бронирований',
    true, false, false
),
(
    'bookings.internal_comments.view',
    'club',
    'bookings',
    'Просмотр внутренних комментариев',
    'Просмотр комментариев, недоступных клиенту',
    true, false, true
),
(
    'bookings.internal_comments.manage',
    'club',
    'bookings',
    'Управление внутренними комментариями',
    'Добавление и изменение внутренних комментариев',
    true, false, true
),

-- Booking settings
(
    'booking_settings.view',
    'club',
    'booking_settings',
    'Просмотр настроек бронирования',
    'Просмотр настроек бронирования клуба',
    true, false, false
),
(
    'booking_settings.manage',
    'club',
    'booking_settings',
    'Управление настройками бронирования',
    'Управление разрешёнными клубными настройками. Глобальные ограничения сети не изменяются.',
    true, false, true
),

-- Tables
(
    'tables.view',
    'club',
    'tables',
    'Просмотр столов',
    'Просмотр столов и их доступности',
    true, false, false
),
(
    'tables.manage',
    'club',
    'tables',
    'Управление столами',
    'Создание и изменение столов в своём клубе',
    true, false, true
),

-- Prices
(
    'prices.view',
    'club',
    'prices',
    'Просмотр цен',
    'Просмотр цен клуба',
    true, false, false
),
(
    'prices.manage',
    'club',
    'prices',
    'Управление ценами',
    'Изменение цен клуба без изменения цены уже созданных бронирований',
    true, false, true
),

-- Clients
(
    'clients.list.view',
    'club',
    'clients',
    'Список клиентов',
    'Просмотр списка клиентов назначенного клуба',
    true, false, true
),
(
    'clients.profile.view',
    'club',
    'clients',
    'Карточки клиентов',
    'Просмотр разрешённых полей карточки клиента',
    true, false, true
),
(
    'clients.profile.edit',
    'club',
    'clients',
    'Изменение данных клиента',
    'Изменение разрешённых полей профиля, кроме телефона',
    true, false, true
),
(
    'clients.bookings.view',
    'club',
    'clients',
    'Бронирования клиента',
    'Просмотр истории бронирований клиента',
    true, false, true
),
(
    'clients.purchases.view',
    'club',
    'clients',
    'Покупки клиента',
    'Просмотр разрешённых сведений о покупках без финансовых сумм',
    true, false, true
),
(
    'clients.passes.view',
    'club',
    'clients',
    'Абонементы клиента',
    'Просмотр остатка и истории занятий',
    true, false, true
),
(
    'clients.support.view',
    'club',
    'clients',
    'Обращения клиента',
    'Просмотр обращений клиента',
    true, false, true
),
(
    'clients.local_block',
    'club',
    'clients',
    'Локальная блокировка клиента',
    'Блокировка клиента в пределах назначенного клуба с обязательной причиной',
    true, false, true
),
(
    'clients.local_unblock',
    'club',
    'clients',
    'Снятие локальной блокировки',
    'Снятие блокировки клиента в пределах назначенного клуба',
    true, false, true
),

-- Support
(
    'support.view',
    'club',
    'support',
    'Просмотр обращений',
    'Просмотр обращений назначенных клубов',
    true, false, false
),
(
    'support.reply',
    'club',
    'support',
    'Ответы на обращения',
    'Ответы клиентам',
    true, false, false
),
(
    'support.manage',
    'club',
    'support',
    'Управление обращениями',
    'Изменение статуса, закрытие и передача обращений',
    true, false, false
),
(
    'support.create',
    'club',
    'support',
    'Создание обращений',
    'Создание внутренних обращений',
    true, false, false
),
(
    'support.service_messages.send',
    'club',
    'support',
    'Сервисные сообщения',
    'Отправка разрешённых сервисных сообщений клиентам',
    true, false, false
),

-- Schedule
(
    'schedule.view',
    'club',
    'schedule',
    'Просмотр расписания',
    'Просмотр расписания клуба',
    true, false, false
),
(
    'schedule.manage',
    'club',
    'schedule',
    'Управление расписанием',
    'Изменение расписания и технических перерывов в рамках правил сети',
    true, false, false
),

-- Equipment
(
    'equipment.view',
    'club',
    'equipment',
    'Просмотр оборудования',
    'Просмотр состояния столов, контроллеров и дверей',
    true, false, false
),
(
    'equipment.register',
    'club',
    'equipment',
    'Регистрация оборудования',
    'Регистрация оборудования в своём клубе',
    true, false, true
),
(
    'equipment.unlock',
    'club',
    'equipment',
    'Ручное открытие двери',
    'Ручная команда открытия двери с обязательным журналированием',
    true, false, true
),
(
    'equipment.requests.manage',
    'club',
    'equipment',
    'Управление заявками оборудования',
    'Просмотр и закрытие технических заявок',
    true, false, false
),

-- Passes
(
    'passes.view',
    'club',
    'passes',
    'Просмотр абонементов',
    'Просмотр абонементов и остатков',
    true, false, false
),
(
    'passes.sell',
    'club',
    'passes',
    'Продажа абонементов',
    'Оформление продажи доступных абонементов',
    true, false, false
),
(
    'passes.transfer',
    'club',
    'passes',
    'Перенос занятий',
    'Перенос занятий в рамках общих правил сети',
    true, false, false
),
(
    'passes.adjustment.request',
    'club',
    'passes',
    'Запрос корректировки абонемента',
    'Запрос владельцу на начисление или восстановление занятия',
    true, false, false
),

-- Services
(
    'services.view',
    'club',
    'services',
    'Просмотр услуг',
    'Просмотр дополнительных услуг клуба',
    true, false, false
),
(
    'services.sell',
    'club',
    'services',
    'Продажа услуг',
    'Продажа и назначение доступных услуг',
    true, false, false
),
(
    'services.availability.manage',
    'club',
    'services',
    'Управление доступностью услуг',
    'Включение и отключение уже существующих услуг в своём клубе',
    true, false, true
),

-- Discounts
(
    'discounts.view',
    'club',
    'discounts',
    'Просмотр локальных акций',
    'Просмотр кампаний и промокодов своего клуба',
    true, false, false
),
(
    'discounts.apply',
    'club',
    'discounts',
    'Применение промокодов',
    'Применение действующих промокодов в рамках правил сети',
    true, false, false
),
(
    'discounts.manage',
    'club',
    'discounts',
    'Управление локальными акциями',
    'Создание и изменение локальных акций и промокодов своего клуба',
    true, false, true
),

-- Notifications
(
    'notifications.view',
    'club',
    'notifications',
    'Просмотр уведомлений',
    'Просмотр административных уведомлений',
    true, false, false
),
(
    'notifications.preferences.manage',
    'club',
    'notifications',
    'Настройка уведомлений',
    'Настройка доступных каналов и предпочтений',
    true, false, false
),

-- Extensions
(
    'extensions.view',
    'club',
    'extensions',
    'Просмотр продлений',
    'Просмотр предложений продления тренировок',
    true, false, false
),

-- Operational statistics
(
    'stats.operations.view',
    'club',
    'statistics',
    'Операционная статистика',
    'Просмотр загрузки, бронирований и операционных показателей без финансовых сумм',
    true, false, false
),

-- Tasks
(
    'tasks.view',
    'club',
    'tasks',
    'Просмотр задач',
    'Просмотр назначенных задач',
    true, false, false
),
(
    'tasks.update',
    'club',
    'tasks',
    'Выполнение задач',
    'Изменение статуса задачи, добавление фото и комментариев',
    true, false, false
),

-- Limited financial visibility
(
    'payments.status.view',
    'club',
    'payments',
    'Статус оплаты',
    'Просмотр только статуса: оплачено или не оплачено',
    true, false, false
),
(
    'refunds.request',
    'club',
    'refunds',
    'Запрос возврата',
    'Создание запроса владельцу без самостоятельного оформления возврата',
    true, false, false
),

-- Legacy financial permissions: never assign to staff
(
    'payments.view',
    'club',
    'legacy',
    'Старое финансовое разрешение',
    'Устаревшее разрешение. Не выдавать сотрудникам.',
    false, true, true
),
(
    'refunds.view',
    'club',
    'legacy',
    'Старое разрешение просмотра возвратов',
    'Устаревшее разрешение. Не выдавать сотрудникам.',
    false, true, true
);


-- ------------------------------------------------------------
-- 3.2 PLATFORM PERMISSIONS
-- These permissions are reserved for super_owner.
-- They must never be assigned through staff_permissions.
-- ------------------------------------------------------------

INSERT INTO public.permission_catalog (
    permission_key,
    scope_type,
    category,
    display_name,
    description,
    is_assignable,
    is_deprecated,
    is_sensitive
)
VALUES

(
    'cities.manage',
    'platform',
    'platform',
    'Управление городами',
    'Создание и изменение городов сети',
    false, false, true
),
(
    'clubs.create',
    'platform',
    'platform',
    'Создание клубов',
    'Создание новых клубов сети',
    false, false, true
),
(
    'clubs.manage',
    'platform',
    'platform',
    'Управление клубами',
    'Глобальное управление клубами и их принадлежностью',
    false, false, true
),
(
    'platform.settings.manage',
    'platform',
    'platform',
    'Системные настройки',
    'Управление глобальными настройками платформы',
    false, false, true
),
(
    'payments.infrastructure.manage',
    'platform',
    'payments',
    'Платёжная инфраструктура',
    'Управление платёжными провайдерами и системными платёжными настройками',
    false, false, true
),
(
    'passes.plans.manage',
    'platform',
    'passes',
    'Управление тарифами абонементов',
    'Создание и изменение глобальных тарифов абонементов',
    false, false, true
),
(
    'discounts.network.manage',
    'platform',
    'discounts',
    'Управление сетевыми акциями',
    'Создание и изменение сетевых акций и промокодов',
    false, false, true
),
(
    'discounts.review',
    'platform',
    'discounts',
    'Разбор спорных скидок',
    'Рассмотрение поздних и спорных операций со скидками и покупками',
    false, false, true
),
(
    'equipment.disable',
    'platform',
    'equipment',
    'Критическое отключение оборудования',
    'Отключение контроллеров и изменение критических настроек оборудования',
    false, false, true
),
(
    'audit.network.view',
    'platform',
    'audit',
    'Просмотр журнала сети',
    'Просмотр общего журнала событий всей сети',
    false, false, true
),
(
    'finance.network.view',
    'platform',
    'finance',
    'Финансовая статистика сети',
    'Просмотр общей финансовой статистики сети',
    false, false, true
),
(
    'staff.network.manage',
    'platform',
    'staff',
    'Управление сотрудниками сети',
    'Управление сотрудниками и их доступами во всех клубах',
    false, false, true
),
(
    'owners.network.manage',
    'platform',
    'owners',
    'Управление владельцами клубов',
    'Назначение и отзыв владельцев клубов',
    false, false, true
);


-- ============================================================
-- 4. PART 1 SECURITY BASELINE
-- Full grants and helper function permissions are finalized
-- in part 3 after all objects and dependencies are created.
-- ============================================================

ALTER TABLE public.audit_events
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.platform_roles
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.permission_catalog
    ENABLE ROW LEVEL SECURITY;


REVOKE ALL ON TABLE public.audit_events
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.platform_roles
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.permission_catalog
    FROM PUBLIC, anon, authenticated;


REVOKE ALL ON FUNCTION
    public.prevent_audit_event_mutation()
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.protect_platform_super_owner_role()
    FROM PUBLIC, anon, authenticated;


-- ============================================================
-- END OF PART 1
-- Continue with PART 2 in the same migration file.
-- ============================================================

-- ============================================================
-- PongLab
-- Migration: platform roles and club permissions
--
-- PART 2 OF 3
-- Club memberships, scoped permissions, notification grants,
-- permission templates, authorization helpers and audit triggers.
--
-- This part continues immediately after PART 1.
-- Do not execute separately.
-- ============================================================


-- ============================================================
-- 5. EXTEND EXISTING CLUB MEMBERSHIP TABLE
-- Physical table name is retained for compatibility.
-- Logical role: studio_memberships.
-- ============================================================

ALTER TABLE public.staff_studio_access
    ADD COLUMN membership_type text NOT NULL DEFAULT 'staff',
    ADD COLUMN status text NOT NULL DEFAULT 'active',
    ADD COLUMN updated_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),
    ADD COLUMN updated_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,
    ADD COLUMN revoked_at timestamptz NULL,
    ADD COLUMN revoked_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,
    ADD COLUMN reason text NULL;


ALTER TABLE public.staff_studio_access
    ADD CONSTRAINT staff_studio_access_membership_type_check
        CHECK (membership_type IN ('club_owner', 'staff')),

    ADD CONSTRAINT staff_studio_access_status_check
        CHECK (status IN ('active', 'suspended', 'revoked')),

    ADD CONSTRAINT staff_studio_access_revoked_check
        CHECK (
            (
                status = 'revoked'
                AND revoked_at IS NOT NULL
            )
            OR
            (
                status IN ('active', 'suspended')
                AND revoked_at IS NULL
                AND revoked_by IS NULL
            )
        ),

    ADD CONSTRAINT staff_studio_access_reason_length_check
        CHECK (
            reason IS NULL
            OR char_length(reason) <= 1000
        );


CREATE INDEX staff_studio_access_scope_status_idx
    ON public.staff_studio_access (
        studio_id,
        status,
        membership_type,
        user_id
    );


CREATE INDEX staff_studio_access_user_status_idx
    ON public.staff_studio_access (
        user_id,
        status,
        studio_id
    );


-- ------------------------------------------------------------
-- 5.1 Validate who can grant a membership.
--
-- club_owner membership:
--   only an active super_owner may grant it.
--
-- staff membership:
--   active super_owner or active club_owner of this studio.
--
-- The application must derive granted_by from the verified
-- server-side session. Never trust a client-supplied actor ID.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.validate_studio_membership_grant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_grantor_is_super_owner boolean;
    v_grantor_is_club_owner boolean;
BEGIN
    IF NEW.granted_by IS NULL THEN
        RAISE EXCEPTION
            'Membership grantor is required';
    END IF;

    SELECT EXISTS (
        SELECT 1
          FROM public.platform_roles pr
         WHERE pr.user_id = NEW.granted_by
           AND pr.role_key = 'super_owner'
           AND pr.revoked_at IS NULL
    )
    INTO v_grantor_is_super_owner;

    IF NEW.membership_type = 'club_owner' THEN
        IF NOT v_grantor_is_super_owner THEN
            RAISE EXCEPTION
                'Only an active super_owner may grant club_owner membership';
        END IF;

    ELSIF NEW.membership_type = 'staff' THEN

        SELECT EXISTS (
            SELECT 1
              FROM public.staff_studio_access msa
             WHERE msa.user_id = NEW.granted_by
               AND msa.studio_id = NEW.studio_id
               AND msa.membership_type = 'club_owner'
               AND msa.status = 'active'
        )
        INTO v_grantor_is_club_owner;

        IF NOT v_grantor_is_super_owner
           AND NOT v_grantor_is_club_owner
        THEN
            RAISE EXCEPTION
                'Only an active club_owner of this studio or super_owner may grant staff membership';
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;


CREATE TRIGGER staff_studio_access_grant_validation_trigger
BEFORE INSERT OR UPDATE OF membership_type, granted_by, studio_id
ON public.staff_studio_access
FOR EACH ROW
EXECUTE FUNCTION public.validate_studio_membership_grant();


-- ------------------------------------------------------------
-- 5.2 Memberships are revoked, not deleted.
-- This preserves the membership history and foreign-key links.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.prevent_membership_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION
        'Membership rows cannot be deleted. Revoke or suspend the membership instead.';
END;
$function$;


CREATE TRIGGER staff_studio_access_no_delete_trigger
BEFORE DELETE
ON public.staff_studio_access
FOR EACH ROW
EXECUTE FUNCTION public.prevent_membership_delete();


-- ============================================================
-- 6. ADD CLUB SCOPE AND REVOCATION HISTORY TO STAFF PERMISSIONS
-- ============================================================

ALTER TABLE public.staff_permissions
    ADD COLUMN studio_id uuid,
    ADD COLUMN scope_type text NOT NULL DEFAULT 'club',
    ADD COLUMN updated_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),
    ADD COLUMN updated_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,
    ADD COLUMN revoked_at timestamptz NULL,
    ADD COLUMN revoked_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,
    ADD COLUMN reason text NULL;


-- Preflight guarantees the table is empty, so studio_id can
-- safely become NOT NULL without inventing a club assignment.

ALTER TABLE public.staff_permissions
    ALTER COLUMN studio_id SET NOT NULL;


ALTER TABLE public.staff_permissions
    DROP CONSTRAINT staff_permissions_pkey;


ALTER TABLE public.staff_permissions
    DROP CONSTRAINT staff_permissions_key_check;


ALTER TABLE public.staff_permissions
    ADD CONSTRAINT staff_permissions_pkey
        PRIMARY KEY (user_id, studio_id, permission_key),

    ADD CONSTRAINT staff_permissions_scope_check
        CHECK (scope_type = 'club'),

    ADD CONSTRAINT staff_permissions_revocation_check
        CHECK (
            (
                revoked_at IS NULL
                AND revoked_by IS NULL
            )
            OR revoked_at IS NOT NULL
        ),

    ADD CONSTRAINT staff_permissions_reason_length_check
        CHECK (
            reason IS NULL
            OR char_length(reason) <= 1000
        ),

    ADD CONSTRAINT staff_permissions_membership_fkey
        FOREIGN KEY (user_id, studio_id)
        REFERENCES public.staff_studio_access(user_id, studio_id)
        ON DELETE RESTRICT,

    ADD CONSTRAINT staff_permissions_catalog_fkey
        FOREIGN KEY (permission_key, scope_type)
        REFERENCES public.permission_catalog(permission_key, scope_type)
        ON DELETE RESTRICT;


CREATE INDEX staff_permissions_studio_user_idx
    ON public.staff_permissions(studio_id, user_id);


CREATE INDEX staff_permissions_active_lookup_idx
    ON public.staff_permissions(
        user_id,
        studio_id,
        permission_key
    )
    WHERE revoked_at IS NULL;


-- ------------------------------------------------------------
-- 6.1 Validate every permission grant.
--
-- Only active staff memberships may receive explicit rights.
-- Club owners receive club rights automatically through the
-- authorization helper; they do not need staff_permissions.
-- Platform rights cannot be stored in this table.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.validate_staff_permission_grant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_membership_type text;
    v_membership_status text;
    v_assignable boolean;
    v_deprecated boolean;
    v_scope_type text;
    v_grantor_is_super_owner boolean;
    v_grantor_is_club_owner boolean;
BEGIN
    IF NEW.scope_type <> 'club' THEN
        RAISE EXCEPTION
            'Staff permissions must use club scope';
    END IF;

    SELECT
        msa.membership_type,
        msa.status
    INTO
        v_membership_type,
        v_membership_status
    FROM public.staff_studio_access msa
    WHERE msa.user_id = NEW.user_id
      AND msa.studio_id = NEW.studio_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Active club membership is required before granting permissions';
    END IF;

    IF v_membership_type <> 'staff'
       OR v_membership_status <> 'active'
    THEN
        RAISE EXCEPTION
            'Explicit staff permissions can only be granted to active staff memberships';
    END IF;

    SELECT
        pc.scope_type,
        pc.is_assignable,
        pc.is_deprecated
    INTO
        v_scope_type,
        v_assignable,
        v_deprecated
    FROM public.permission_catalog pc
    WHERE pc.permission_key = NEW.permission_key;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Unknown permission key: %',
            NEW.permission_key;
    END IF;

    IF v_scope_type <> 'club' THEN
        RAISE EXCEPTION
            'Platform permissions cannot be assigned to staff';
    END IF;

    IF NOT v_assignable OR v_deprecated THEN
        RAISE EXCEPTION
            'Permission % is deprecated or not assignable',
            NEW.permission_key;
    END IF;

    IF NEW.granted_by IS NULL THEN
        RAISE EXCEPTION
            'Permission grantor is required';
    END IF;

    SELECT EXISTS (
        SELECT 1
          FROM public.platform_roles pr
         WHERE pr.user_id = NEW.granted_by
           AND pr.role_key = 'super_owner'
           AND pr.revoked_at IS NULL
    )
    INTO v_grantor_is_super_owner;

    SELECT EXISTS (
        SELECT 1
          FROM public.staff_studio_access msa
         WHERE msa.user_id = NEW.granted_by
           AND msa.studio_id = NEW.studio_id
           AND msa.membership_type = 'club_owner'
           AND msa.status = 'active'
    )
    INTO v_grantor_is_club_owner;

    IF NOT v_grantor_is_super_owner
       AND NOT v_grantor_is_club_owner
    THEN
        RAISE EXCEPTION
            'Only an active club_owner of this studio or super_owner may grant staff permissions';
    END IF;

    RETURN NEW;
END;
$function$;


CREATE TRIGGER staff_permissions_validation_trigger
BEFORE INSERT OR UPDATE OF
    user_id,
    studio_id,
    permission_key,
    scope_type,
    granted_by
ON public.staff_permissions
FOR EACH ROW
EXECUTE FUNCTION public.validate_staff_permission_grant();


-- ------------------------------------------------------------
-- 6.2 Prevent physical deletion of permission history.
-- Revocation is represented by revoked_at/revoked_by.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.prevent_staff_permission_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION
        'Staff permission rows cannot be deleted. Revoke the permission instead.';
END;
$function$;


CREATE TRIGGER staff_permissions_no_delete_trigger
BEFORE DELETE
ON public.staff_permissions
FOR EACH ROW
EXECUTE FUNCTION public.prevent_staff_permission_delete();


-- ============================================================
-- 7. ADD CLUB SCOPE AND REVOCATION HISTORY TO NOTIFICATION GRANTS
-- ============================================================

ALTER TABLE public.staff_notification_grants
    ADD COLUMN studio_id uuid,
    ADD COLUMN is_mandatory boolean NOT NULL DEFAULT false,
    ADD COLUMN updated_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),
    ADD COLUMN updated_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,
    ADD COLUMN revoked_at timestamptz NULL,
    ADD COLUMN revoked_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,
    ADD COLUMN reason text NULL;


ALTER TABLE public.staff_notification_grants
    ALTER COLUMN studio_id SET NOT NULL;


ALTER TABLE public.staff_notification_grants
    DROP CONSTRAINT staff_notification_grants_pkey;


ALTER TABLE public.staff_notification_grants
    DROP CONSTRAINT staff_notification_grants_channel_check;


ALTER TABLE public.staff_notification_grants
    DROP CONSTRAINT staff_notification_grants_event_check;


ALTER TABLE public.staff_notification_grants
    ADD CONSTRAINT staff_notification_grants_pkey
        PRIMARY KEY (user_id, studio_id, event_type, channel),

    ADD CONSTRAINT staff_notification_grants_channel_check
        CHECK (channel IN ('panel', 'telegram', 'max')),

    ADD CONSTRAINT staff_notification_grants_event_check
        CHECK (
            event_type IN (
                -- Existing values retained for compatibility
                'booking',
                'payment',
                'support',
                'equipment',
                'system',
                'extension_offer',
                'training',
                'schedule',

                -- Additional event categories
                'booking_cancelled',
                'booking_transfer',
                'payment_status',
                'refund_request',
                'task'
            )
        ),

    ADD CONSTRAINT staff_notification_grants_membership_fkey
        FOREIGN KEY (user_id, studio_id)
        REFERENCES public.staff_studio_access(user_id, studio_id)
        ON DELETE RESTRICT,

    ADD CONSTRAINT staff_notification_grants_mandatory_check
        CHECK (NOT is_mandatory OR enabled),

    ADD CONSTRAINT staff_notification_grants_revocation_check
        CHECK (
            (
                revoked_at IS NULL
                AND revoked_by IS NULL
            )
            OR
            (
                revoked_at IS NOT NULL
                AND revoked_by IS NOT NULL
            )
        ),

    ADD CONSTRAINT staff_notification_grants_reason_length_check
        CHECK (
            reason IS NULL
            OR char_length(reason) <= 1000
        );


CREATE INDEX staff_notification_grants_studio_user_idx
    ON public.staff_notification_grants(studio_id, user_id);


CREATE INDEX staff_notification_grants_active_lookup_idx
    ON public.staff_notification_grants(
        user_id,
        studio_id,
        event_type,
        channel
    )
    WHERE revoked_at IS NULL;


-- ------------------------------------------------------------
-- 7.1 Validate notification grant ownership and actor.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.validate_staff_notification_grant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_membership_type text;
    v_membership_status text;
    v_grantor_is_super_owner boolean;
    v_grantor_is_club_owner boolean;
BEGIN
    SELECT
        msa.membership_type,
        msa.status
    INTO
        v_membership_type,
        v_membership_status
    FROM public.staff_studio_access msa
    WHERE msa.user_id = NEW.user_id
      AND msa.studio_id = NEW.studio_id;

    IF NOT FOUND
       OR v_membership_type <> 'staff'
       OR v_membership_status <> 'active'
    THEN
        RAISE EXCEPTION
            'Notification grants require an active staff membership';
    END IF;

    IF NEW.granted_by IS NULL THEN
        RAISE EXCEPTION
            'Notification grantor is required';
    END IF;

    SELECT EXISTS (
        SELECT 1
          FROM public.platform_roles pr
         WHERE pr.user_id = NEW.granted_by
           AND pr.role_key = 'super_owner'
           AND pr.revoked_at IS NULL
    )
    INTO v_grantor_is_super_owner;

    SELECT EXISTS (
        SELECT 1
          FROM public.staff_studio_access msa
         WHERE msa.user_id = NEW.granted_by
           AND msa.studio_id = NEW.studio_id
           AND msa.membership_type = 'club_owner'
           AND msa.status = 'active'
    )
    INTO v_grantor_is_club_owner;

    IF NOT v_grantor_is_super_owner
       AND NOT v_grantor_is_club_owner
    THEN
        RAISE EXCEPTION
            'Only an active club_owner of this studio or super_owner may manage notification grants';
    END IF;

    RETURN NEW;
END;
$function$;


CREATE TRIGGER staff_notification_grants_validation_trigger
BEFORE INSERT OR UPDATE OF
    user_id,
    studio_id,
    granted_by,
    channel,
    event_type
ON public.staff_notification_grants
FOR EACH ROW
EXECUTE FUNCTION public.validate_staff_notification_grant();


-- ------------------------------------------------------------
-- 7.2 Prevent physical deletion of notification grant history.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.prevent_staff_notification_grant_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION
        'Notification grant rows cannot be deleted. Revoke the grant instead.';
END;
$function$;


CREATE TRIGGER staff_notification_grants_no_delete_trigger
BEFORE DELETE
ON public.staff_notification_grants
FOR EACH ROW
EXECUTE FUNCTION public.prevent_staff_notification_grant_delete();


-- ============================================================
-- 8. EDITABLE STAFF PERMISSION TEMPLATES
-- ============================================================

CREATE TABLE public.staff_permission_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    studio_id uuid NULL
        REFERENCES public.studios(id)
        ON DELETE RESTRICT,

    template_key text NOT NULL,

    title text NOT NULL,

    description text NULL,

    created_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,

    updated_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,

    is_active boolean NOT NULL DEFAULT true,

    created_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),

    updated_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),

    CONSTRAINT staff_permission_templates_key_check
        CHECK (
            char_length(template_key) BETWEEN 1 AND 80
        ),

    CONSTRAINT staff_permission_templates_title_check
        CHECK (
            char_length(title) BETWEEN 1 AND 120
        ),

    CONSTRAINT staff_permission_templates_description_check
        CHECK (
            description IS NULL
            OR char_length(description) <= 2000
        )
);


CREATE UNIQUE INDEX staff_permission_templates_global_key_idx
    ON public.staff_permission_templates(template_key)
    WHERE studio_id IS NULL;


CREATE UNIQUE INDEX staff_permission_templates_club_key_idx
    ON public.staff_permission_templates(studio_id, template_key)
    WHERE studio_id IS NOT NULL;


CREATE INDEX staff_permission_templates_studio_idx
    ON public.staff_permission_templates(studio_id, is_active);


CREATE TABLE public.staff_permission_template_items (
    template_id uuid NOT NULL
        REFERENCES public.staff_permission_templates(id)
        ON DELETE CASCADE,

    permission_key text NOT NULL,

    scope_type text NOT NULL DEFAULT 'club',

    created_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),

    PRIMARY KEY (template_id, permission_key),

    CONSTRAINT staff_permission_template_items_scope_check
        CHECK (scope_type = 'club'),

    CONSTRAINT staff_permission_template_items_catalog_fkey
        FOREIGN KEY (permission_key, scope_type)
        REFERENCES public.permission_catalog(permission_key, scope_type)
        ON DELETE RESTRICT
);


CREATE INDEX staff_permission_template_items_permission_idx
    ON public.staff_permission_template_items(permission_key);


-- ------------------------------------------------------------
-- 8.1 Templates may contain only assignable club permissions.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.validate_staff_template_permission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_assignable boolean;
    v_deprecated boolean;
    v_scope_type text;
BEGIN
    SELECT
        pc.is_assignable,
        pc.is_deprecated,
        pc.scope_type
    INTO
        v_assignable,
        v_deprecated,
        v_scope_type
    FROM public.permission_catalog pc
    WHERE pc.permission_key = NEW.permission_key;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Unknown permission key: %',
            NEW.permission_key;
    END IF;

    IF v_scope_type <> 'club' THEN
        RAISE EXCEPTION
            'Platform permissions cannot be included in staff templates';
    END IF;

    IF NOT v_assignable OR v_deprecated THEN
        RAISE EXCEPTION
            'Permission % cannot be assigned through templates',
            NEW.permission_key;
    END IF;

    RETURN NEW;
END;
$function$;


CREATE TRIGGER staff_template_permission_validation_trigger
BEFORE INSERT OR UPDATE OF permission_key, scope_type
ON public.staff_permission_template_items
FOR EACH ROW
EXECUTE FUNCTION public.validate_staff_template_permission();


-- ============================================================
-- 9. CENTRAL AUTHORIZATION HELPERS
-- ============================================================

CREATE OR REPLACE FUNCTION public.is_platform_super_owner(
    p_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT
        p_user_id IS NOT NULL
        AND EXISTS (
            SELECT 1
              FROM public.platform_roles pr
             WHERE pr.user_id = p_user_id
               AND pr.role_key = 'super_owner'
               AND pr.revoked_at IS NULL
        );
$function$;


CREATE OR REPLACE FUNCTION public.has_platform_permission(
    p_user_id uuid,
    p_permission_key text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT
        p_user_id IS NOT NULL
        AND p_permission_key IS NOT NULL
        AND public.is_platform_super_owner(p_user_id)
        AND EXISTS (
            SELECT 1
              FROM public.permission_catalog pc
             WHERE pc.permission_key = p_permission_key
               AND pc.scope_type = 'platform'
               AND pc.is_deprecated = false
        );
$function$;


CREATE OR REPLACE FUNCTION public.has_studio_membership(
    p_user_id uuid,
    p_studio_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT
        p_user_id IS NOT NULL
        AND p_studio_id IS NOT NULL
        AND (
            public.is_platform_super_owner(p_user_id)
            OR EXISTS (
                SELECT 1
                  FROM public.staff_studio_access msa
                 WHERE msa.user_id = p_user_id
                   AND msa.studio_id = p_studio_id
                   AND msa.status = 'active'
            )
        );
$function$;


CREATE OR REPLACE FUNCTION public.has_studio_permission(
    p_user_id uuid,
    p_studio_id uuid,
    p_permission_key text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT
        p_user_id IS NOT NULL
        AND p_studio_id IS NOT NULL
        AND p_permission_key IS NOT NULL
        AND EXISTS (
            SELECT 1
              FROM public.permission_catalog pc
             WHERE pc.permission_key = p_permission_key
               AND pc.scope_type = 'club'
               AND pc.is_deprecated = false
               AND (
                   public.is_platform_super_owner(p_user_id)

                   OR EXISTS (
                       SELECT 1
                         FROM public.staff_studio_access owner_membership
                        WHERE owner_membership.user_id = p_user_id
                          AND owner_membership.studio_id = p_studio_id
                          AND owner_membership.membership_type = 'club_owner'
                          AND owner_membership.status = 'active'
                   )

                   OR EXISTS (
                       SELECT 1
                         FROM public.staff_studio_access staff_membership
                         JOIN public.staff_permissions sp
                           ON sp.user_id = staff_membership.user_id
                          AND sp.studio_id = staff_membership.studio_id
                         WHERE staff_membership.user_id = p_user_id
                           AND staff_membership.studio_id = p_studio_id
                           AND staff_membership.membership_type = 'staff'
                           AND staff_membership.status = 'active'
                           AND sp.permission_key = pc.permission_key
                           AND sp.scope_type = 'club'
                           AND sp.revoked_at IS NULL
                   )
               )
        );
$function$;


-- ============================================================
-- 10. AUDIT TRIGGERS FOR MEMBERSHIPS AND PERMISSIONS
--
-- The initiating actor is read from the actor fields supplied
-- by the server-side operation.
--
-- The Next.js server must validate the user session and must
-- never accept these actor fields directly from client input.
-- ============================================================


-- ------------------------------------------------------------
-- 10.1 Determine the role of a recorded actor.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.audit_actor_role(
    p_actor_user_id uuid,
    p_studio_id uuid
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF p_actor_user_id IS NULL THEN
        RETURN 'system';
    END IF;

    IF public.is_platform_super_owner(p_actor_user_id) THEN
        RETURN 'super_owner';
    END IF;

    IF p_studio_id IS NOT NULL
       AND EXISTS (
           SELECT 1
             FROM public.staff_studio_access msa
            WHERE msa.user_id = p_actor_user_id
              AND msa.studio_id = p_studio_id
              AND msa.membership_type = 'club_owner'
              AND msa.status = 'active'
       )
    THEN
        RETURN 'club_owner';
    END IF;

    RETURN 'staff';
END;
$function$;


-- ------------------------------------------------------------
-- 10.2 Audit membership changes.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.audit_studio_membership_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_actor_id uuid;
    v_action text;
    v_before jsonb;
    v_after jsonb;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_actor_id := COALESCE(NEW.updated_by, NEW.granted_by);
        v_action := 'membership.created';
        v_before := NULL;

        v_after := jsonb_build_object(
            'user_id', NEW.user_id,
            'studio_id', NEW.studio_id,
            'membership_type', NEW.membership_type,
            'status', NEW.status,
            'reason', NEW.reason
        );

    ELSIF TG_OP = 'UPDATE' THEN
        v_actor_id := COALESCE(
            NEW.updated_by,
            NEW.revoked_by,
            NEW.granted_by
        );

        IF OLD.status <> 'revoked'
           AND NEW.status = 'revoked'
        THEN
            v_action := 'membership.revoked';

        ELSIF OLD.status <> NEW.status THEN
            v_action := 'membership.status_changed';

        ELSIF OLD.membership_type <> NEW.membership_type THEN
            v_action := 'membership.type_changed';

        ELSE
            v_action := 'membership.updated';
        END IF;

        v_before := jsonb_build_object(
            'membership_type', OLD.membership_type,
            'status', OLD.status,
            'reason', OLD.reason
        );

        v_after := jsonb_build_object(
            'membership_type', NEW.membership_type,
            'status', NEW.status,
            'reason', NEW.reason
        );
    END IF;

    INSERT INTO public.audit_events (
        actor_type,
        actor_user_id,
        actor_role,
        studio_id,
        action_category,
        action,
        object_type,
        object_id,
        before_state,
        after_state,
        reason,
        result,
        metadata
    )
    VALUES (
        'user',
        v_actor_id,
        public.audit_actor_role(v_actor_id, NEW.studio_id),
        NEW.studio_id,
        'access',
        v_action,
        'studio_membership',
        NEW.user_id::text,
        v_before,
        v_after,
        NEW.reason,
        'success',
        jsonb_build_object(
            'membership_user_id', NEW.user_id,
            'membership_type', NEW.membership_type
        )
    );

    RETURN NEW;
END;
$function$;


CREATE TRIGGER staff_studio_access_audit_trigger
AFTER INSERT OR UPDATE
ON public.staff_studio_access
FOR EACH ROW
EXECUTE FUNCTION public.audit_studio_membership_change();


-- ------------------------------------------------------------
-- 10.3 Audit staff permission changes.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.audit_staff_permission_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_actor_id uuid;
    v_action text;
    v_before jsonb;
    v_after jsonb;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_actor_id := COALESCE(NEW.updated_by, NEW.granted_by);
        v_action := 'permission.granted';
        v_before := NULL;

        v_after := jsonb_build_object(
            'user_id', NEW.user_id,
            'studio_id', NEW.studio_id,
            'permission_key', NEW.permission_key,
            'scope_type', NEW.scope_type,
            'revoked_at', NEW.revoked_at,
            'reason', NEW.reason
        );

    ELSIF TG_OP = 'UPDATE' THEN
        v_actor_id := COALESCE(
            NEW.updated_by,
            NEW.revoked_by,
            NEW.granted_by
        );

        IF OLD.revoked_at IS NULL
           AND NEW.revoked_at IS NOT NULL
        THEN
            v_action := 'permission.revoked';
        ELSE
            v_action := 'permission.updated';
        END IF;

        v_before := jsonb_build_object(
            'permission_key', OLD.permission_key,
            'revoked_at', OLD.revoked_at,
            'reason', OLD.reason
        );

        v_after := jsonb_build_object(
            'permission_key', NEW.permission_key,
            'revoked_at', NEW.revoked_at,
            'reason', NEW.reason
        );
    END IF;

    INSERT INTO public.audit_events (
        actor_type,
        actor_user_id,
        actor_role,
        studio_id,
        action_category,
        action,
        object_type,
        object_id,
        before_state,
        after_state,
        reason,
        result,
        metadata
    )
    VALUES (
        'user',
        v_actor_id,
        public.audit_actor_role(v_actor_id, NEW.studio_id),
        NEW.studio_id,
        'access',
        v_action,
        'staff_permission',
        NEW.user_id::text,
        v_before,
        v_after,
        NEW.reason,
        'success',
        jsonb_build_object(
            'permission_key', NEW.permission_key,
            'permission_user_id', NEW.user_id
        )
    );

    RETURN NEW;
END;
$function$;


CREATE TRIGGER staff_permissions_audit_trigger
AFTER INSERT OR UPDATE
ON public.staff_permissions
FOR EACH ROW
EXECUTE FUNCTION public.audit_staff_permission_change();


-- ------------------------------------------------------------
-- 10.4 Audit notification grant changes.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.audit_staff_notification_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_actor_id uuid;
    v_action text;
    v_before jsonb;
    v_after jsonb;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_actor_id := COALESCE(NEW.updated_by, NEW.granted_by);
        v_action := 'notification_grant.created';
        v_before := NULL;

        v_after := jsonb_build_object(
            'user_id', NEW.user_id,
            'studio_id', NEW.studio_id,
            'event_type', NEW.event_type,
            'channel', NEW.channel,
            'enabled', NEW.enabled,
            'is_mandatory', NEW.is_mandatory,
            'revoked_at', NEW.revoked_at
        );

    ELSIF TG_OP = 'UPDATE' THEN
        v_actor_id := COALESCE(
            NEW.updated_by,
            NEW.revoked_by,
            NEW.granted_by
        );

        IF OLD.revoked_at IS NULL
           AND NEW.revoked_at IS NOT NULL
        THEN
            v_action := 'notification_grant.revoked';
        ELSE
            v_action := 'notification_grant.updated';
        END IF;

        v_before := jsonb_build_object(
            'enabled', OLD.enabled,
            'is_mandatory', OLD.is_mandatory,
            'revoked_at', OLD.revoked_at
        );

        v_after := jsonb_build_object(
            'enabled', NEW.enabled,
            'is_mandatory', NEW.is_mandatory,
            'revoked_at', NEW.revoked_at
        );
    END IF;

    INSERT INTO public.audit_events (
        actor_type,
        actor_user_id,
        actor_role,
        studio_id,
        action_category,
        action,
        object_type,
        object_id,
        before_state,
        after_state,
        reason,
        result,
        metadata
    )
    VALUES (
        'user',
        v_actor_id,
        public.audit_actor_role(v_actor_id, NEW.studio_id),
        NEW.studio_id,
        'notifications',
        v_action,
        'staff_notification_grant',
        NEW.user_id::text,
        v_before,
        v_after,
        NEW.reason,
        'success',
        jsonb_build_object(
            'event_type', NEW.event_type,
            'channel', NEW.channel
        )
    );

    RETURN NEW;
END;
$function$;


CREATE TRIGGER staff_notification_grants_audit_trigger
AFTER INSERT OR UPDATE
ON public.staff_notification_grants
FOR EACH ROW
EXECUTE FUNCTION public.audit_staff_notification_change();


-- ============================================================
-- 11. ENABLE RLS FOR NEW TABLES
-- ============================================================

ALTER TABLE public.staff_permission_templates
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.staff_permission_template_items
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.staff_studio_access
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.staff_permissions
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.staff_notification_grants
    ENABLE ROW LEVEL SECURITY;


-- ============================================================
-- END OF PART 2
-- Continue with PART 3 in the same migration file.
-- ============================================================

-- ============================================================
-- PongLab
-- Migration: platform roles and club permissions
--
-- PART 3 OF 3
-- Bootstrap, protected access-management operations,
-- audit writer, template auditing and final ACL.
--
-- This part completes PARTS 1 and 2.
-- Do not execute separately.
-- ============================================================


-- ============================================================
-- 12. ADD OWNER-ONLY CLUB PERMISSIONS
-- These permissions are not assignable to staff.
-- Active club owners receive them through has_studio_permission.
-- ============================================================

INSERT INTO public.permission_catalog (
    permission_key,
    scope_type,
    category,
    display_name,
    description,
    is_assignable,
    is_deprecated,
    is_sensitive
)
VALUES
(
    'staff.manage',
    'club',
    'staff',
    'Управление сотрудниками',
    'Приглашение сотрудников, выдача и отзыв клубных разрешений',
    false,
    false,
    true
),
(
    'staff.templates.manage',
    'club',
    'staff',
    'Управление шаблонами прав',
    'Создание и изменение шаблонов разрешений сотрудников',
    false,
    false,
    true
),
(
    'audit.club.view',
    'club',
    'audit',
    'Просмотр журнала клуба',
    'Просмотр журнала событий своего клуба',
    false,
    false,
    true
),
(
    'finance.club.view',
    'club',
    'finance',
    'Финансы клуба',
    'Просмотр финансовых данных и отчётов своего клуба',
    false,
    false,
    true
),
(
    'payments.history.view',
    'club',
    'payments',
    'История платежей клуба',
    'Просмотр истории платежей и сумм своего клуба',
    false,
    false,
    true
),
(
    'refunds.history.view',
    'club',
    'refunds',
    'История возвратов клуба',
    'Просмотр сумм, статусов и причин возвратов своего клуба',
    false,
    false,
    true
),
(
    'clients.phone.view',
    'club',
    'clients',
    'Просмотр телефонов клиентов',
    'Просмотр телефонных номеров клиентов своего клуба',
    false,
    false,
    true
),
(
    'clients.phone.change',
    'club',
    'clients',
    'Изменение телефона клиента',
    'Изменение телефона с обязательным подтверждением нового номера',
    false,
    false,
    true
)
ON CONFLICT (permission_key) DO NOTHING;


-- ============================================================
-- 13. STRENGTHEN REVOCATION CONSTRAINTS
-- ============================================================

ALTER TABLE public.staff_permissions
    DROP CONSTRAINT staff_permissions_revocation_check;

ALTER TABLE public.staff_permissions
    ADD CONSTRAINT staff_permissions_revocation_check
    CHECK (
        (
            revoked_at IS NULL
            AND revoked_by IS NULL
        )
        OR
        (
            revoked_at IS NOT NULL
            AND revoked_by IS NOT NULL
        )
    );


ALTER TABLE public.staff_studio_access
    DROP CONSTRAINT staff_studio_access_revoked_check;

ALTER TABLE public.staff_studio_access
    ADD CONSTRAINT staff_studio_access_revoked_check
    CHECK (
        (
            status = 'revoked'
            AND revoked_at IS NOT NULL
            AND revoked_by IS NOT NULL
        )
        OR
        (
            status IN ('active', 'suspended')
            AND revoked_at IS NULL
            AND revoked_by IS NULL
        )
    );


-- ============================================================
-- 14. AUDIT PERMISSION TEMPLATE CHANGES
-- ============================================================

ALTER TABLE public.staff_permission_template_items
    ADD COLUMN created_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,
    ADD COLUMN updated_by uuid NULL
        REFERENCES public.users(id)
        ON DELETE SET NULL,
    ADD COLUMN reason text NULL;


CREATE OR REPLACE FUNCTION public.audit_staff_permission_template_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_actor_id uuid;
    v_studio_id uuid;
    v_action text;
    v_object_id text;
    v_before jsonb;
    v_after jsonb;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_actor_id := COALESCE(NEW.updated_by, NEW.created_by);
        v_studio_id := NEW.studio_id;
        v_action := 'permission_template.created';
        v_object_id := NEW.id::text;
        v_before := NULL;

        v_after := jsonb_build_object(
            'template_key', NEW.template_key,
            'title', NEW.title,
            'description', NEW.description,
            'is_active', NEW.is_active
        );

    ELSIF TG_OP = 'UPDATE' THEN
        v_actor_id := COALESCE(NEW.updated_by, NEW.created_by);
        v_studio_id := NEW.studio_id;
        v_action := 'permission_template.updated';
        v_object_id := NEW.id::text;

        v_before := jsonb_build_object(
            'template_key', OLD.template_key,
            'title', OLD.title,
            'description', OLD.description,
            'is_active', OLD.is_active
        );

        v_after := jsonb_build_object(
            'template_key', NEW.template_key,
            'title', NEW.title,
            'description', NEW.description,
            'is_active', NEW.is_active
        );

    ELSIF TG_OP = 'DELETE' THEN
        v_actor_id := COALESCE(OLD.updated_by, OLD.created_by);
        v_studio_id := OLD.studio_id;
        v_action := 'permission_template.deleted';
        v_object_id := OLD.id::text;

        v_before := jsonb_build_object(
            'template_key', OLD.template_key,
            'title', OLD.title,
            'description', OLD.description,
            'is_active', OLD.is_active
        );

        v_after := NULL;
    END IF;

    INSERT INTO public.audit_events (
        actor_type,
        actor_user_id,
        actor_role,
        studio_id,
        action_category,
        action,
        object_type,
        object_id,
        before_state,
        after_state,
        reason,
        result
    )
    VALUES (
        CASE
            WHEN v_actor_id IS NULL THEN 'system'
            ELSE 'user'
        END,
        v_actor_id,
        public.audit_actor_role(v_actor_id, v_studio_id),
        v_studio_id,
        'access',
        v_action,
        'staff_permission_template',
        v_object_id,
        v_before,
        v_after,
        CASE
            WHEN TG_OP = 'DELETE' THEN OLD.description
            ELSE NEW.description
        END,
        'success'
    );

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;
END;
$function$;


CREATE TRIGGER staff_permission_templates_audit_trigger
AFTER INSERT OR UPDATE OR DELETE
ON public.staff_permission_templates
FOR EACH ROW
EXECUTE FUNCTION public.audit_staff_permission_template_change();


CREATE OR REPLACE FUNCTION public.audit_staff_permission_template_item_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_actor_id uuid;
    v_studio_id uuid;
    v_template_title text;
    v_action text;
    v_template_id uuid;
    v_permission_key text;
    v_before jsonb;
    v_after jsonb;
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_template_id := OLD.template_id;
        v_permission_key := OLD.permission_key;
        v_actor_id := COALESCE(OLD.updated_by, OLD.created_by);
    ELSE
        v_template_id := NEW.template_id;
        v_permission_key := NEW.permission_key;
        v_actor_id := COALESCE(NEW.updated_by, NEW.created_by);
    END IF;

    SELECT
        spt.studio_id,
        spt.title
    INTO
        v_studio_id,
        v_template_title
    FROM public.staff_permission_templates spt
    WHERE spt.id = v_template_id;

    IF TG_OP = 'INSERT' THEN
        v_action := 'permission_template.permission_added';
        v_before := NULL;

        v_after := jsonb_build_object(
            'permission_key', NEW.permission_key,
            'scope_type', NEW.scope_type
        );

    ELSIF TG_OP = 'UPDATE' THEN
        v_action := 'permission_template.permission_updated';

        v_before := jsonb_build_object(
            'permission_key', OLD.permission_key,
            'scope_type', OLD.scope_type
        );

        v_after := jsonb_build_object(
            'permission_key', NEW.permission_key,
            'scope_type', NEW.scope_type
        );

    ELSIF TG_OP = 'DELETE' THEN
        v_action := 'permission_template.permission_removed';

        v_before := jsonb_build_object(
            'permission_key', OLD.permission_key,
            'scope_type', OLD.scope_type
        );

        v_after := NULL;
    END IF;

    INSERT INTO public.audit_events (
        actor_type,
        actor_user_id,
        actor_role,
        studio_id,
        action_category,
        action,
        object_type,
        object_id,
        before_state,
        after_state,
        result,
        metadata
    )
    VALUES (
        CASE
            WHEN v_actor_id IS NULL THEN 'system'
            ELSE 'user'
        END,
        v_actor_id,
        public.audit_actor_role(v_actor_id, v_studio_id),
        v_studio_id,
        'access',
        v_action,
        'staff_permission_template_item',
        v_template_id::text,
        v_before,
        v_after,
        'success',
        jsonb_build_object(
            'template_title', v_template_title,
            'permission_key', v_permission_key
        )
    );

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;
END;
$function$;


CREATE TRIGGER staff_permission_template_items_audit_trigger
AFTER INSERT OR UPDATE OR DELETE
ON public.staff_permission_template_items
FOR EACH ROW
EXECUTE FUNCTION public.audit_staff_permission_template_item_change();


-- ============================================================
-- 15. PROTECTED STAFF MEMBERSHIP MANAGEMENT
--
-- The server must pass actor_user_id from a verified session.
-- This function is not callable by anon/authenticated.
--
-- Supported actions:
--   grant
--   suspend
--   revoke
--
-- Reactivation is performed using grant.
-- Previously revoked permissions are NOT restored.
-- ============================================================

CREATE OR REPLACE FUNCTION public.admin_set_staff_membership(
    p_actor_user_id uuid,
    p_target_user_id uuid,
    p_studio_id uuid,
    p_action text,
    p_membership_type text DEFAULT 'staff',
    p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_existing public.staff_studio_access%ROWTYPE;
    v_is_super_owner boolean;
    v_now timestamptz := clock_timestamp();
BEGIN
    IF p_actor_user_id IS NULL
       OR p_target_user_id IS NULL
       OR p_studio_id IS NULL
    THEN
        RAISE EXCEPTION
            'Actor, target user and studio are required';
    END IF;

    IF p_action IS NULL
       OR p_action NOT IN ('grant', 'suspend', 'revoke')
    THEN
        RAISE EXCEPTION
            'Unsupported membership action';
    END IF;

    IF p_membership_type IS NULL
       OR p_membership_type NOT IN ('staff', 'club_owner')
    THEN
        RAISE EXCEPTION
            'Unsupported membership type';
    END IF;

    v_is_super_owner :=
        public.is_platform_super_owner(p_actor_user_id);

    IF NOT v_is_super_owner
       AND NOT public.has_studio_permission(
           p_actor_user_id,
           p_studio_id,
           'staff.manage'
       )
    THEN
        RAISE EXCEPTION
            'Insufficient permission to manage staff in this studio';
    END IF;

    IF p_membership_type = 'club_owner'
       AND NOT v_is_super_owner
    THEN
        RAISE EXCEPTION
            'Only super_owner may grant club_owner membership';
    END IF;

    IF p_reason IS NOT NULL
       AND char_length(p_reason) > 1000
    THEN
        RAISE EXCEPTION
            'Reason is too long';
    END IF;

    SELECT *
      INTO v_existing
      FROM public.staff_studio_access msa
     WHERE msa.user_id = p_target_user_id
       AND msa.studio_id = p_studio_id
     FOR UPDATE;

    IF p_action = 'grant' THEN

        IF FOUND
           AND v_existing.membership_type = 'club_owner'
           AND NOT v_is_super_owner
        THEN
            RAISE EXCEPTION
                'Only super_owner may change an existing club_owner membership';
        END IF;

        IF FOUND
           AND v_existing.status = 'active'
           AND v_existing.membership_type = p_membership_type
        THEN
            RETURN jsonb_build_object(
                'success', true,
                'changed', false,
                'status', 'active',
                'membership_type', p_membership_type
            );
        END IF;

        IF FOUND THEN
            UPDATE public.staff_studio_access
               SET membership_type = p_membership_type,
                   status = 'active',
                   granted_by = p_actor_user_id,
                   updated_by = p_actor_user_id,
                   updated_at = v_now,
                   revoked_at = NULL,
                   revoked_by = NULL,
                   reason = p_reason
             WHERE user_id = p_target_user_id
               AND studio_id = p_studio_id;
        ELSE
            INSERT INTO public.staff_studio_access (
                user_id,
                studio_id,
                granted_by,
                membership_type,
                status,
                updated_by,
                reason
            )
            VALUES (
                p_target_user_id,
                p_studio_id,
                p_actor_user_id,
                p_membership_type,
                'active',
                p_actor_user_id,
                p_reason
            );
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'changed', true,
            'status', 'active',
            'membership_type', p_membership_type
        );
    END IF;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Membership does not exist';
    END IF;

    IF v_existing.membership_type = 'club_owner'
       AND NOT v_is_super_owner
    THEN
        RAISE EXCEPTION
            'Only super_owner may suspend or revoke a club_owner';
    END IF;

    IF p_reason IS NULL
       OR btrim(p_reason) = ''
    THEN
        RAISE EXCEPTION
            'A reason is required to suspend or revoke membership';
    END IF;

    -- Revoke all active staff permissions first.
    -- They remain in the database for historical audit.
    UPDATE public.staff_permissions
       SET revoked_at = v_now,
           revoked_by = p_actor_user_id,
           updated_by = p_actor_user_id,
           updated_at = v_now,
           reason = p_reason
     WHERE user_id = p_target_user_id
       AND studio_id = p_studio_id
       AND revoked_at IS NULL;

    -- Disable notification grants without deleting their history.
    UPDATE public.staff_notification_grants
       SET enabled = false,
           revoked_at = v_now,
           revoked_by = p_actor_user_id,
           updated_by = p_actor_user_id,
           updated_at = v_now,
           reason = p_reason
     WHERE user_id = p_target_user_id
       AND studio_id = p_studio_id
       AND revoked_at IS NULL;

    UPDATE public.staff_studio_access
       SET status = CASE
    WHEN p_action = 'suspend' THEN 'suspended'
    ELSE p_action
END,
           updated_by = p_actor_user_id,
           updated_at = v_now,
           revoked_at = CASE
               WHEN p_action = 'revoke' THEN v_now
               ELSE NULL
           END,
           revoked_by = CASE
               WHEN p_action = 'revoke' THEN p_actor_user_id
               ELSE NULL
           END,
           reason = p_reason
     WHERE user_id = p_target_user_id
       AND studio_id = p_studio_id;

    RETURN jsonb_build_object(
        'success', true,
        'changed', true,
        'status', CASE
    WHEN p_action = 'suspend' THEN 'suspended'
    ELSE p_action
END,
        'membership_type', v_existing.membership_type
    );
END;
$function$;


-- ============================================================
-- 16. PROTECTED STAFF PERMISSION MANAGEMENT
-- ============================================================

CREATE OR REPLACE FUNCTION public.admin_set_staff_permission(
    p_actor_user_id uuid,
    p_target_user_id uuid,
    p_studio_id uuid,
    p_permission_key text,
    p_action text,
    p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_membership_type text;
    v_membership_status text;
    v_assignable boolean;
    v_deprecated boolean;
    v_scope_type text;
    v_now timestamptz := clock_timestamp();
BEGIN
       IF p_actor_user_id IS NULL
       OR p_target_user_id IS NULL
       OR p_studio_id IS NULL
       OR p_permission_key IS NULL
    THEN
        RAISE EXCEPTION
            'Actor, target user, studio and permission are required';
    END IF;

    IF p_action IS NULL
       OR p_action NOT IN ('grant', 'revoke')
    THEN
        RAISE EXCEPTION
            'Unsupported permission action';
    END IF;
    IF NOT public.has_studio_permission(
        p_actor_user_id,
        p_studio_id,
        'staff.manage'
    )
    THEN
        RAISE EXCEPTION
            'Insufficient permission to manage staff permissions';
    END IF;

    SELECT
        membership_type,
        status
    INTO
        v_membership_type,
        v_membership_status
    FROM public.staff_studio_access
    WHERE user_id = p_target_user_id
      AND studio_id = p_studio_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_membership_type <> 'staff'
       OR v_membership_status <> 'active'
    THEN
        RAISE EXCEPTION
            'Target must have an active staff membership';
    END IF;

    SELECT
        scope_type,
        is_assignable,
        is_deprecated
    INTO
        v_scope_type,
        v_assignable,
        v_deprecated
    FROM public.permission_catalog
    WHERE permission_key = p_permission_key;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Unknown permission';
    END IF;

    IF v_scope_type <> 'club'
       OR NOT v_assignable
       OR v_deprecated
    THEN
        RAISE EXCEPTION
            'This permission cannot be assigned to staff';
    END IF;

    IF p_action = 'grant' THEN

        INSERT INTO public.staff_permissions (
            user_id,
            studio_id,
            permission_key,
            scope_type,
            granted_by,
            updated_by,
            reason
        )
        VALUES (
            p_target_user_id,
            p_studio_id,
            p_permission_key,
            'club',
            p_actor_user_id,
            p_actor_user_id,
            p_reason
        )
        ON CONFLICT (user_id, studio_id, permission_key)
        DO UPDATE
           SET scope_type = 'club',
               granted_by = EXCLUDED.granted_by,
               updated_by = EXCLUDED.updated_by,
               updated_at = v_now,
               revoked_at = NULL,
               revoked_by = NULL,
               reason = EXCLUDED.reason;

        RETURN jsonb_build_object(
            'success', true,
            'action', 'grant',
            'permission_key', p_permission_key
        );
    END IF;

    UPDATE public.staff_permissions
       SET revoked_at = v_now,
           revoked_by = p_actor_user_id,
           updated_by = p_actor_user_id,
           updated_at = v_now,
           reason = p_reason
     WHERE user_id = p_target_user_id
       AND studio_id = p_studio_id
       AND permission_key = p_permission_key
       AND revoked_at IS NULL;

    RETURN jsonb_build_object(
        'success', true,
        'action', 'revoke',
        'permission_key', p_permission_key,
        'changed', FOUND
    );
END;
$function$;
-- ============================================================
-- 16.1. STAFF PERMISSION TEMPLATE OPERATIONS
--
-- APPLY:
--   Adds template permissions without revoking individual grants.
--
-- SYNC:
--   Makes active staff permissions exactly match the template.
--
-- Both operations:
--   - require staff.manage and staff.templates.manage;
--   - require an active staff membership;
--   - accept global or same-studio templates;
--   - preserve permission history;
--   - write audit events through existing triggers;
--   - execute atomically.
-- ============================================================


-- ------------------------------------------------------------
-- 16.1.1. Internal implementation.
-- Not directly executable by API roles.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.apply_staff_permission_template_internal(
    p_actor_user_id uuid,
    p_target_user_id uuid,
    p_studio_id uuid,
    p_template_id uuid,
    p_reason text,
    p_sync boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_membership_type text;
    v_membership_status text;

    v_template_studio_id uuid;
    v_template_is_active boolean;

    v_template_item_count bigint := 0;
    v_revoked_count bigint := 0;
    v_granted_count bigint := 0;

    v_now timestamptz := clock_timestamp();
BEGIN
    -- Required arguments.
    IF p_actor_user_id IS NULL
       OR p_target_user_id IS NULL
       OR p_studio_id IS NULL
       OR p_template_id IS NULL
       OR p_sync IS NULL
    THEN
        RAISE EXCEPTION
            'Actor, target, studio, template and operation mode are required';
    END IF;

    IF p_reason IS NOT NULL
       AND char_length(p_reason) > 1000
    THEN
        RAISE EXCEPTION
            'Reason must not exceed 1000 characters';
    END IF;

    -- Both permissions are owner-only in permission_catalog.
    IF NOT public.has_studio_permission(
        p_actor_user_id,
        p_studio_id,
        'staff.manage'
    )
    OR NOT public.has_studio_permission(
        p_actor_user_id,
        p_studio_id,
        'staff.templates.manage'
    )
    THEN
        RAISE EXCEPTION
            'Insufficient permission to manage staff and templates';
    END IF;

    -- Lock target membership to serialize permission operations
    -- for the same employee and studio.
    SELECT
        msa.membership_type,
        msa.status
    INTO
        v_membership_type,
        v_membership_status
    FROM public.staff_studio_access msa
    WHERE msa.user_id = p_target_user_id
      AND msa.studio_id = p_studio_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_membership_type <> 'staff'
       OR v_membership_status <> 'active'
    THEN
        RAISE EXCEPTION
            'Target must have an active staff membership in this studio';
    END IF;

    -- Lock the template itself.
    -- This also prevents concurrent insertion of template items
    -- referencing this template while the operation is running.
    SELECT
        spt.studio_id,
        spt.is_active
    INTO
        v_template_studio_id,
        v_template_is_active
    FROM public.staff_permission_templates spt
    WHERE spt.id = p_template_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Permission template not found';
    END IF;

    IF NOT v_template_is_active THEN
        RAISE EXCEPTION
            'Inactive permission templates cannot be applied';
    END IF;

    -- A global template can be used in any studio.
    -- A studio template can only be used in its own studio.
    IF v_template_studio_id IS NOT NULL
       AND v_template_studio_id <> p_studio_id
    THEN
        RAISE EXCEPTION
            'This template belongs to another studio';
    END IF;

    -- Lock existing template items against concurrent updates/deletes.
    PERFORM tpti.permission_key
    FROM public.staff_permission_template_items tpti
    WHERE tpti.template_id = p_template_id
    ORDER BY tpti.permission_key
    FOR SHARE;

    -- Reject the entire operation if any template item is invalid.
    IF EXISTS (
        SELECT 1
        FROM public.staff_permission_template_items tpti
        LEFT JOIN public.permission_catalog pc
          ON pc.permission_key = tpti.permission_key
         AND pc.scope_type = tpti.scope_type
        WHERE tpti.template_id = p_template_id
          AND (
              pc.permission_key IS NULL
              OR pc.scope_type <> 'club'
              OR NOT pc.is_assignable
              OR pc.is_deprecated
          )
    )
    THEN
        RAISE EXCEPTION
            'Template contains a permission that cannot be assigned to staff';
    END IF;

    SELECT count(*)
    INTO v_template_item_count
    FROM public.staff_permission_template_items tpti
    WHERE tpti.template_id = p_template_id;

    -- SYNC mode only:
    -- revoke active permissions absent from the template.
    -- APPLY mode deliberately preserves all individual permissions.
    IF p_sync THEN
        UPDATE public.staff_permissions sp
           SET revoked_at = v_now,
               revoked_by = p_actor_user_id,
               updated_by = p_actor_user_id,
               updated_at = v_now,
               reason = p_reason
         WHERE sp.user_id = p_target_user_id
           AND sp.studio_id = p_studio_id
           AND sp.revoked_at IS NULL
           AND NOT EXISTS (
               SELECT 1
               FROM public.staff_permission_template_items tpti
               WHERE tpti.template_id = p_template_id
                 AND tpti.permission_key = sp.permission_key
           );

        GET DIAGNOSTICS v_revoked_count = ROW_COUNT;
    END IF;

    -- Both modes:
    -- grant missing template permissions and reactivate previously
    -- revoked permissions included in the template.
    -- Already active permissions are not rewritten.
    INSERT INTO public.staff_permissions AS existing (
        user_id,
        studio_id,
        permission_key,
        scope_type,
        granted_by,
        updated_by,
        reason
    )
    SELECT
        p_target_user_id,
        p_studio_id,
        tpti.permission_key,
        'club',
        p_actor_user_id,
        p_actor_user_id,
        p_reason
    FROM public.staff_permission_template_items tpti
    WHERE tpti.template_id = p_template_id
    ORDER BY tpti.permission_key
    ON CONFLICT (user_id, studio_id, permission_key)
    DO UPDATE
       SET scope_type = 'club',
           granted_by = EXCLUDED.granted_by,
           updated_by = EXCLUDED.updated_by,
           updated_at = v_now,
           revoked_at = NULL,
           revoked_by = NULL,
           reason = EXCLUDED.reason
     WHERE existing.revoked_at IS NOT NULL;

    GET DIAGNOSTICS v_granted_count = ROW_COUNT;

    RETURN jsonb_build_object(
        'success', true,
        'action',
            CASE
                WHEN p_sync THEN 'sync_template'
                ELSE 'apply_template'
            END,
        'template_id', p_template_id,
        'target_user_id', p_target_user_id,
        'studio_id', p_studio_id,
        'template_permission_count', v_template_item_count,
        'revoked_count', v_revoked_count,
        'granted_or_reactivated_count', v_granted_count,
        'full_replacement', p_sync
    );
END;
$function$;


-- ------------------------------------------------------------
-- 16.1.2. Apply template.
-- Adds template permissions and preserves individual grants.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_apply_staff_permission_template(
    p_actor_user_id uuid,
    p_target_user_id uuid,
    p_studio_id uuid,
    p_template_id uuid,
    p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    RETURN public.apply_staff_permission_template_internal(
        p_actor_user_id,
        p_target_user_id,
        p_studio_id,
        p_template_id,
        p_reason,
        false
    );
END;
$function$;


-- ------------------------------------------------------------
-- 16.1.3. Synchronize permissions with template.
-- Revokes individual grants absent from the template.
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_sync_staff_permissions_with_template(
    p_actor_user_id uuid,
    p_target_user_id uuid,
    p_studio_id uuid,
    p_template_id uuid,
    p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    RETURN public.apply_staff_permission_template_internal(
        p_actor_user_id,
        p_target_user_id,
        p_studio_id,
        p_template_id,
        p_reason,
        true
    );
END;
$function$;


COMMENT ON FUNCTION public.apply_staff_permission_template_internal(
    uuid, uuid, uuid, uuid, text, boolean
) IS
    'Internal implementation for applying or synchronizing staff permission templates. Not directly executable by API roles.';

COMMENT ON FUNCTION public.admin_apply_staff_permission_template(
    uuid, uuid, uuid, uuid, text
) IS
    'Adds template permissions to active staff membership without revoking individual permissions.';

COMMENT ON FUNCTION public.admin_sync_staff_permissions_with_template(
    uuid, uuid, uuid, uuid, text
) IS
    'Synchronizes active staff permissions with a template, revoking permissions absent from the template while preserving history.';

-- ============================================================
-- 17. PROTECTED NOTIFICATION GRANT MANAGEMENT
-- ============================================================


CREATE OR REPLACE FUNCTION public.admin_set_staff_notification_grant(
    p_actor_user_id uuid,
    p_target_user_id uuid,
    p_studio_id uuid,
    p_event_type text,
    p_channel text,
    p_enabled boolean,
    p_is_mandatory boolean DEFAULT false,
    p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_membership_type text;
    v_membership_status text;
    v_existing_is_mandatory boolean;
    v_now timestamptz := clock_timestamp();
BEGIN
    IF p_actor_user_id IS NULL
       OR p_target_user_id IS NULL
       OR p_studio_id IS NULL
    THEN
        RAISE EXCEPTION
            'Actor, target user and studio are required';
    END IF;

    IF NOT public.has_studio_permission(
        p_actor_user_id,
        p_studio_id,
        'staff.manage'
    )
    THEN
        RAISE EXCEPTION
            'Insufficient permission to manage notification grants';
    END IF;

    IF p_channel IS NULL
       OR p_channel NOT IN ('panel', 'telegram', 'max')
    THEN
        RAISE EXCEPTION
            'Unsupported notification channel';
    END IF;

    IF p_event_type IS NULL
       OR p_event_type NOT IN (
           'booking',
           'payment',
           'support',
           'equipment',
           'system',
           'extension_offer',
           'training',
           'schedule',
           'booking_cancelled',
           'booking_transfer',
           'payment_status',
           'refund_request',
           'task'
       )
    THEN
        RAISE EXCEPTION
            'Unsupported notification event type';
    END IF;

    IF p_enabled IS NULL OR p_is_mandatory IS NULL THEN
        RAISE EXCEPTION
            'Notification enabled and mandatory flags are required';
    END IF;

    IF p_is_mandatory AND NOT p_enabled THEN
        RAISE EXCEPTION
            'Mandatory notification grant must be enabled';
    END IF;

    SELECT
        membership_type,
        status
    INTO
        v_membership_type,
        v_membership_status
    FROM public.staff_studio_access
    WHERE user_id = p_target_user_id
      AND studio_id = p_studio_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_membership_type <> 'staff'
       OR v_membership_status <> 'active'
    THEN
        RAISE EXCEPTION
            'Target must have an active staff membership';
    END IF;

    -- Lock the existing notification setting and protect
    -- mandatory notifications from being disabled.
    SELECT ng.is_mandatory
    INTO v_existing_is_mandatory
    FROM public.staff_notification_grants ng
    WHERE ng.user_id = p_target_user_id
      AND ng.studio_id = p_studio_id
      AND ng.event_type = p_event_type
      AND ng.channel = p_channel
    FOR UPDATE;

    IF FOUND
       AND v_existing_is_mandatory
       AND NOT p_enabled
    THEN
        RAISE EXCEPTION
            'Mandatory notification cannot be disabled';
    END IF;

    INSERT INTO public.staff_notification_grants (
        user_id,
        studio_id,
        event_type,
        channel,
        enabled,
        is_mandatory,
        granted_by,
        updated_by,
        reason
    )
    VALUES (
        p_target_user_id,
        p_studio_id,
        p_event_type,
        p_channel,
        p_enabled,
        p_is_mandatory,
        p_actor_user_id,
        p_actor_user_id,
        p_reason
    )
    ON CONFLICT (user_id, studio_id, event_type, channel)
    DO UPDATE
       SET enabled = EXCLUDED.enabled,
           is_mandatory = EXCLUDED.is_mandatory,
           granted_by = EXCLUDED.granted_by,
           updated_by = EXCLUDED.updated_by,
           updated_at = v_now,
           revoked_at = NULL,
           revoked_by = NULL,
           reason = EXCLUDED.reason;

    RETURN jsonb_build_object(
        'success', true,
        'event_type', p_event_type,
        'channel', p_channel,
        'enabled', p_enabled,
        'is_mandatory', p_is_mandatory
    );
END;
$function$;


-- ============================================================
-- 18. GENERAL AUDIT EVENT WRITER
--
-- Use this function for application operations that do not
-- already write their own audit event through a trigger.
--
-- The actor ID must come from a verified server-side session.
-- Never pass a client-supplied actor ID without validation.
-- ============================================================


CREATE OR REPLACE FUNCTION public.append_audit_event(
    p_actor_type text,
    p_actor_user_id uuid,
    p_studio_id uuid,
    p_action_category text,
    p_action text,
    p_object_type text,
    p_object_id text DEFAULT NULL,
    p_before_state jsonb DEFAULT NULL,
    p_after_state jsonb DEFAULT NULL,
    p_reason text DEFAULT NULL,
    p_result text DEFAULT 'success',
    p_request_id uuid DEFAULT NULL,
    p_operation_id uuid DEFAULT NULL,
    p_metadata jsonb DEFAULT '{}'::jsonb,
    p_idempotency_key text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_actor_role text;
    v_event_id uuid;
BEGIN
     IF p_actor_type IS NULL
       OR p_actor_type NOT IN (
           'user',
           'system',
           'device',
           'external_provider'
       )
    THEN
        RAISE EXCEPTION
            'Unsupported actor type';
    END IF;

    IF p_result IS NULL
       OR p_result NOT IN (
           'success',
           'failure',
           'rejected',
           'pending'
       )
    THEN
        RAISE EXCEPTION
            'Unsupported audit result';
    END IF;

    IF p_action_category IS NULL
       OR char_length(p_action_category) NOT BETWEEN 1 AND 100
       OR p_action IS NULL
       OR char_length(p_action) NOT BETWEEN 1 AND 160
       OR p_object_type IS NULL
       OR char_length(p_object_type) NOT BETWEEN 1 AND 120
    THEN
        RAISE EXCEPTION
            'Invalid audit event category, action or object type';
    END IF;

    IF p_actor_type = 'user' THEN
        IF p_actor_user_id IS NULL THEN
            RAISE EXCEPTION
                'User actor requires actor_user_id';
        END IF;

        IF NOT EXISTS (
            SELECT 1
              FROM public.users u
             WHERE u.id = p_actor_user_id
        ) THEN
            RAISE EXCEPTION
                'Audit actor does not exist';
        END IF;

        IF public.is_platform_super_owner(p_actor_user_id) THEN
            v_actor_role := 'super_owner';

        ELSIF p_studio_id IS NOT NULL
          AND EXISTS (
              SELECT 1
                FROM public.staff_studio_access msa
               WHERE msa.user_id = p_actor_user_id
                 AND msa.studio_id = p_studio_id
                 AND msa.membership_type = 'club_owner'
                 AND msa.status = 'active'
          )
        THEN
            v_actor_role := 'club_owner';

        ELSIF p_studio_id IS NOT NULL
          AND EXISTS (
              SELECT 1
                FROM public.staff_studio_access msa
               WHERE msa.user_id = p_actor_user_id
                 AND msa.studio_id = p_studio_id
                 AND msa.membership_type = 'staff'
                 AND msa.status = 'active'
          )
        THEN
            v_actor_role := 'staff';

        ELSE
            SELECT
                CASE
                    WHEN u.role = 'customer' THEN 'customer'
                    ELSE 'staff'
                END
            INTO v_actor_role
            FROM public.users u
            WHERE u.id = p_actor_user_id;
        END IF;

    ELSE
        v_actor_role := CASE
            WHEN p_actor_type = 'system' THEN 'system'
            ELSE NULL
        END;
    END IF;

    INSERT INTO public.audit_events (
        actor_type,
        actor_user_id,
        actor_role,
        studio_id,
        action_category,
        action,
        object_type,
        object_id,
        request_id,
        operation_id,
        before_state,
        after_state,
        reason,
        result,
        metadata,
        idempotency_key
    )
    VALUES (
        p_actor_type,
        p_actor_user_id,
        v_actor_role,
        p_studio_id,
        p_action_category,
        p_action,
        p_object_type,
        p_object_id,
        p_request_id,
        p_operation_id,
        p_before_state,
        p_after_state,
        p_reason,
        p_result,
        COALESCE(p_metadata, '{}'::jsonb),
        p_idempotency_key
    )
    ON CONFLICT (idempotency_key)
        WHERE idempotency_key IS NOT NULL
    DO NOTHING
    RETURNING id INTO v_event_id;

    IF v_event_id IS NOT NULL THEN
        RETURN v_event_id;
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT ae.id
          INTO v_event_id
          FROM public.audit_events ae
         WHERE ae.idempotency_key = p_idempotency_key;

        IF v_event_id IS NOT NULL THEN
            RETURN v_event_id;
        END IF;
    END IF;

    RAISE EXCEPTION
        'Failed to append audit event';
END;
$function$;

-- ============================================================
-- 19. BOOTSTRAP THE INITIAL SUPER OWNER AND CLUB OWNER
--
-- Preconditions were checked in part 1:
--   exactly one legacy users.role = owner
--   exactly one studio
--   membership/permission/notification tables are empty
--
-- No user or studio records are created.
-- ============================================================

DO $$
DECLARE
    v_owner_id uuid;
    v_studio_id uuid;
BEGIN
    SELECT u.id
      INTO v_owner_id
      FROM public.users u
     WHERE u.role = 'owner';

    SELECT s.id
      INTO v_studio_id
      FROM public.studios s;

    IF v_owner_id IS NULL OR v_studio_id IS NULL THEN
        RAISE EXCEPTION
            'Bootstrap failed: initial owner or studio not found';
    END IF;

    INSERT INTO public.platform_roles (
        user_id,
        role_key,
        granted_by
    )
    VALUES (
        v_owner_id,
        'super_owner',
        v_owner_id
    );

    INSERT INTO public.staff_studio_access (
        user_id,
        studio_id,
        granted_by,
        membership_type,
        status,
        updated_by,
        reason
    )
    VALUES (
        v_owner_id,
        v_studio_id,
        v_owner_id,
        'club_owner',
        'active',
        v_owner_id,
        'Initial club owner bootstrap'
    );
END;
$$;


-- ============================================================
-- 20. TABLE COMMENTS
-- ============================================================

COMMENT ON TABLE public.staff_studio_access IS
    'Club membership history. Rows are retained after suspension or revocation.';

COMMENT ON TABLE public.staff_permissions IS
    'Explicit club-scoped staff permissions. Revoked permissions are retained for audit.';

COMMENT ON TABLE public.staff_notification_grants IS
    'Club-scoped notification grants and mandatory notification settings for staff.';

COMMENT ON TABLE public.staff_permission_templates IS
    'Editable permission templates. Templates do not themselves grant access.';

COMMENT ON TABLE public.staff_permission_template_items IS
    'Permission keys included in editable staff templates. Applying a template must create explicit staff_permissions rows through a protected server operation.';

COMMENT ON FUNCTION public.has_platform_permission(uuid, text) IS
    'Returns true only for active super_owner and a platform-scoped permission key.';

COMMENT ON FUNCTION public.has_studio_permission(uuid, uuid, text) IS
    'Returns true for super_owner, active club_owner of the studio, or active staff with the explicitly granted club permission.';

COMMENT ON FUNCTION public.admin_set_staff_membership(uuid, uuid, uuid, text, text, text) IS
    'Protected membership operation. Server must pass actor from a verified session.';

COMMENT ON FUNCTION public.admin_set_staff_permission(uuid, uuid, uuid, text, text, text) IS
    'Protected staff permission grant/revocation. Server must pass actor from a verified session.';

COMMENT ON FUNCTION public.append_audit_event(text, uuid, uuid, text, text, text, text, jsonb, jsonb, text, text, uuid, uuid, jsonb, text) IS
    'Append-only audit writer for server-side operations. Never accept actor identity directly from untrusted client input.';


-- ============================================================
-- 21. FINAL TABLE PRIVILEGES
-- ============================================================

REVOKE ALL ON TABLE public.audit_events
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT ON TABLE public.audit_events
    TO service_role;


REVOKE ALL ON TABLE public.platform_roles
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT ON TABLE public.platform_roles
    TO service_role;


REVOKE ALL ON TABLE public.permission_catalog
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE public.permission_catalog
    TO service_role;


REVOKE ALL ON TABLE public.staff_studio_access
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE
    ON TABLE public.staff_studio_access
    TO service_role;


REVOKE ALL ON TABLE public.staff_permissions
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE
    ON TABLE public.staff_permissions
    TO service_role;


REVOKE ALL ON TABLE public.staff_notification_grants
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE
    ON TABLE public.staff_notification_grants
    TO service_role;


REVOKE ALL ON TABLE public.staff_permission_templates
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE
    ON TABLE public.staff_permission_templates
    TO service_role;


REVOKE ALL ON TABLE public.staff_permission_template_items
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.staff_permission_template_items
    TO service_role;


-- ============================================================
-- 22. REVOKE DEFAULT FUNCTION EXECUTION
--
-- PostgreSQL grants EXECUTE on new functions to PUBLIC by
-- default. Revoke it for all functions introduced by this
-- migration, then explicitly grant only server functions.
-- ============================================================

DO $$
DECLARE
    v_function record;
BEGIN
    FOR v_function IN
        SELECT p.oid::regprocedure AS function_signature
          FROM pg_proc p
          JOIN pg_namespace n
            ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname = ANY (
               ARRAY[
                   'prevent_audit_event_mutation',
                   'protect_platform_super_owner_role',
                   'validate_studio_membership_grant',
                   'prevent_membership_delete',
                   'validate_staff_permission_grant',
                   'prevent_staff_permission_delete',
                   'validate_staff_notification_grant',
                   'prevent_staff_notification_grant_delete',
                   'validate_staff_template_permission',
                   'is_platform_super_owner',
                   'has_platform_permission',
                   'has_studio_membership',
                   'has_studio_permission',
                   'audit_actor_role',
                   'audit_studio_membership_change',
                   'audit_staff_permission_change',
                   'audit_staff_notification_change',
                   'audit_staff_permission_template_change',
                   'audit_staff_permission_template_item_change',
                                     'admin_set_staff_membership',
                   'admin_set_staff_permission',
                   'apply_staff_permission_template_internal',
                   'admin_apply_staff_permission_template',
                   'admin_sync_staff_permissions_with_template',
                   'admin_set_staff_notification_grant',
                   'append_audit_event'
               ]
           )
    LOOP
        EXECUTE format(
            'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated',
            v_function.function_signature
        );
    END LOOP;
END;
$$;


-- ============================================================
-- 23. GRANT EXECUTE TO SERVER ROLE ONLY
-- ============================================================

GRANT EXECUTE ON FUNCTION
    public.is_platform_super_owner(uuid)
    TO service_role;

GRANT EXECUTE ON FUNCTION
    public.has_platform_permission(uuid, text)
    TO service_role;

GRANT EXECUTE ON FUNCTION
    public.has_studio_membership(uuid, uuid)
    TO service_role;

GRANT EXECUTE ON FUNCTION
    public.has_studio_permission(uuid, uuid, text)
    TO service_role;

GRANT EXECUTE ON FUNCTION
    public.admin_set_staff_membership(
        uuid, uuid, uuid, text, text, text
    )
    TO service_role;

GRANT EXECUTE ON FUNCTION
    public.admin_set_staff_permission(
        uuid, uuid, uuid, text, text, text
    )
    TO service_role;
GRANT EXECUTE ON FUNCTION
    public.admin_apply_staff_permission_template(
        uuid, uuid, uuid, uuid, text
    )
    TO service_role;

GRANT EXECUTE ON FUNCTION
    public.admin_sync_staff_permissions_with_template(
        uuid, uuid, uuid, uuid, text
    )
    TO service_role;
GRANT EXECUTE ON FUNCTION
    public.admin_set_staff_notification_grant(
        uuid, uuid, uuid, text, text, boolean, boolean, text
    )
    TO service_role;

GRANT EXECUTE ON FUNCTION
    public.append_audit_event(
        text,
        uuid,
        uuid,
        text,
        text,
        text,
        text,
        jsonb,
        jsonb,
        text,
        text,
        uuid,
        uuid,
        jsonb,
        text
    )
    TO service_role;


-- ============================================================
-- 24. FINAL SECURITY ASSERTIONS
-- ============================================================

DO $$
DECLARE
    v_super_owner_count integer;
    v_active_club_owner_count integer;
BEGIN
    SELECT count(*)
      INTO v_super_owner_count
      FROM public.platform_roles
     WHERE role_key = 'super_owner'
       AND revoked_at IS NULL;

    IF v_super_owner_count <> 1 THEN
        RAISE EXCEPTION
            'Final validation failed: expected exactly one active super_owner, found %',
            v_super_owner_count;
    END IF;

    SELECT count(*)
      INTO v_active_club_owner_count
      FROM public.staff_studio_access
     WHERE membership_type = 'club_owner'
       AND status = 'active';

    IF v_active_club_owner_count < 1 THEN
        RAISE EXCEPTION
            'Final validation failed: no active club_owner membership exists';
    END IF;

    IF EXISTS (
        SELECT 1
          FROM public.staff_permissions sp
          JOIN public.permission_catalog pc
            ON pc.permission_key = sp.permission_key
         WHERE sp.scope_type <> 'club'
            OR pc.scope_type <> 'club'
            OR pc.is_assignable = false
            OR pc.is_deprecated = true
    ) THEN
        RAISE EXCEPTION
            'Final validation failed: invalid staff permission assignment exists';
    END IF;

    IF EXISTS (
        SELECT 1
          FROM public.staff_permissions sp
          JOIN public.staff_studio_access msa
            ON msa.user_id = sp.user_id
           AND msa.studio_id = sp.studio_id
         WHERE sp.revoked_at IS NULL
           AND (
               msa.status <> 'active'
               OR msa.membership_type <> 'staff'
           )
    ) THEN
        RAISE EXCEPTION
            'Final validation failed: active permission exists for inactive or non-staff membership';
    END IF;

    IF EXISTS (
        SELECT 1
          FROM public.staff_notification_grants ng
          JOIN public.staff_studio_access msa
            ON msa.user_id = ng.user_id
           AND msa.studio_id = ng.studio_id
         WHERE ng.revoked_at IS NULL
           AND (
               msa.status <> 'active'
               OR msa.membership_type <> 'staff'
           )
    ) THEN
        RAISE EXCEPTION
            'Final validation failed: active notification grant exists for inactive or non-staff membership';
    END IF;
END;
$$;


-- ============================================================
-- END OF MIGRATION
-- ============================================================
