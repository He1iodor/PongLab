create index support_trash_expiry_idx on public.support_tickets(deleted_at) where deleted_at is not null;

-- Remove only outbox copies belonging to this ticket, before the message cascade.
create function public.support_purge_copies() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 delete from public.messaging_outbox where idempotency_key='support-ack:'||old.id;
 delete from public.messaging_outbox o using public.support_ticket_messages m
 where m.ticket_id=old.id and o.idempotency_key in ('support-alert:'||m.id,'support-reply:'||m.id);
 return old;
end;$$;
revoke all on function public.support_purge_copies() from public,anon,authenticated;
create trigger support_purge_copies before delete on public.support_tickets
 for each row when (old.deleted_at is not null) execute function public.support_purge_copies();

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
 select id,ticket_number,deleted_at,
 deleted_at + interval '720 hours' as expires_at,
 ceil(extract(epoch from (deleted_at + interval '720 hours' - now()))/86400)::int as days_left,updated_at::text as revision,
 boss or exists(select from public.staff_studio_access a where a.user_id=actor and a.studio_id=x.studio_id and a.membership_type='club_owner' and a.status='active') as can_remove,source,source_display_name,studio_id,status,last_message_at,topic,
 public.support_link(source,source_user_id,source_chat_id) is null as guest,assigned_to=actor as mine,assigned_to is not null as taken,
 boss or public.has_studio_permission(actor,studio_id,'support.manage') as manage,
 boss or public.has_studio_permission(actor,studio_id,'support.reply') as reply,
 (select left(content,110) from public.support_ticket_messages m where m.ticket_id=x.id and m.sender_type='customer' order by created_at desc limit 1) as preview
 from public.support_tickets x where (x.deleted_at is not null)=trash and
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

select cron.schedule('ponglab-support-trash-30d','* * * * *',$job$
 delete from public.support_tickets where id in (
   select id from public.support_tickets
   where deleted_at <= now() - interval '720 hours' and source in ('telegram','max')
   order by id limit 200 for update skip locked
 ) and deleted_at <= now() - interval '720 hours';
$job$);
