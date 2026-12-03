
-- ============================================================
-- PongLab
-- Migration: platform roles and club permissions
-- Package 1: platform roles, club memberships and permissions
--
-- IMPORTANT:
-- 1. Apply only after separate approval.
-- 2. Preserve users.role for backward compatibility.
-- 3. Do not modify booking/payment/refund workflows.
-- 4. Abort if audited initial data has changed.
-- 5. Application routes must be integrated separately.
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

    IF EXISTS (SELECT 1 FROM public.staff_studio_access) THEN
        RAISE EXCEPTION
            'Migration stopped: staff_studio_access is not empty. Manual membership mapping is required.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.staff_permissions) THEN
        RAISE EXCEPTION
            'Migration stopped: staff_permissions is not empty. Manual scope mapping is required.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.staff_notification_grants) THEN
        RAISE EXCEPTION
            'Migration stopped: staff_notification_grants is not empty. Manual scope mapping is required.';
    END IF;
END;
$$;


-- ============================================================
-- 1. GLOBAL PLATFORM ROLES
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


-- Protect the platform owner role from ordinary application changes.
-- A database administrator with sufficient privileges can still
-- disable triggers; that is an infrastructure-level break-glass action.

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


-- ============================================================
-- 2. PERMISSION CATALOG
-- ============================================================

CREATE TABLE public.permission_catalog (
    permission_key text PRIMARY KEY,

    category text NOT NULL,

    display_name text NOT NULL,

    description text NULL,

    is_assignable boolean NOT NULL DEFAULT true,

    is_deprecated boolean NOT NULL DEFAULT false,

    is_sensitive boolean NOT NULL DEFAULT false,

    created_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),

    CONSTRAINT permission_catalog_key_length_check
        CHECK (char_length(permission_key) BETWEEN 3 AND 120),

    CONSTRAINT permission_catalog_name_length_check
        CHECK (char_length(display_name) BETWEEN 1 AND 160)
);

INSERT INTO public.permission_catalog (
    permission_key,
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
    'bookings',
    'Просмотр бронирований',
    'Просмотр бронирований назначенного клуба',
    true, false, false
),
(
    'bookings.create',
    'bookings',
    'Создание бронирований',
    'Создание бронирований с серверной проверкой ограничений',
    true, false, false
),
(
    'bookings.create_for_self',
    'bookings',
    'Создание бронирования для себя',
    'Создание собственного бронирования сотрудником',
    true, false, false
),
(
    'bookings.update',
    'bookings',
    'Изменение бронирований',
    'Изменение разрешённых параметров существующего бронирования',
    true, false, false
),
(
    'bookings.transfer',
    'bookings',
    'Перенос бронирований',
    'Перенос бронирований в рамках общих правил',
    true, false, false
),
(
    'bookings.change_table',
    'bookings',
    'Изменение стола',
    'Изменение назначенного стола',
    true, false, false
),
(
    'bookings.cancel',
    'bookings',
    'Отмена бронирований',
    'Отмена с обязательным соблюдением общих правил',
    true, false, false
),
(
    'bookings.history.view',
    'bookings',
    'История бронирований',
    'Просмотр истории изменений бронирований',
    true, false, false
),
(
    'bookings.internal_comments.view',
    'bookings',
    'Просмотр внутренних комментариев',
    'Просмотр комментариев, недоступных клиенту',
    true, false, true
),
(
    'bookings.internal_comments.manage',
    'bookings',
    'Управление внутренними комментариями',
    'Добавление и изменение внутренних комментариев',
    true, false, true
),

