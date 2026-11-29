-- Artemis AI usage ledger (spec §6.3). Optional: run once in the Supabase SQL editor only when
-- switching AI on. Until it exists, every AI endpoint fails closed and the rest of the app is
-- unaffected.
--
-- Rows are written only through the three functions below, as the signed-in user (no service_role).
-- Reservations are taken under a per-user lock, so two requests at once can't overspend.
-- Note: the owner can call these functions directly with his own token. That can only change his
-- own budget accounting, never anyone else's, and the provider's own billing page stays the truth.

create table if not exists public.ai_ledger (
  id             bigserial   primary key,
  user_id        uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  idem_key       text        not null,
  role           text        not null check (role in ('operations', 'review')),
  status         text        not null default 'reserved' check (status in ('reserved', 'settled', 'failed')),
  reserved_pence numeric     not null default 0 check (reserved_pence >= 0),
  cost_pence     numeric     not null default 0 check (cost_pence >= 0),
  input_tokens   integer     not null default 0,
  output_tokens  integer     not null default 0,
  model          text,
  response       jsonb,      -- validated, structured result only; never prompts or chain of thought
  expires_at     timestamptz,
  created_at     timestamptz not null default now()
);
create index if not exists ai_ledger_user_month on public.ai_ledger (user_id, created_at);
create index if not exists ai_ledger_user_key on public.ai_ledger (user_id, idem_key);

alter table public.ai_ledger enable row level security;
drop policy if exists "own ledger: read" on public.ai_ledger;
create policy "own ledger: read" on public.ai_ledger for select to authenticated using (user_id = auth.uid());
-- No insert/update/delete policies: writes go through the functions below.

create or replace function public.ai_reserve(p_key text, p_role text, p_pence numeric, p_budget_pence numeric, p_daily_limit integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  hit jsonb;
  spent numeric;
  today_n integer;
  new_id bigint;
begin
  if uid is null then raise exception 'Not signed in'; end if;
  if p_pence < 0 then raise exception 'Bad reservation'; end if;
  perform pg_advisory_xact_lock(hashtext('ai_ledger:' || uid::text));
  -- Same input, same policy and model: reuse the stored answer.
  select response into hit from ai_ledger
   where user_id = uid and idem_key = p_key and status = 'settled' and response is not null and (expires_at is null or expires_at > now())
   order by id desc limit 1;
  if hit is not null then return jsonb_build_object('cached', hit); end if;
  -- Month to date, counting in-flight reservations at their worst case.
  select coalesce(sum(case when status = 'reserved' then reserved_pence else cost_pence end), 0) into spent
    from ai_ledger where user_id = uid and created_at >= date_trunc('month', now());
  if spent + p_pence > p_budget_pence then return jsonb_build_object('error', 'budget', 'spent', spent); end if;
  select count(*) into today_n from ai_ledger
   where user_id = uid and role = p_role and created_at >= date_trunc('day', now()) and idem_key not like '%:retry';
  if today_n >= p_daily_limit then return jsonb_build_object('error', 'rate'); end if;
  insert into ai_ledger (user_id, idem_key, role, reserved_pence) values (uid, p_key, p_role, p_pence) returning id into new_id;
  return jsonb_build_object('id', new_id);
end $$;

create or replace function public.ai_settle(p_id bigint, p_cost_pence numeric, p_input_tokens integer, p_output_tokens integer, p_model text, p_response jsonb, p_ttl_hours integer, p_ok boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  update ai_ledger
     set status = case when p_ok then 'settled' else 'failed' end,
         cost_pence = greatest(coalesce(p_cost_pence, 0), 0),
         input_tokens = coalesce(p_input_tokens, 0),
         output_tokens = coalesce(p_output_tokens, 0),
         model = p_model,
         response = case when p_ok then p_response else null end,
         expires_at = case when p_ok then now() + make_interval(hours => greatest(p_ttl_hours, 1)) else null end
   where id = p_id and user_id = auth.uid() and status = 'reserved';
  return jsonb_build_object('ok', found);
end $$;

create or replace function public.ai_usage()
returns jsonb language sql security definer set search_path = public as $$
  select jsonb_build_object(
    'estimated_pence', coalesce(sum(case when status = 'reserved' then reserved_pence else cost_pence end), 0),
    'requests', count(*) filter (where idem_key not like '%:retry'),
    'input_tokens', coalesce(sum(input_tokens), 0),
    'output_tokens', coalesce(sum(output_tokens), 0))
  from ai_ledger where user_id = auth.uid() and created_at >= date_trunc('month', now());
$$;

revoke all on function public.ai_reserve(text, text, numeric, numeric, integer) from public, anon;
revoke all on function public.ai_settle(bigint, numeric, integer, integer, text, jsonb, integer, boolean) from public, anon;
revoke all on function public.ai_usage() from public, anon;
grant execute on function public.ai_reserve(text, text, numeric, numeric, integer) to authenticated;
grant execute on function public.ai_settle(bigint, numeric, integer, integer, text, jsonb, integer, boolean) to authenticated;
grant execute on function public.ai_usage() to authenticated;
