begin;
create or replace function public.payroll_salary_expense_sync() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare period public.payroll_periods; employee public.payroll_employees;
begin
 if TG_OP='DELETE' then return OLD; end if;
 if TG_OP='UPDATE' and NEW.status='approved' and OLD.status<>'approved' and not exists(select 1 from public.profiles where id=auth.uid() and lower(role)='super_admin') then
  raise exception 'Only Super Admin can approve payroll' using errcode='42501'; end if;
 if TG_OP='UPDATE' and OLD.status='paid' then
  if (to_jsonb(NEW)-'updated_at') is not distinct from (to_jsonb(OLD)-'updated_at') then return NEW; end if;
  if pg_trigger_depth()>1 and NEW.status='draft' and
    (to_jsonb(NEW)-array['status','updated_at']) is not distinct from (to_jsonb(OLD)-array['status','updated_at']) then return NEW; end if;
  if not exists(select 1 from public.profiles where id=auth.uid() and lower(role)='super_admin') then
   raise exception 'Only Super Admin can edit paid payroll' using errcode='42501'; end if;
 end if;
 if TG_OP='UPDATE' and NEW.id<>OLD.id then raise exception 'Payroll record identity cannot be changed'; end if;
 if NEW.status<>'paid' then return NEW; end if;
 if TG_OP='INSERT' then raise exception 'Approve payroll before marking it paid'; end if;
 if OLD.status not in ('approved','paid') then raise exception 'Approve payroll before marking it paid'; end if;
 if OLD.status='paid' and not exists(select 1 from public.finance_expenses where payroll_entry_id=NEW.id) then return NEW; end if;
 perform public.finance_cash_require_admin();
 if NEW.net_total<0 then raise exception 'Salary payment cannot be negative'; end if;
 select * into period from public.payroll_periods where id=NEW.period_id;
 select * into employee from public.payroll_employees where id=NEW.employee_id;
 if period.pay_date is null then raise exception 'Set the payroll payday before marking it paid'; end if;
 if exists(select 1 from public.finance_expenses where payroll_entry_id=NEW.id) then
  update public.finance_expenses set expense_date=period.pay_date,supplier_name=employee.full_name,payroll_employee_id=NEW.employee_id,
   quantity=1,unit_price=NEW.net_total,subtotal=NEW.net_total,discount=0,total=NEW.net_total
  where payroll_entry_id=NEW.id;
  return NEW;
 end if;
 insert into public.finance_expenses(id,expense_date,description,supplier_name,item_common_name,quantity,unit,unit_price,subtotal,discount,total,category,tax_type,payment_type,or_si_no,or_si_date,remarks,submitted_by,entry_source,source_tag,payroll_entry_id,payroll_employee_id,created_by)
 values('payroll-salary-'||NEW.id,period.pay_date,'Payroll Salary',employee.full_name,'Salary',1,'payment',NEW.net_total,NEW.net_total,0,NEW.net_total,'OP-EX','AR','CASH',null,null,
 'Payroll entry '||NEW.id||'; paid payroll: '||period.label||'; employee: '||employee.full_name||'; net pay after deductions.',coalesce((select full_name from public.profiles where id=auth.uid()),'Payroll'),'overall','Payroll',NEW.id,NEW.employee_id,auth.uid());
 return NEW;
end $$;


create or replace function public.payroll_inputs_require_reapproval() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if TG_OP='UPDATE' and (to_jsonb(NEW)-array['updated_at','created_at']) is not distinct from (to_jsonb(OLD)-array['updated_at','created_at']) then return NEW; end if;
 if TG_OP<>'INSERT' then
  update public.payroll_entries set status='draft' where employee_id=OLD.employee_id and period_id=OLD.period_id and status in ('approved','paid');
 end if;
 if TG_OP<>'DELETE' then
  update public.payroll_entries set status='draft' where employee_id=NEW.employee_id and period_id=NEW.period_id and status in ('approved','paid');
  return NEW;
 end if;
 return OLD;
end $$;
drop trigger if exists payroll_attendance_reapproval on public.payroll_attendance;
create trigger payroll_attendance_reapproval after insert or update or delete on public.payroll_attendance for each row execute function public.payroll_inputs_require_reapproval();
drop trigger if exists payroll_schedule_reapproval on public.payroll_schedules;
create trigger payroll_schedule_reapproval after insert or update or delete on public.payroll_schedules for each row execute function public.payroll_inputs_require_reapproval();
revoke all on function public.payroll_inputs_require_reapproval() from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
