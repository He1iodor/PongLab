
create or replace function public.create_max_miniapp_session(
  p_max_user_id bigint,
  p_session_token_hash text
)
returns table(user_id uuid, session_expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_session_expires_at timestamptz;
begin
  if p_max_user_id is null or p_max_user_id <= 0 then
    raise exception 'Invalid MAX user ID';
  end if;

  if p_session_token_hash is null
     or p_session_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid session token hash';
  end if;

  select ma.user_id
    into v_user_id
  from public.max_accounts as ma
  where ma.max_user_id = p_max_user_id
    and ma.chat_id is not null
    and ma.unlinked_at is null
  for update;

  if not found then
    raise exception 'Active MAX account not found';
  end if;

  v_session_expires_at := v_now + interval '30 days';

  insert into public.user_sessions (
    user_id,
    token_hash,
    expires_at
  )
  values (
    v_user_id,
    p_session_token_hash,
    v_session_expires_at
  );

  return query
  select v_user_id, v_session_expires_at;
end;
$function$;

revoke all on function public.create_max_miniapp_session(bigint, text) from public;
revoke all on function public.create_max_miniapp_session(bigint, text) from anon;
revoke all on function public.create_max_miniapp_session(bigint, text) from authenticated;
grant execute on function public.create_max_miniapp_session(bigint, text) to service_role;
