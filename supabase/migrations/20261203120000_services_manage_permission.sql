
-- ============================================================
-- PongLab
-- Migration: add full service management permission
--
-- Requires:
-- 20261203085822_platform_roles_and_club_permissions.sql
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
VALUES (
    'services.manage',
    'club',
    'services',
    'Полное управление услугами',
    'Изменение названия, описания, цены, способа списания и правил доступности дополнительных услуг клуба',
    true,
    false,
    true
)
ON CONFLICT (permission_key)
DO UPDATE SET
    scope_type = EXCLUDED.scope_type,
    category = EXCLUDED.category,
    display_name = EXCLUDED.display_name,
    description = EXCLUDED.description,
    is_assignable = EXCLUDED.is_assignable,
    is_deprecated = EXCLUDED.is_deprecated,
    is_sensitive = EXCLUDED.is_sensitive;

-- END OF MIGRATION