-- Clients
(
    'clients.list.view',
    'clients',
    'Список клиентов',
    'Просмотр списка клиентов назначенного клуба',
    true, false, true
),
(
    'clients.profile.view',
    'clients',
    'Карточки клиентов',
    'Просмотр разрешённых полей карточки клиента',
    true, false, true
),
(
    'clients.profile.edit',
    'clients',
    'Изменение данных клиента',
    'Изменение разрешённых полей профиля, кроме телефона',
    true, false, true
),
(
    'clients.bookings.view',
    'clients',
    'Бронирования клиента',
    'Просмотр истории бронирований клиента',
    true, false, true
),
(
    'clients.purchases.view',
    'clients',
    'Покупки клиента',
    'Просмотр истории покупок клиента без предоставления финансовых прав',
    true, false, true
),
(
    'clients.passes.view',
    'clients',
    'Абонементы клиента',
    'Просмотр остатка и истории занятий',
    true, false, true
),
(
    'clients.support.view',
    'clients',
    'Обращения клиента',
    'Просмотр обращений клиента',
    true, false, true
),
(
    'clients.local_block',
    'clients',
    'Локальная блокировка клиента',
    'Блокировка клиента в пределах назначенного клуба',
    true, false, true
),
(
    'clients.local_unblock',
    'clients',
    'Снятие локальной блокировки',
    'Снятие блокировки клиента в пределах назначенного клуба',
    true, false, true
),

-- Support
(
    'support.view',
    'support',
    'Просмотр обращений',
    'Просмотр обращений назначенных клубов',
    true, false, false
),
(
    'support.reply',
    'support',
    'Ответы на обращения',
    'Ответы клиентам',
    true, false, false
),
(
    'support.manage',
    'support',
    'Управление обращениями',
    'Изменение статуса, закрытие и передача обращений',
    true, false, false
),
(
    'support.create',
    'support',
    'Создание обращений',
    'Создание внутренних обращений',
    true, false, false
),
(
    'support.service_messages.send',
    'support',
    'Сервисные сообщения',
    'Отправка разрешённых сервисных сообщений клиентам',
    true, false, false
),

-- Schedule
(
    'schedule.view',
    'schedule',
    'Просмотр расписания',
    'Просмотр расписания клуба',
    true, false, false
),
(
    'schedule.manage',
    'schedule',
    'Управление расписанием',
    'Изменение расписания и технических перерывов',
    true, false, false
),

-- Equipment
(
    'equipment.view',
    'equipment',
    'Просмотр оборудования',
    'Просмотр состояния столов, контроллеров и дверей',
    true, false, false
),
(
    'equipment.unlock',
    'equipment',
    'Ручное открытие двери',
    'Ручная команда открытия двери с журналированием',
    true, false, true
),
(
    'equipment.requests.manage',
    'equipment',
    'Управление заявками оборудования',
    'Просмотр и закрытие технических заявок',
    true, false, false
),

-- Passes
(
    'passes.view',
    'passes',
    'Просмотр абонементов',
    'Просмотр абонементов и остатков',
    true, false, false
),
(
    'passes.sell',
    'passes',
    'Продажа абонементов',
    'Оформление продажи доступных абонементов',
    true, false, false
),
(
    'passes.transfer',
    'passes',
    'Перенос занятий',
    'Перенос занятий в рамках общих правил',
    true, false, false
),
(
    'passes.adjustment.request',
    'passes',
    'Запрос корректировки абонемента',
    'Запрос владельцу на начисление или восстановление занятия',
    true, false, false
),

-- Services
(
    'services.view',
    'services',
    'Просмотр услуг',
    'Просмотр дополнительных услуг клуба',
    true, false, false
),
(
    'services.sell',
    'services',
    'Продажа услуг',
    'Продажа и назначение доступных услуг',
    true, false, false
),

-- Discounts
(
    'discounts.apply',
    'discounts',
    'Применение промокодов',
    'Применение действующих промокодов',
    true, false, false
),

-- Notifications
(
    'notifications.view',
    'notifications',
    'Просмотр уведомлений',
    'Просмотр административных уведомлений',
    true, false, false
),
(
    'notifications.preferences.manage',
    'notifications',
    'Настройка уведомлений',
    'Настройка доступных каналов и предпочтений',
    true, false, false
),

-- Extensions
(
    'extensions.view',
    'extensions',
    'Просмотр продлений',
    'Просмотр предложений продления тренировок',
    true, false, false
),

-- Operational statistics
(
    'stats.operations.view',
    'statistics',
    'Операционная статистика',
    'Просмотр загрузки, бронирований и операционных показателей',
    true, false, false
),

-- Tasks
(
    'tasks.view',
    'tasks',
    'Просмотр задач',
    'Просмотр назначенных задач',
    true, false, false
),
(
    'tasks.update',
    'tasks',
    'Выполнение задач',
    'Изменение статуса задачи, добавление фото и комментариев',
    true, false, false
),

