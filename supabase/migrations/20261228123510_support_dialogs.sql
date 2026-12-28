create function public.support_link(ch text,u bigint,c bigint) returns uuid language sql stable set search_path='' as $$
 select user_id from public.telegram_accounts where ch='telegram' and telegram_user_id=u and private_chat_id=c and unlinked_at is null
 union all select user_id from public.max_accounts where ch='max' and max_user_id=u and chat_id=c and unlinked_at is null
$$;
revoke all on function public.support_link(text,bigint,bigint) from public,anon,authenticated;
grant execute on function public.support_link(text,bigint,bigint) to service_role;



ALTER TABLE public.support_tickets
  ALTER COLUMN user_id DROP NOT NULL,
  ADD COLUMN studio_id uuid REFERENCES public.studios(id) ON DELETE RESTRICT,
  ADD COLUMN source_user_id bigint,
  ADD COLUMN source_chat_id bigint,
  ADD COLUMN source_display_name text;

ALTER TABLE public.support_tickets DROP CONSTRAINT support_tickets_source_check;
ALTER TABLE public.support_tickets ADD CONSTRAINT support_tickets_source_check
  CHECK (source IN ('telegram', 'max', 'web'));
ALTER TABLE public.support_ticket_messages DROP CONSTRAINT support_ticket_messages_source_check;
ALTER TABLE public.support_ticket_messages ADD CONSTRAINT support_ticket_messages_source_check
  CHECK (source IN ('telegram', 'max', 'admin_panel', 'system', 'web'));

ALTER TABLE public.support_ticket_messages
  ADD COLUMN external_message_id text,
  ADD COLUMN external_chat_id bigint;

CREATE UNIQUE INDEX support_incoming_message_unique
  ON public.support_ticket_messages (source, external_chat_id, external_message_id)
  WHERE source IN ('telegram', 'max') AND external_message_id IS NOT NULL AND external_chat_id IS NOT NULL;

CREATE INDEX support_tickets_external_contact_idx
  ON public.support_tickets (source, source_user_id, status, updated_at DESC)
  WHERE source IN ('telegram', 'max');

