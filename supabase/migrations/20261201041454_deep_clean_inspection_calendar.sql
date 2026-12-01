-- Deep Cleans owns its request and schedule decisions. The shared calendar only
-- needs the agent and time. Existing appointments and CRM records are untouched.
create schema if not exists commercial_deep_cleans;
revoke all on schema commercial_deep_cleans from public,anon,authenticated;

create table public.deep_clean_inspection_times (
  request_id uuid primary key,
  assignee_id text not null check (length(assignee_id) between 1 and 200),
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at = starts_at + interval '10 minutes')
);
create index deep_clean_times_range on public.deep_clean_inspection_times (starts_at);
create index deep_clean_times_agent on public.deep_clean_inspection_times (assignee_id,starts_at);
alter table public.deep_clean_inspection_times enable row level security;
revoke all on public.deep_clean_inspection_times from public, anon, authenticated, service_role;
grant select on public.deep_clean_inspection_times to service_role;

-- Native booking and sale-inspection writers already take (617204,1) before
-- writing. Use that lock on both sides so simultaneous confirmations serialize.
create function commercial_deep_cleans.guard_native_inspection()
returns trigger language plpgsql security definer set search_path = '' as $$
declare agent text; first_time timestamptz; last_time timestamptz;
begin
  if tg_table_name = 'bookings' then
    if new.status::text = 'cancelled' or new.inspection_status = 'cancelled' or new.inspection_scheduled_for is null then return new; end if;
    agent := nullif(new.inputs->>'preferredInspectionAssigneeId','');
    first_time := new.inspection_scheduled_for;
    last_time := first_time + make_interval(mins => public.partner_inspection_minutes(new.inputs));
  else
    if new.status not in ('scheduled','completed') or new.starts_at is null then return new; end if;
    select nullif(availability_assignee_id,'') into agent from public.admin_staff_accounts where id=new.scheduled_by_staff_id;
    first_time := new.starts_at;
    last_time := first_time + make_interval(mins => new.duration_minutes);
  end if;
  perform pg_advisory_xact_lock(617204,1);
  if exists (select 1 from public.deep_clean_inspection_times t
    where (agent is null or agent=t.assignee_id)
      and t.starts_at < last_time + interval '50 minutes' and t.ends_at > first_time - interval '50 minutes') then
    raise exception 'Inspection time no longer available' using errcode='23P01';
  end if;
  return new;
end $$;
revoke all on function commercial_deep_cleans.guard_native_inspection() from public,anon,authenticated;
create trigger zz_deep_clean_booking_conflict before insert or update of inputs,inspection_scheduled_for,inspection_status,status
  on public.bookings for each row execute function commercial_deep_cleans.guard_native_inspection();
create trigger zz_deep_clean_sale_conflict before insert or update of starts_at,duration_minutes,scheduled_by_staff_id,status
  on public.contract_sale_inspections for each row execute function commercial_deep_cleans.guard_native_inspection();