-- Limited financial visibility
(
    'payments.status.view',
    'payments',
    'Статус оплаты',
    'Просмотр только статуса: оплачено или не оплачено',
    true, false, false
),
(
    'refunds.request',
    'refunds',
    'Запрос возврата',
    'Создание запроса владельцу без самостоятельного оформления возврата',
    true, false, false
),

-- Legacy financial permissions: never assign to staff
(
    'payments.view',
    'legacy',
    'Старое финансовое разрешение',
    'Устаревшее разрешение. Не выдавать сотрудникам.',
    false, true, true
),
(
    'refunds.view',
    'legacy',
    'Старое разрешение просмотра возвратов',
    'Устаревшее разрешение. Не выдавать сотрудникам.',
    false, true, true
);


-- ============================================================
-- 3. EXTEND EXISTING CLUB MEMBERSHIP TABLE
-- Physical name is preserved for backward compatibility.
-- Logical role: studio_memberships.
-- ============================================================

ALTER TABLE public.staff_studio_access
    ADD COLUMN membership_type text NOT NULL DEFAULT 'staff',
    ADD COLUMN status text NOT NULL DEFAULT 'active',
    ADD COLUMN updated_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),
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


-- A club_owner membership must record an active super_owner
-- as the grantor. The application must derive granted_by from
-- the verified server-side session, not from client input.

CREATE OR REPLACE FUNCTION public.validate_club_owner_grantor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF NEW.membership_type = 'club_owner' THEN
        IF NEW.granted_by IS NULL
           OR NOT EXISTS (
               SELECT 1
                 FROM public.platform_roles pr
                WHERE pr.user_id = NEW.granted_by
                  AND pr.role_key = 'super_owner'
                  AND pr.revoked_at IS NULL
           )
        THEN
            RAISE EXCEPTION
                'Only an active super_owner may grant club_owner membership';
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER staff_studio_access_owner_grantor_trigger
BEFORE INSERT OR UPDATE OF membership_type, granted_by
ON public.staff_studio_access
FOR EACH ROW
EXECUTE FUNCTION public.validate_club_owner_grantor();


-- ============================================================
-- 4. BOOTSTRAP CURRENT OWNER
-- ============================================================

DO $$
DECLARE
    v_owner_id uuid;
    v_studio_id uuid;
BEGIN
    SELECT id
      INTO v_owner_id
      FROM public.users
     WHERE role = 'owner';

    SELECT id
      INTO v_studio_id
      FROM public.studios;

    IF v_owner_id IS NULL OR v_studio_id IS NULL THEN
        RAISE EXCEPTION
            'Cannot bootstrap super_owner: owner or studio not found';
    END IF;

    INSERT INTO public.platform_roles (
        user_id,
        role_key,
        granted_by,
        reason
    )
    VALUES (
        v_owner_id,
        'super_owner',
        NULL,
        'Initial PongLab platform owner bootstrap'
    );

    INSERT INTO public.staff_studio_access (
        user_id,
        studio_id,
        granted_by,
        membership_type,
        status,
        updated_at,
        revoked_at,
        revoked_by,
        reason
    )
    VALUES (
        v_owner_id,
        v_studio_id,
        v_owner_id,
        'club_owner',
        'active',
        clock_timestamp(),
        NULL,
        NULL,
        'Initial club owner membership bootstrap'
    );
END;
$$;


-- ============================================================
-- 5. ADD CLUB SCOPE TO STAFF PERMISSIONS
-- ============================================================

ALTER TABLE public.staff_permissions
    ADD COLUMN studio_id uuid;

ALTER TABLE public.staff_permissions
    ALTER COLUMN studio_id SET NOT NULL;

ALTER TABLE public.staff_permissions
    DROP CONSTRAINT staff_permissions_pkey;

ALTER TABLE public.staff_permissions
    DROP CONSTRAINT staff_permissions_key_check;

