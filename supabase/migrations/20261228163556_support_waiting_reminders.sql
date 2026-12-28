-- One waiting period starts with the first customer message after a staff reply.
create function public.support_wait(p_ticket uuid)
returns table(first_id uuid, wait_minutes int, overdue boolean)
language sql stable set search_path='' as $$
 select c.id, greatest(0,floor(extract(epoch from (now()-c.created_at))/60)::int),
        c.created_at <= now()-interval '15 minutes'
 from public.support_ticket_messages c
 where c.ticket_id=p_ticket and c.sender_type='customer'
 and c.created_at > coalesce((
   select r.created_at from public.support_ticket_messages r
   where r.ticket_id=p_ticket and r.sender_type='staff'
   and not exists(select 1 from public.messaging_outbox o where o.idempotency_key='support-reply:'||r.id and o.status='dead')
   order by r.created_at desc limit 1
 ),'-infinity'::timestamptz)
 order by c.created_at,c.id limit 1
$$;
revoke all on function public.support_wait(uuid) from public,anon,authenticated;
grant execute on function public.support_wait(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.support_panel(actor uuid, cmd text, target uuid, val text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 boss boolean := public.is_platform_super_owner(actor) is true;
 t public.support_tickets%rowtype;
 result jsonb;
 ids uuid[];
 stamp text;
 can_remove boolean;
 trash boolean := coalesce(val='trash',false);
begin
 if cmd='list' then
 select jsonb_build_object('boss',boss,'can_remove',boss or exists(select from public.staff_studio_access where user_id=actor and membership_type='club_owner' and status='active'),'clubs',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name)),'[]') from public.studios where is_active and (boss or public.has_studio_permission(actor,id,'support.view'))),
 'tickets',coalesce(jsonb_agg(row_to_json(q) order by q.last_message_at desc),'[]')) into result from (
 select id,ticket_number,deleted_at,w.wait_minutes,w.overdue,
 deleted_at + interval '720 hours' as expires_at,
 ceil(extract(epoch from (deleted_at + interval '720 hours' - now()))/86400)::int as days_left,updated_at::text as revision,
 boss or exists(select from public.staff_studio_access a where a.user_id=actor and a.studio_id=x.studio_id and a.membership_type='club_owner' and a.status='active') as can_remove,source,source_display_name,studio_id,status,last_message_at,topic,
 public.support_link(source,source_user_id,source_chat_id) is null as guest,assigned_to=actor as mine,assigned_to is not null as taken,
 boss or public.has_studio_permission(actor,studio_id,'support.manage') as manage,
 boss or public.has_studio_permission(actor,studio_id,'support.reply') as reply,
 (select left(content,110) from public.support_ticket_messages m where m.ticket_id=x.id and m.sender_type='customer' order by created_at desc limit 1) as preview
 from public.support_tickets x
 left join lateral public.support_wait(x.id) w on x.deleted_at is null and x.status not in ('resolved','closed')
 where (x.deleted_at is not null)=trash and
 (not trash or boss or exists(select from public.staff_studio_access a where a.user_id=actor and a.studio_id=x.studio_id and a.membership_type='club_owner' and a.status='active'))
 and source in ('max','telegram') and (boss or public.has_studio_permission(actor,studio_id,'support.view'))) q;
 if trash and boss then
   select md5(string_agg((v->>'id')||':'||(v->>'revision'),',' order by v->>'id')) into stamp from jsonb_array_elements(result->'tickets') v;
   result:=result||jsonb_build_object('snapshot',stamp);
 end if;
 return result;
 end if;
 if cmd='empty_trash' then
   if not boss then raise insufficient_privilege; end if;
   select array_agg(id),md5(string_agg(id::text||':'||updated_at::text,',' order by id::text))
   into ids,stamp from (select id,updated_at from public.support_tickets where deleted_at is not null and source in ('max','telegram') order by id for update) locked;
   if stamp is null or val is distinct from stamp or (target=any(ids)) is not true then raise invalid_parameter_value; end if;
   delete from public.support_tickets where id=any(ids) and deleted_at is not null;
   return jsonb_build_object('ok',true,'removed',cardinality(ids));
 end if;
 select * into t from public.support_tickets where id=target and source in ('max','telegram') for update;
 if not found or not boss and public.has_studio_permission(actor,t.studio_id,'support.view') is not true then raise insufficient_privilege; end if;
 can_remove := boss or exists(select from public.staff_studio_access a where a.user_id=actor and a.studio_id=t.studio_id and a.membership_type='club_owner' and a.status='active');
 if cmd='purge' then
    if not boss then raise insufficient_privilege; end if;
    if t.deleted_at is null or val is distinct from t.updated_at::text then raise invalid_parameter_value; end if;
    delete from public.support_tickets where id=t.id and deleted_at is not null;
    return jsonb_build_object('ok',true);
 end if;
 if cmd='restore' and t.deleted_at + interval '720 hours' <= clock_timestamp() then raise invalid_parameter_value; end if;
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

