alter table public.support_tickets
 add column deleted_at timestamptz,
 add column deleted_by uuid references public.users(id) on delete set null,
 add constraint support_trash_closed check (deleted_at is null or status='closed');

CREATE OR REPLACE FUNCTION public.support_panel(actor uuid, cmd text, target uuid, val text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 boss boolean := public.is_platform_super_owner(actor) is true;
 t public.support_tickets%rowtype;
 result jsonb;
 can_remove boolean;
 trash boolean := coalesce(val='trash',false);
begin
 if cmd='list' then
 select jsonb_build_object('boss',boss,'can_remove',boss or exists(select from public.staff_studio_access where user_id=actor and membership_type='club_owner' and status='active'),'clubs',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name)),'[]') from public.studios where is_active and (boss or public.has_studio_permission(actor,id,'support.view'))),
 'tickets',coalesce(jsonb_agg(row_to_json(q) order by q.last_message_at desc),'[]')) into result from (
 select id,ticket_number,deleted_at,updated_at::text as revision,
 boss or exists(select from public.staff_studio_access a where a.user_id=actor and a.studio_id=x.studio_id and a.membership_type='club_owner' and a.status='active') as can_remove,source,source_display_name,studio_id,status,last_message_at,topic,
 public.support_link(source,source_user_id,source_chat_id) is null as guest,assigned_to=actor as mine,assigned_to is not null as taken,
 boss or public.has_studio_permission(actor,studio_id,'support.manage') as manage,
 boss or public.has_studio_permission(actor,studio_id,'support.reply') as reply,
 (select left(content,110) from public.support_ticket_messages m where m.ticket_id=x.id and m.sender_type='customer' order by created_at desc limit 1) as preview
 from public.support_tickets x where (x.deleted_at is not null)=trash and
 (not trash or boss or exists(select from public.staff_studio_access a where a.user_id=actor and a.studio_id=x.studio_id and a.membership_type='club_owner' and a.status='active'))
 and source in ('max','telegram') and (boss or public.has_studio_permission(actor,studio_id,'support.view'))) q;
 return result;
 end if;
 select * into t from public.support_tickets where id=target and source in ('max','telegram') for update;
 if not found or not boss and public.has_studio_permission(actor,t.studio_id,'support.view') is not true then raise insufficient_privilege; end if;
 can_remove := boss or exists(select from public.staff_studio_access a where a.user_id=actor and a.studio_id=t.studio_id and a.membership_type='club_owner' and a.status='active');
 if cmd in ('remove','restore') then
   if not can_remove then raise insufficient_privilege; end if;
   if val is distinct from t.updated_at::text or (cmd='remove')<>(t.deleted_at is null) then raise invalid_parameter_value; end if;
   update public.support_tickets set
     deleted_at=case when cmd='remove' then clock_timestamp() end,
     deleted_by=case when cmd='remove' then actor end,
     status='closed',closed_at=coalesce(closed_at,clock_timestamp()),updated_at=clock_timestamp()
   where id=target;
   insert into public.support_ticket_messages(ticket_id,sender_type,sender_user_id,source,content,metadata)
   values(target,'system',actor,'admin_panel',case when cmd='remove' then 'Перемещено в корзину' else 'Восстановлено из корзины' end,jsonb_build_object('internal',true,'action',cmd));
   return jsonb_build_object('ok',true);
 end if;
 if t.deleted_at is not null and (not can_remove or cmd is distinct from 'history') then raise insufficient_privilege; end if;
 if cmd='history' then
 select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'sender',m.sender_type,'body',m.content,'at',m.created_at,'delivery',o.status) order by m.created_at,m.id),'[]') into result
 from public.support_ticket_messages m left join public.messaging_outbox o on o.idempotency_key='support-reply:'||m.id where m.ticket_id=target;
 return result;
 end if;
 if not boss and public.has_studio_permission(actor,t.studio_id,'support.manage') is not true then raise insufficient_privilege; end if;
 if cmd='route' and boss and exists(select from public.studios where id::text=val and is_active) then
 update public.support_tickets set studio_id=val::uuid,assigned_to=null where id=target;
 elsif cmd='take' and (t.assigned_to is null or boss or t.assigned_to=actor) then
 update public.support_tickets set assigned_to=actor,status='in_progress',closed_at=null where id=target;
 elsif cmd='status' and val in ('new','in_progress','waiting_customer','resolved','closed') then
 update public.support_tickets set status=val,closed_at=case when val='closed' then now() end where id=target;
 elsif cmd='topic' and val in ('booking','payment','access','technical','other') then
 update public.support_tickets set topic=val where id=target;
 elsif cmd='note' and length(trim(val)) between 1 and 4000 then
 insert into public.support_ticket_messages(ticket_id,sender_type,sender_user_id,source,content,metadata) values(target,'system',actor,'admin_panel',val,'{"internal":true}');
 else raise invalid_parameter_value; end if;
 update public.support_tickets set updated_at=clock_timestamp() where id=target;
 return jsonb_build_object('ok',true);