ALTER TABLE public.staff_permissions
    ADD CONSTRAINT staff_permissions_pkey
        PRIMARY KEY (user_id, studio_id, permission_key),

    ADD CONSTRAINT staff_permissions_membership_fkey
        FOREIGN KEY (user_id, studio_id)
        REFERENCES public.staff_studio_access(user_id, studio_id)
        ON DELETE CASCADE,

    ADD CONSTRAINT staff_permissions_catalog_fkey
        FOREIGN KEY (permission_key)
        REFERENCES public.permission_catalog(permission_key)
        ON DELETE RESTRICT;

CREATE INDEX staff_permissions_studio_user_idx
    ON public.staff_permissions(studio_id, user_id);


-- ============================================================
-- 6. ADD CLUB SCOPE TO STAFF NOTIFICATION GRANTS
-- ============================================================

ALTER TABLE public.staff_notification_grants
    ADD COLUMN studio_id uuid,
    ADD COLUMN is_mandatory boolean NOT NULL DEFAULT false,
    ADD COLUMN updated_at timestamptz NOT NULL
        DEFAULT clock_timestamp();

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
        ON DELETE CASCADE,

    ADD CONSTRAINT staff_notification_grants_mandatory_check
        CHECK (NOT is_mandatory OR enabled);

CREATE INDEX staff_notification_grants_studio_user_idx
    ON public.staff_notification_grants(studio_id, user_id);


-- ============================================================
-- 7. CLEAN UP RIGHTS WHEN MEMBERSHIP IS REVOKED
-- ============================================================

CREATE OR REPLACE FUNCTION public.cleanup_revoked_staff_membership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF NEW.status = 'revoked'
       AND OLD.status <> 'revoked'
    THEN
        DELETE FROM public.staff_permissions
         WHERE user_id = NEW.user_id
           AND studio_id = NEW.studio_id;

        DELETE FROM public.staff_notification_grants
         WHERE user_id = NEW.user_id
           AND studio_id = NEW.studio_id;
    END IF;

    IF NEW.membership_type <> OLD.membership_type THEN
        DELETE FROM public.staff_permissions
         WHERE user_id = NEW.user_id
           AND studio_id = NEW.studio_id;

        DELETE FROM public.staff_notification_grants
         WHERE user_id = NEW.user_id
           AND studio_id = NEW.studio_id;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER staff_studio_access_cleanup_trigger
AFTER UPDATE OF status, membership_type
ON public.staff_studio_access
FOR EACH ROW
EXECUTE FUNCTION public.cleanup_revoked_staff_membership();


-- ============================================================
-- 8. EDITABLE PERMISSION TEMPLATES
-- studio_id IS NULL = global template.
-- studio_id IS NOT NULL = club template.
-- ============================================================

CREATE TABLE public.staff_permission_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    studio_id uuid NULL
        REFERENCES public.studios(id)
        ON DELETE CASCADE,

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
        CHECK (char_length(template_key) BETWEEN 1 AND 80),

    CONSTRAINT staff_permission_templates_title_check
        CHECK (char_length(title) BETWEEN 1 AND 120),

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

    permission_key text NOT NULL
        REFERENCES public.permission_catalog(permission_key)
        ON DELETE RESTRICT,

    created_at timestamptz NOT NULL
        DEFAULT clock_timestamp(),

    PRIMARY KEY (template_id, permission_key)
);

CREATE INDEX staff_permission_template_items_permission_idx
    ON public.staff_permission_template_items(permission_key);


-- Templates must not contain deprecated or non-assignable rights.

CREATE OR REPLACE FUNCTION public.validate_staff_template_permission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_assignable boolean;
    v_deprecated boolean;
BEGIN
    SELECT pc.is_assignable, pc.is_deprecated
      INTO v_assignable, v_deprecated
      FROM public.permission_catalog pc
     WHERE pc.permission_key = NEW.permission_key;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Unknown permission key: %',
            NEW.permission_key;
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
BEFORE INSERT OR UPDATE OF permission_key
ON public.staff_permission_template_items
FOR EACH ROW
EXECUTE FUNCTION public.validate_staff_template_permission();