CREATE OR REPLACE FUNCTION public.support_receive_text(
  p_source text,
  p_user_id bigint,
  p_chat_id bigint,
  p_external_message_id text,
  p_content text,
  p_display_name text DEFAULT NULL, p_group bigint DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  first_contact boolean := false;
  v_account_id uuid;
  v_ticket_id uuid;
  v_message_id uuid;
BEGIN
  IF p_source NOT IN ('telegram', 'max') OR p_source IS NULL
     OR p_user_id IS NULL OR p_user_id <= 0
     OR p_chat_id IS NULL OR p_chat_id <= 0
     OR p_external_message_id IS NULL OR length(p_external_message_id) NOT BETWEEN 1 AND 256
     OR p_content IS NULL OR length(btrim(p_content)) NOT BETWEEN 1 AND 4000
     OR (p_display_name IS NOT NULL AND length(p_display_name) > 256)
  THEN RAISE EXCEPTION 'invalid support message' USING ERRCODE = '22023'; END IF;

  -- Serialize messages for this messenger account, including duplicate delivery.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_source || ':' || p_user_id::text, 0));

  SELECT m.id, m.ticket_id INTO v_message_id, v_ticket_id
  FROM public.support_ticket_messages m
  WHERE m.source = p_source AND m.external_chat_id = p_chat_id AND m.external_message_id = p_external_message_id;
  IF FOUND THEN RETURN jsonb_build_object('ticket_id', v_ticket_id, 'message_id', v_message_id, 'duplicate', true); END IF;

  IF p_source = 'telegram' THEN
    SELECT a.user_id INTO v_account_id FROM public.telegram_accounts a
    WHERE a.telegram_user_id = p_user_id AND a.private_chat_id = p_chat_id AND a.unlinked_at IS NULL;
  ELSE
    SELECT a.user_id INTO v_account_id FROM public.max_accounts a
    WHERE a.max_user_id = p_user_id AND a.chat_id = p_chat_id AND a.unlinked_at IS NULL;
  END IF;

  SELECT t.id INTO v_ticket_id FROM public.support_tickets t
  WHERE t.source = p_source AND t.source_user_id = p_user_id AND t.source_chat_id = p_chat_id
    AND t.status IN ('new', 'in_progress', 'waiting_customer')
    AND (t.user_id IS NULL OR t.user_id = v_account_id)
  ORDER BY t.created_at DESC LIMIT 1 FOR UPDATE;

  IF v_ticket_id IS NULL THEN
    first_contact := true;
    INSERT INTO public.support_tickets (user_id, topic, source, source_user_id, source_chat_id, source_display_name)
    VALUES (v_account_id, 'other', p_source, p_user_id, p_chat_id, nullif(btrim(p_display_name), ''))
    RETURNING id INTO v_ticket_id;
  ELSE
    UPDATE public.support_tickets SET
      user_id = coalesce(user_id, v_account_id),
      status = CASE WHEN status = 'waiting_customer' THEN 'in_progress' ELSE status END,
      last_message_at = clock_timestamp(), updated_at = clock_timestamp()
    WHERE id = v_ticket_id;
  END IF;

  INSERT INTO public.support_ticket_messages (ticket_id, sender_type, sender_user_id, source, content, external_chat_id, external_message_id)
  VALUES (v_ticket_id, 'customer', v_account_id, p_source, btrim(p_content), p_chat_id, p_external_message_id)
  RETURNING id INTO v_message_id;
  IF first_contact THEN
    INSERT INTO public.messaging_outbox(channel,recipient_chat_id,payload,idempotency_key)
    SELECT p_source,case when p_source='max' then p_user_id else p_chat_id end,
       jsonb_build_object('text','Обращение №'||ticket_number||' принято. Ответим в этом чате. Если вопрос о конкретном клубе, напишите его адрес.'),
       'support-ack:'||id FROM public.support_tickets WHERE id=v_ticket_id;
  END IF;
  IF p_group < 0 THEN
    INSERT INTO public.messaging_outbox(channel,recipient_chat_id,payload,idempotency_key)
    SELECT 'telegram',p_group,jsonb_build_object('text','Обращение №'||ticket_number||' · '||
      CASE WHEN source='telegram' THEN 'Telegram' ELSE 'MAX' END||' · '||
      CASE WHEN user_id IS NULL THEN 'Гость' ELSE 'Клиент' END,
      'reply_markup',jsonb_build_object('inline_keyboard',jsonb_build_array(jsonb_build_array(jsonb_build_object('text','Открыть обращение','url','https://ponglab.ru/admin/support?id='||id))))),
      'support-alert:'||v_message_id FROM public.support_tickets WHERE id=v_ticket_id;
  END IF;
  RETURN jsonb_build_object('ticket_id', v_ticket_id, 'message_id', v_message_id, 'duplicate', false);
END;
$$;