end;$function$
;

CREATE OR REPLACE FUNCTION public.claim_messaging_outbox_for_channel(p_channel text, p_limit integer DEFAULT 20)
 RETURNS TABLE(id uuid, recipient_chat_id bigint, payload jsonb, attempts integer, lock_token uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_limit integer := GREATEST(
        1,
        LEAST(COALESCE(p_limit, 20), 50)
    );
BEGIN
    IF p_channel IS NULL
       OR p_channel NOT IN ('telegram', 'max') THEN
        RAISE EXCEPTION 'Unsupported messaging channel';
    END IF;

    -- Recover only messages belonging to this channel.
    UPDATE public.messaging_outbox
    SET
        status = 'pending',
        locked_at = NULL,
        lock_token = NULL,
        next_attempt_at = clock_timestamp(),
        updated_at = clock_timestamp()
    WHERE channel = p_channel
      AND status = 'processing'
      AND locked_at < clock_timestamp() - case when idempotency_key like 'support-%' then interval '60 seconds' else interval '5 minutes' end;

    RETURN QUERY
    WITH ranked_candidates AS (
        SELECT
            o.id,
            o.recipient_chat_id,
            o.next_attempt_at,
            o.created_at,
            CASE
                WHEN p_channel = 'max' THEN
                    row_number() OVER (
                        PARTITION BY o.recipient_chat_id
                        ORDER BY
                            o.next_attempt_at,
                            o.created_at,
                            o.id
                    )
                ELSE 1
            END AS recipient_rank
        FROM public.messaging_outbox AS o
        WHERE o.channel = p_channel
          AND o.status = 'pending'
          AND o.next_attempt_at <= clock_timestamp()
    ),
    candidates AS (
        SELECT o.id
        FROM public.messaging_outbox AS o
        JOIN ranked_candidates AS rc
          ON rc.id = o.id
        WHERE rc.recipient_rank = 1 AND o.status='pending' AND o.next_attempt_at<=clock_timestamp()
        ORDER BY
            o.next_attempt_at,
            o.created_at,
            o.id
        LIMIT v_limit
        FOR UPDATE OF o SKIP LOCKED
    ),
    claimed AS (
        UPDATE public.messaging_outbox AS o
        SET
            status = 'processing',
            attempts = o.attempts + 1,
            locked_at = clock_timestamp(),
            lock_token = gen_random_uuid(),
            updated_at = clock_timestamp()
        FROM candidates AS c
        WHERE o.id = c.id
        RETURNING
            o.id,
            o.recipient_chat_id,
            o.payload,
            o.attempts,
            o.lock_token
    )
    SELECT
        c.id,
        c.recipient_chat_id,
        c.payload,
        c.attempts,
        c.lock_token
    FROM claimed AS c;
END;
$function$
;