-- ============================================================
-- 9. CENTRAL AUTHORIZATION HELPERS
-- These functions are not yet wired into application routes.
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
        AND (
            -- Global platform owner.
            public.is_platform_super_owner(p_user_id)

            OR

            -- Club owner has all permissions inside own club.
            EXISTS (
                SELECT 1
                  FROM public.staff_studio_access msa
                 WHERE msa.user_id = p_user_id
                   AND msa.studio_id = p_studio_id
                   AND msa.membership_type = 'club_owner'
                   AND msa.status = 'active'
            )

            OR

            -- Staff requires an explicit active permission.
            EXISTS (
                SELECT 1
                  FROM public.staff_studio_access msa
                  JOIN public.staff_permissions sp
                    ON sp.user_id = msa.user_id
                   AND sp.studio_id = msa.studio_id
                  JOIN public.permission_catalog pc
                    ON pc.permission_key = sp.permission_key
                 WHERE msa.user_id = p_user_id
                   AND msa.studio_id = p_studio_id
                   AND msa.membership_type = 'staff'
                   AND msa.status = 'active'
                   AND sp.permission_key = p_permission_key
                   AND pc.is_assignable = true
                   AND pc.is_deprecated = false
            )
        );
$function$;


-- ============================================================
-- 10. RLS AND PRIVILEGES
-- No direct access for anon/authenticated.
-- Server-side service_role remains the application access path.
-- ============================================================

ALTER TABLE public.platform_roles
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.permission_catalog
    ENABLE ROW LEVEL SECURITY;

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


REVOKE ALL ON TABLE public.platform_roles
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.permission_catalog
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.staff_permission_templates
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.staff_permission_template_items
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.staff_studio_access
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.staff_permissions
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.staff_notification_grants
    FROM PUBLIC, anon, authenticated;


-- The super_owner role can be inserted during bootstrap,
-- but cannot be updated or deleted by service_role.

GRANT SELECT, INSERT
    ON TABLE public.platform_roles
    TO service_role;

GRANT SELECT
    ON TABLE public.permission_catalog
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.staff_permission_templates
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.staff_permission_template_items
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.staff_studio_access
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.staff_permissions
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.staff_notification_grants
    TO service_role;


-- Trigger and helper functions: server-side only.

REVOKE ALL ON FUNCTION
    public.protect_platform_super_owner_role()
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.validate_club_owner_grantor()
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.cleanup_revoked_staff_membership()
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.validate_staff_template_permission()
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.is_platform_super_owner(uuid)
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.has_studio_membership(uuid, uuid)
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.has_studio_permission(uuid, uuid, text)
    FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION
    public.is_platform_super_owner(uuid)
    TO service_role;

GRANT EXECUTE ON FUNCTION
    public.has_studio_membership(uuid, uuid)
    TO service_role;

GRANT EXECUTE ON FUNCTION
    public.has_studio_permission(uuid, uuid, text)
    TO service_role;


-- ============================================================
-- 11. COMMENTS
-- ============================================================

COMMENT ON TABLE public.platform_roles IS
    'Global platform roles. The active super_owner role is protected from ordinary UPDATE and DELETE operations.';

COMMENT ON TABLE public.permission_catalog IS
    'Central catalog of staff permissions. Deprecated and non-assignable permissions cannot be added to templates.';

COMMENT ON TABLE public.staff_studio_access IS
    'Club membership records. Physical table name retained for backward compatibility; membership_type distinguishes club_owner and staff.';

COMMENT ON TABLE public.staff_permissions IS
    'Explicit staff permissions scoped to a single club. Club owners receive all club permissions through authorization helpers.';

COMMENT ON TABLE public.staff_notification_grants IS
    'Staff notification grants scoped to a single club and channel.';

COMMENT ON TABLE public.staff_permission_templates IS
    'Editable global or club-specific staff permission templates.';

COMMENT ON TABLE public.staff_permission_template_items IS
    'Permissions included in staff templates. Deprecated and non-assignable permissions are rejected.';

COMMENT ON FUNCTION public.is_platform_super_owner(uuid) IS
    'Returns whether the user has the active global super_owner role.';

COMMENT ON FUNCTION public.has_studio_membership(uuid, uuid) IS
    'Returns whether the user has active membership in a club or is the global super_owner.';

COMMENT ON FUNCTION public.has_studio_permission(uuid, uuid, text) IS
    'Checks global owner, club owner, or explicit active staff permission for a club. Not yet wired into application routes.';

-- ============================================================
-- END OF MIGRATION
-- ============================================================