CREATE OR REPLACE FUNCTION public.support_purge_copies()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 delete from public.messaging_outbox where idempotency_key='support-ack:'||old.id;
 delete from public.messaging_outbox o using public.support_ticket_messages m
 where m.ticket_id=old.id and o.idempotency_key in ('support-alert:'||m.id,'support-reply:'||m.id,'support-reminder:'||m.id);
 return old;
end;$function$
;

create function public.support_remind_due() returns integer
language plpgsql set search_path='' as $$
declare n int;
begin
 -- Serialize with replies, status changes and removal. Skip busy tickets until next minute.
 with due as materialized (
  select t.id,t.ticket_number,t.source,w.first_id,w.wait_minutes
  from public.support_tickets t cross join lateral public.support_wait(t.id) w
  where t.source in ('telegram','max') and t.deleted_at is null
    and t.status not in ('closed','resolved') and w.overdue
    and not exists(select 1 from public.messaging_outbox o where o.idempotency_key='support-reminder:'||w.first_id)
  for update of t skip locked
 )
 insert into public.messaging_outbox(channel,recipient_chat_id,payload,idempotency_key)
 select 'telegram',a.recipient_chat_id,jsonb_build_object(
   'text','⏳ Обращение №'||d.ticket_number||' · '||case when d.source='max' then 'MAX' else 'Telegram' end||
   ' · без ответа '||d.wait_minutes||' мин.',
   'reply_markup',a.payload->'reply_markup'),
   'support-reminder:'||d.first_id
 from due d join lateral (
   select o.recipient_chat_id,o.payload from public.support_ticket_messages m
   join public.messaging_outbox o on o.idempotency_key='support-alert:'||m.id
   where m.ticket_id=d.id and m.sender_type='customer' and o.channel='telegram' and o.recipient_chat_id<0
   order by m.created_at desc limit 1
 ) a on true
 on conflict (idempotency_key) do nothing;
 get diagnostics n = row_count;
 return n;
end;
$$;
revoke all on function public.support_remind_due() from public,anon,authenticated,service_role;

-- Cancel unsent reminders immediately on reply, closure or removal.
create function public.support_cancel_reminder() returns trigger
language plpgsql set search_path='' as $$
begin
 delete from public.messaging_outbox o using public.support_ticket_messages m
 where m.ticket_id=new.id and o.idempotency_key='support-reminder:'||m.id and o.status='pending'
 and (new.deleted_at is not null or new.status in ('closed','resolved')
      or not exists(select 1 from public.support_wait(new.id) w where w.first_id=m.id));
 return new;
end;
$$;
revoke all on function public.support_cancel_reminder() from public,anon,authenticated;
create trigger support_cancel_reminder after update of status,deleted_at on public.support_tickets
 for each row execute function public.support_cancel_reminder();

select cron.schedule('ponglab-support-waiting','* * * * *','select public.support_remind_due();');
