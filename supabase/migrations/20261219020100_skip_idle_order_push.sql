-- Keep the existing endpoint and credentials. Match claim_customer_order_push(null).
do $migration$
declare
  worker cron.job%rowtype;
begin
  select * into worker from cron.job where jobname = 'customer-order-status-push';
  if not found or worker.command like '%customer_order_push_outbox%' then
    return;
  end if;
  if btrim(worker.command) not ilike '%select net.http_get(%'
     or worker.command not like '%/api/customer/order-notifications%'
     or worker.command !~ '240000\s*\)\s*;\s*$' then
    raise exception 'Unexpected customer push scheduler command';
  end if;
  perform cron.alter_job(worker.jobid, command := rtrim(worker.command, E' ;\n\r\t') || $guard$
    where exists (
      select 1 from public.customer_order_push_outbox
      where available_at <= now() and (leased_until is null or leased_until < now())
        and attempts < 8
    );
  $guard$);
end
$migration$;