REVOKE ALL ON FUNCTION public.support_receive_text(text,bigint,bigint,text,text,text,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_receive_text(text,bigint,bigint,text,text,text,bigint) TO service_role;

CREATE UNIQUE INDEX support_staff_request_unique
  ON public.support_ticket_messages ((metadata->>'request_id'))
  WHERE sender_type = 'staff' AND metadata ? 'request_id';

-- The API must authenticate the actor before calling this service-role-only RPC.
CREATE OR REPLACE FUNCTION public.support_send_reply(
  p_ticket_id uuid,
  p_actor_id uuid,
  p_request_id uuid,
  p_content text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_ticket public.support_tickets%ROWTYPE;
  v_existing public.support_ticket_messages%ROWTYPE;
  v_message_id uuid;
  v_recipient bigint;
BEGIN
  IF p_ticket_id IS NULL OR p_actor_id IS NULL OR p_request_id IS NULL
     OR p_content IS NULL OR length(btrim(p_content)) NOT BETWEEN 1 AND 4000
  THEN RAISE EXCEPTION 'invalid reply' USING ERRCODE = '22023'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('support-reply:' || p_request_id::text, 0));
  SELECT * INTO v_ticket FROM public.support_tickets WHERE id = p_ticket_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ticket not found' USING ERRCODE = 'P0002'; END IF;
  IF public.is_platform_super_owner(p_actor_id) IS NOT TRUE
     AND (v_ticket.studio_id IS NULL OR public.has_studio_permission(p_actor_id,v_ticket.studio_id,'support.view') IS NOT TRUE OR public.has_studio_permission(p_actor_id,v_ticket.studio_id,'support.reply') IS NOT TRUE)
  THEN RAISE EXCEPTION 'not authorized' USING ERRCODE = '42501'; END IF;

  SELECT * INTO v_existing FROM public.support_ticket_messages
   WHERE sender_type = 'staff' AND metadata->>'request_id' = p_request_id::text;
  IF FOUND THEN
    IF v_existing.ticket_id <> p_ticket_id OR v_existing.sender_user_id IS DISTINCT FROM p_actor_id
       OR v_existing.content <> btrim(p_content)
    THEN RAISE EXCEPTION 'request id already used' USING ERRCODE = '22023'; END IF;
    RETURN jsonb_build_object('message_id', v_existing.id, 'duplicate', true);
  END IF;

  IF v_ticket.status IN ('resolved', 'closed') OR v_ticket.source NOT IN ('telegram', 'max')
  THEN RAISE EXCEPTION 'ticket cannot receive reply' USING ERRCODE = '22023'; END IF;
  IF v_ticket.user_id IS NOT NULL AND v_ticket.user_id IS DISTINCT FROM public.support_link(v_ticket.source,v_ticket.source_user_id,v_ticket.source_chat_id)
  THEN RAISE EXCEPTION 'link changed' USING ERRCODE='22023'; END IF;
  v_recipient := CASE WHEN v_ticket.source = 'max' THEN v_ticket.source_user_id ELSE v_ticket.source_chat_id END;
  IF v_recipient IS NULL OR v_recipient <= 0
  THEN RAISE EXCEPTION 'recipient missing' USING ERRCODE = '22023'; END IF;

  INSERT INTO public.support_ticket_messages(ticket_id, sender_type, sender_user_id, source, content, metadata)
    VALUES (p_ticket_id, 'staff', p_actor_id, 'admin_panel', btrim(p_content), jsonb_build_object('request_id', p_request_id))
    RETURNING id INTO v_message_id;
  INSERT INTO public.messaging_outbox(channel, recipient_chat_id, payload, idempotency_key)
    VALUES (v_ticket.source, v_recipient, jsonb_build_object('text', btrim(p_content)), 'support-reply:' || v_message_id::text);
  UPDATE public.support_tickets SET status = 'waiting_customer', last_message_at = clock_timestamp(), updated_at = clock_timestamp()
    WHERE id = p_ticket_id;
  RETURN jsonb_build_object('message_id', v_message_id, 'duplicate', false);
END;
$$;
REVOKE ALL ON FUNCTION public.support_send_reply(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_send_reply(uuid,uuid,uuid,text) TO service_role;
create function public.support_panel(actor uuid, cmd text, target uuid, val text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 boss boolean := public.is_platform_super_owner(actor) is true;
 t public.support_tickets%rowtype;
 result jsonb;
begin
 if cmd='list' then
 select jsonb_build_object('boss',boss,'clubs',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name)),'[]') from public.studios where is_active and (boss or public.has_studio_permission(actor,id,'support.view'))),
 'tickets',coalesce(jsonb_agg(row_to_json(q) order by q.last_message_at desc),'[]')) into result from (
 select id,ticket_number,source,source_display_name,studio_id,status,last_message_at,topic,
 public.support_link(source,source_user_id,source_chat_id) is null as guest,assigned_to=actor as mine,assigned_to is not null as taken,
 boss or public.has_studio_permission(actor,studio_id,'support.manage') as manage,
 boss or public.has_studio_permission(actor,studio_id,'support.reply') as reply,
 (select left(content,110) from public.support_ticket_messages m where m.ticket_id=x.id and m.sender_type='customer' order by created_at desc limit 1) as preview
 from public.support_tickets x where source in ('max','telegram') and (boss or public.has_studio_permission(actor,studio_id,'support.view'))) q;
 return result;
 end if;
 select * into t from public.support_tickets where id=target and source in ('max','telegram') for update;
 if not found or not boss and public.has_studio_permission(actor,t.studio_id,'support.view') is not true then raise insufficient_privilege; end if;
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
end;$$;
revoke all on function public.support_panel(uuid,text,uuid,text) from public,anon,authenticated;
grant execute on function public.support_panel(uuid,text,uuid,text) to service_role;