create function public.cdc_inspection_appointment(p_secret text,p_id uuid,p_version int,p_action text,p_slot jsonb default null,p_config_revision text default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  saved jsonb; active_time public.deep_clean_inspection_times%rowtype; config_text text; profile jsonb;
  agent text; city text; tz text; first_time timestamptz; last_time timestamptz; slot_date date; change jsonb;
begin
  if not exists(select 1 from commercial_deep_cleans.credentials where name='app' and digest=extensions.digest(p_secret,'sha256')) then
    raise insufficient_privilege;
  end if;
  if p_action is null or p_action not in ('confirm','release') or p_version is null or p_version<1 then raise invalid_parameter_value; end if;
  perform pg_advisory_xact_lock(617204,1);
  select data into saved from commercial_deep_cleans.records where kind='inspection' and id=p_id::text for update;
  if saved is null then raise no_data_found; end if;
  -- A retry may arrive after the commit but before the first response arrived.
  if (saved->'lastCalendarChange'->>'fromVersion')::int=p_version and saved->'lastCalendarChange'->>'action'=p_action
      and (p_action='release' or saved->'appointment'->>'id'=p_slot->>'id') then return true; end if;
  if (saved->>'version')::int is distinct from p_version then raise exception 'Request changed' using errcode='P0409'; end if;
  select * into active_time from public.deep_clean_inspection_times where request_id=p_id;
  if p_action='release' then
    if active_time.request_id is null or active_time.starts_at <= now() then raise exception 'No upcoming reservation' using errcode='P0409'; end if;
    delete from public.deep_clean_inspection_times where request_id=p_id;
    saved := saved - 'appointment';
  else
    if active_time.request_id is not null or saved->>'status'='Closed' then raise exception 'Review current reservation' using errcode='P0409'; end if;
    select content into config_text from public.availability_private_config where key='availability.config' for share;
    if config_text is null or encode(extensions.digest(config_text,'sha256'),'hex') is distinct from p_config_revision then
      raise exception 'Regional schedule changed' using errcode='P0409';
    end if;
    agent := p_slot->>'agentId';
    city := case saved->'request'->>'state' when 'VIC' then 'melbourne' when 'NSW' then 'sydney' when 'QLD' then 'brisbane' end;
    if city is null or length(coalesce(p_slot->>'id',''))<>43 or coalesce(p_slot->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or coalesce(p_slot->>'start','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or coalesce(p_slot->>'end','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise invalid_parameter_value; end if;
    select value into profile from jsonb_array_elements(config_text::jsonb->'assignees')
      where value->>'id'=agent and value->>'city'=city and coalesce(value->>'active','true')='true';
    if profile is null then raise exception 'Regional agent unavailable' using errcode='P0409'; end if;
    tz := case city when 'brisbane' then 'Australia/Brisbane' when 'melbourne' then 'Australia/Melbourne' else 'Australia/Sydney' end;
    slot_date := (p_slot->>'date')::date;
    first_time := (slot_date + (p_slot->>'start')::time) at time zone tz;
    last_time := (slot_date + (p_slot->>'end')::time) at time zone tz;
    if slot_date <= (now() at time zone tz)::date or slot_date > (now() at time zone tz)::date + 90
      or last_time <> first_time + interval '10 minutes' then raise exception 'Invalid inspection time' using errcode='P0409'; end if;
    if exists(select 1 from public.deep_clean_inspection_times t where t.assignee_id=agent
          and t.starts_at < last_time + interval '50 minutes' and t.ends_at > first_time - interval '50 minutes')
      or exists(select 1 from public.bookings b where b.status::text <> 'cancelled' and b.inspection_status is distinct from 'cancelled'
          and (nullif(b.inputs->>'preferredInspectionAssigneeId','') is null or b.inputs->>'preferredInspectionAssigneeId'=agent)
          and b.inspection_scheduled_for < last_time + interval '50 minutes'
          and b.inspection_scheduled_for + make_interval(mins=>public.partner_inspection_minutes(b.inputs)) > first_time - interval '50 minutes')
      or exists(select 1 from public.contract_sale_inspections i left join public.admin_staff_accounts a on a.id=i.scheduled_by_staff_id
          where i.status in ('scheduled','completed') and (nullif(a.availability_assignee_id,'') is null or a.availability_assignee_id=agent)
          and i.starts_at < last_time + interval '50 minutes' and i.starts_at + make_interval(mins=>i.duration_minutes) > first_time - interval '50 minutes') then
      raise exception 'Inspection time no longer available' using errcode='23P01';
    end if;
    insert into public.deep_clean_inspection_times values(p_id,agent,first_time,last_time);
    saved := saved || jsonb_build_object('appointment',jsonb_build_object(
      'id',p_slot->>'id','date',slot_date,'start',p_slot->>'start','end',p_slot->>'end','agentId',agent,'agent',profile->>'name','startsAt',first_time));
  end if;
  change := jsonb_build_object('action',p_action,'fromVersion',p_version,'at',now());
  update commercial_deep_cleans.records set data=saved||jsonb_build_object('version',p_version+1,'lastCalendarChange',change)
    where kind='inspection' and id=p_id::text;
  return true;
end $$;
revoke all on function public.cdc_inspection_appointment(text,uuid,int,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.cdc_inspection_appointment(text,uuid,int,text,jsonb,text) to anon;
