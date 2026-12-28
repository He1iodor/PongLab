-- Keep the existing job identity, schedule and execution role.
do $migration$
declare j bigint;
begin
 select jobid into strict j from cron.job where jobname='dispatch-messaging-outbox' and lower(trim(command))='select public.dispatch_messaging_outbox();';
 perform cron.alter_job(j, command := $cmd$select public.dispatch_messaging_outbox()
 where exists (select 1 from public.messaging_outbox where channel='telegram' and status='pending' and next_attempt_at<=now())
 or exists (select 1 from public.messaging_outbox where channel='telegram' and status='processing'
 and locked_at < now() - interval '60 seconds'
 and (idempotency_key like 'support-%' or locked_at < now() - interval '5 minutes'));$cmd$);
end;
$migration$;

-- Keep the existing job identity, schedule and execution role.
do $migration$
declare j bigint;
begin
 select jobid into strict j from cron.job where jobname='dispatch-max-messaging-outbox' and lower(trim(command))='select public.dispatch_max_messaging_outbox();';
 perform cron.alter_job(j, command := $cmd$select public.dispatch_max_messaging_outbox()
 where exists (select 1 from public.messaging_outbox where channel='max' and status='pending' and next_attempt_at<=now())
 or exists (select 1 from public.messaging_outbox where channel='max' and status='processing'
 and locked_at < now() - interval '60 seconds'
 and (idempotency_key like 'support-%' or locked_at < now() - interval '5 minutes'));$cmd$);
end;
$migration$;

-- Keep the existing job identity, schedule and execution role.
do $migration$
declare j bigint;
begin
 select jobid into strict j from cron.job where jobname='ponglab-create-booking-extension-offers' and lower(trim(command))='select public.create_due_booking_extension_offers();';
 perform cron.alter_job(j, command := $cmd$select public.create_due_booking_extension_offers()
 where exists (select 1 from public.booking_operations where operation_type='extension_offer' and status='offered')
 or exists (select 1 from public.payment_groups where status='pending' and provider='yookassa' and payment_init_started_at is null and hold_expires_at is not null)
 or exists (select 1 from public.bookings where status='confirmed' and payment_status='succeeded' and end_at>now() and end_at<=now()+interval '16 minutes');$cmd$);
end;
$migration$;
