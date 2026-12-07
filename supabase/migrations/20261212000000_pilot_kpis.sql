-- ============================================================
-- PILOT KPIs (Wave 4, blueprint §13): the eight product KPIs for the Jordan pilot.
-- Method pilot-kpi-v1-proposed: the product team confirms each definition, and sets targets
-- after the pilot baseline.
-- ============================================================
-- The views hold a row per business (forecast_checks also holds amounts), so they live in a
-- schema the API does not expose and that no client role may use. Only sme_pilot_kpis() reads
-- them, for platform staff, and it returns counts and percentages, never an organization, and
-- never a figure that fewer than min_businesses() businesses stand behind.

create schema sme_pilot;
revoke all on schema sme_pilot from public;

-- Small numbers identify businesses in a pilot of a few dozen.
create function sme_pilot.min_businesses() returns int language sql immutable as $$ select 5 $$;

-- Jordanian organizations that are not demo workspaces.
create view sme_pilot.businesses as
select o.id as org_id, o.created_at
from organizations o
where o.country = 'JO' and not o.is_demo;

-- What a person did, and when. Workers write audit rows without an actor, so these are people's
-- own actions. "Actionable" is the retention reason (recording, reviewing or deciding something,
-- not opening a page or reading new content); "from_insight" is acting on what Rasmalak raised:
-- deciding an action, turning it into a task or a reminder, or saving a forecast scenario.
create view sme_pilot.activity as
select a.org_id, a.created_at, 'audit'::text as source, a.action as name,
       a.action like any (array['ledger.transaction.%', 'ledger.transfer.%', 'import.committed', 'import.rows.reviewed',
                                'receivables.%', 'payables.%', 'action.resolve', 'action.task_created', 'action.reminder_drafted',
                                'obligation.confirmed', 'obligation.completed', 'document.confirmed', 'calc.saved', 'report.exported'])
         as actionable,
       a.action in ('action.resolve', 'action.task_created', 'action.reminder_drafted') as from_insight
from sme_audit_events a
join sme_pilot.businesses b on b.org_id = a.org_id
where a.actor_id is not null
union all
select e.org_id, e.created_at, 'event', e.event_name,
       e.event_name = 'ScenarioSaved',
       e.event_name = 'ScenarioSaved'
from sme_product_events e
join sme_pilot.businesses b on b.org_id = e.org_id;

-- Activation: by day 7, the four profile fields the action centre asks for were filled in, and
-- there was a first verified source of data, a committed import or a manual transaction.
-- `changed` in profile.updated audits names the columns each save set.
create view sme_pilot.activation as
select b.org_id, b.created_at,
       b.created_at <= now() - interval '7 days' as matured,
       coalesce((select array_agg(distinct f)
                 from sme_audit_events a cross join jsonb_array_elements_text(a.payload -> 'changed') f
                 where a.org_id = b.org_id and a.action = 'profile.updated' and a.created_at <= b.created_at + interval '7 days'), '{}')
         @> array['governorate', 'municipality', 'sector', 'premises_type'] as profile_by_day7,
       exists (select 1 from sme_import_batches i
               where i.org_id = b.org_id and i.status = 'committed' and i.committed_at <= b.created_at + interval '7 days')
         or exists (select 1 from sme_transactions t
                    where t.org_id = b.org_id and t.source_kind = 'manual' and t.created_at <= b.created_at + interval '7 days')
         as data_by_day7
from sme_pilot.businesses b;

-- Forecast reliability: the base forecast's closing cash at weeks 1, 4 and 13 against the cash
-- the same accounts actually held on that date, for runs whose data quality was A or B. The
-- first run of each business in a week stands for that week, so frequent users do not dominate.
create view sme_pilot.forecast_checks as
with runs as (
  select distinct on (r.org_id, date_trunc('week', r.as_of)) r.*
  from sme_forecast_runs r
  join sme_pilot.businesses b on b.org_id = r.org_id
  where r.scenario_id is null and r.data_quality ->> 'grade' in ('A', 'B')
  order by r.org_id, date_trunc('week', r.as_of), r.created_at
)
select r.org_id, r.id as run_id, r.as_of, w.idx::int as horizon_weeks, (w.value ->> 'end')::date as horizon_end,
       (w.value ->> 'closingMinor')::numeric as projected_minor,
       (select coalesce(sum(t.base_amount_minor), 0)
        from sme_transactions t
        where t.org_id = r.org_id and t.value_date <= (w.value ->> 'end')::date
          and t.account_id in (select (a ->> 'id')::uuid from jsonb_array_elements(r.result -> 'accounts') a))::numeric as actual_minor
from runs r
cross join lateral jsonb_array_elements(r.result -> 'weeks') with ordinality w(value, idx)
where w.idx in (1, 4, 13);

revoke all on all tables in schema sme_pilot from public, anon, authenticated;
revoke all on all functions in schema sme_pilot from public, anon, authenticated;

-- A share of a whole, shown only when enough businesses stand behind it.
create function sme_pilot.share(p_part bigint, p_whole bigint, p_businesses bigint)
returns jsonb
language sql
immutable
as $$
  select case
    when coalesce(p_whole, 0) = 0 then jsonb_build_object('status', 'no_data')
    when p_businesses < sme_pilot.min_businesses() then jsonb_build_object('status', 'too_few')
    else jsonb_build_object('status', 'measured', 'part', p_part, 'whole', p_whole, 'businesses', p_businesses,
                            'percent', round(p_part * 100.0 / p_whole, 1))
  end;
$$;

-- A count per 100 active businesses.
create function sme_pilot.per_100(p_count bigint, p_active bigint)
returns jsonb
language sql
immutable
as $$
  select case
    when coalesce(p_active, 0) = 0 then jsonb_build_object('status', 'no_data')
    when p_active < sme_pilot.min_businesses() then jsonb_build_object('status', 'too_few')
    else jsonb_build_object('status', 'measured', 'count', p_count, 'businesses', p_active,
                            'per_100', round(p_count * 100.0 / p_active, 1))
  end;
$$;

revoke all on all functions in schema sme_pilot from public, anon, authenticated;

-- The eight KPIs for a period of Jordan dates, for platform staff. Basis per KPI:
--   activation            businesses created in the period and at least 7 days old
--   data_trust            posted records (not opening balances, transfers or reversed pairs) as at the period's end
--   useful_action         businesses active in the 30 days ending with the period
--   forecast_reliability  week-1, 4 and 13 checks whose date falls in the period and is at least 7 days past
--   ai_grounded           model answers to numeric and regulatory questions in the period
--   retention             each Sunday-to-Saturday week in the period
--   compliance_accuracy   needs expert review of a sample; only the size of the pool is counted
--   support_burden        businesses active in the period
create or replace function sme_pilot_kpis(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, sme_pilot
as $$
declare
  v_today date := (now() at time zone 'Asia/Amman')::date;
  v_start timestamptz;
  v_end timestamptz;
  v_active bigint;
  v_activation jsonb;
  v_trust jsonb;
  v_action jsonb;
  v_forecast jsonb;
  v_ai jsonb;
  v_retention jsonb;
  v_compliance jsonb;
  v_support jsonb;
begin
  if auth.uid() is null then
    raise exception using errcode = 'P0001', message = 'UNAUTHENTICATED';
  end if;
  if not is_staff(null) then
    perform sme_fail('ACCESS_DENIED', '{"staff":true}');
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to > v_today or p_to - p_from > 371 then
    perform sme_fail('VALIDATION_FAILED', '{"field":"period"}');
  end if;
  v_start := p_from::timestamp at time zone 'Asia/Amman';
  v_end := (p_to + 1)::timestamp at time zone 'Asia/Amman';

  select count(distinct org_id) into v_active from activity where created_at >= v_start and created_at < v_end;

  select share(count(*) filter (where matured and profile_by_day7 and data_by_day7), count(*) filter (where matured), count(*) filter (where matured))
         || jsonb_build_object(
              'profile', share(count(*) filter (where matured and profile_by_day7), count(*) filter (where matured), count(*) filter (where matured)),
              'first_data', share(count(*) filter (where matured and data_by_day7), count(*) filter (where matured), count(*) filter (where matured)),
              'too_recent', count(*) filter (where not matured))
    into v_activation
    from activation
   where created_at >= v_start and created_at < v_end;

  -- Records as they stood at the end of the period: classifications and reversals made later do
  -- not count. An account is up to date when its latest entry or committed import is no more
  -- than 14 days before the period's end (data-quality grade B, dq-proposal-2026-11).
  with tx as (
    select t.org_id, t.account_id, t.source_kind in ('import', 'document') as sourced,
           (select c.category_id from sme_transaction_classifications c
             where c.transaction_id = t.id and c.classified_at < v_end
             order by c.classified_at desc, c.id desc limit 1) is not null as categorized
    from sme_transactions t
    join businesses b on b.org_id = t.org_id
    where t.created_at < v_end and t.source_kind not in ('opening_balance', 'transfer', 'reversal')
      and not exists (select 1 from sme_transactions r where r.reversal_of = t.id and r.created_at < v_end)
  ), fresh as (
    select a.id as account_id,
           coalesce(greatest(
             (select max(t.value_date) from sme_transactions t where t.account_id = a.id and t.created_at < v_end),
             (select max((i.committed_at at time zone 'Asia/Amman')::date) from sme_import_batches i
               where i.account_id = a.id and i.status = 'committed' and i.committed_at < v_end)) >= p_to - 14, false) as recent
    from sme_accounts a
    join businesses b on b.org_id = a.org_id
  ), rec as (
    select tx.org_id, tx.sourced, tx.categorized, coalesce(fresh.recent, false) as recent
    from tx left join fresh using (account_id)
  )
  select share(count(*) filter (where sourced and categorized and recent), count(*), count(distinct org_id))
         || jsonb_build_object(
              'source', share(count(*) filter (where sourced), count(*), count(distinct org_id)),
              'category', share(count(*) filter (where categorized), count(*), count(distinct org_id)),
              'recent', share(count(*) filter (where recent), count(*), count(distinct org_id)),
              -- The ledger has no reconciliation status yet (F1.03).
              'reconciliation', jsonb_build_object('status', 'not_measured'))
    into v_trust
    from rec;

  select share(count(*) filter (where acted), count(*), count(*))
    into v_action
    from (select org_id, bool_or(from_insight) as acted
            from activity
           where created_at >= ((p_to - 29)::timestamp at time zone 'Asia/Amman') and created_at < v_end
           group by org_id) x;

  -- Error relative to the larger of the two balances: 0 % when they agree, at most 100 %, and
  -- defined when the actual balance is near zero.
  select jsonb_agg(jsonb_build_object('weeks', h.w) || case
           when coalesce(x.orgs, 0) = 0 then jsonb_build_object('status', 'no_data')
           when x.orgs < min_businesses() then jsonb_build_object('status', 'too_few')
           else jsonb_build_object('status', 'measured', 'checks', x.checks, 'businesses', x.orgs,
                                   'median_error_percent', round((x.median_error * 100)::numeric, 1),
                                   'within_10_percent', round(x.within * 100.0 / x.checks, 1))
         end order by h.w)
    into v_forecast
    from unnest(array[1, 4, 13]) h(w)
    left join lateral (
      select count(*) as checks, count(distinct e.org_id) as orgs,
             percentile_cont(0.5) within group (order by e.error) as median_error,
             count(*) filter (where e.error <= 0.1) as within
        from (select f.org_id,
                     (case when greatest(abs(f.projected_minor), abs(f.actual_minor)) = 0 then 0
                           else abs(f.projected_minor - f.actual_minor) / greatest(abs(f.projected_minor), abs(f.actual_minor)) end)::float8 as error
                from forecast_checks f
               where f.horizon_weeks = h.w and f.horizon_end >= p_from and f.horizon_end <= least(p_to, v_today - 7)) e
    ) x on true;

  -- Grounded: every validation stage passed and the answer rests on evidence or a cited source.
  -- Canned replies (model 'none') answer nothing. The independent review of a sample waits for
  -- G3, which decides whether staff may read pilot answers.
  select jsonb_build_object(
           'all', share(count(*) filter (where grounded), count(*), count(distinct org_id)),
           'numeric', share(count(*) filter (where grounded and not regulatory), count(*) filter (where not regulatory),
                            count(distinct org_id) filter (where not regulatory)),
           'regulatory', share(count(*) filter (where grounded and regulatory), count(*) filter (where regulatory),
                               count(distinct org_id) filter (where regulatory)),
           'review', jsonb_build_object('status', 'review_needed'))
    into v_ai
    from (select t.org_id,
                 t.intent in ('tax_info', 'business_setup', 'compliance_question') as regulatory,
                 not exists (select 1 from jsonb_array_elements(t.validation) v where v ->> 'passed' = 'false')
                   and (cardinality(t.evidence_ids) > 0 or jsonb_array_length(t.citations) > 0) as grounded
            from ai_answer_traces t
            join businesses b on b.org_id = t.org_id
           where t.created_at >= v_start and t.created_at < v_end and t.model <> 'none'
             and t.intent in ('financial_qa', 'collections_advice', 'scenario_request', 'calculator_request', 'document_question',
                              'tax_info', 'business_setup', 'compliance_question')) x;

  -- A week's base is the businesses with an actionable reason in the four weeks before it;
  -- retained are those of them with one in the week itself.
  with weeks as (
    select s::date as week_start
      from generate_series((p_from + (7 - extract(dow from p_from)::int) % 7)::timestamp, (p_to - 6)::timestamp, interval '7 days') s
  ), acts as (
    select org_id, (created_at at time zone 'Asia/Amman')::date as d
      from activity
     where actionable and created_at >= ((p_from - 28)::timestamp at time zone 'Asia/Amman') and created_at < v_end
  ), pairs as (
    select w.week_start, o.org_id,
           exists (select 1 from acts a where a.org_id = o.org_id and a.d >= w.week_start and a.d < w.week_start + 7) as retained
      from weeks w
      join lateral (select distinct a.org_id from acts a where a.d >= w.week_start - 28 and a.d < w.week_start) o on true
  )
  select jsonb_build_object(
           'all', (select share(count(*) filter (where retained), count(*), count(distinct org_id)) from pairs),
           'weeks', coalesce((select jsonb_agg(jsonb_build_object('week_start', w.week_start)
                                               || share(coalesce(p.retained, 0), coalesce(p.base, 0), coalesce(p.base, 0)) order by w.week_start)
                                from weeks w
                                left join (select week_start, count(*) as base, count(*) filter (where retained) as retained
                                             from pairs group by week_start) p using (week_start)), '[]'::jsonb))
    into v_retention;

  select jsonb_build_object('status', 'review_needed', 'evaluations', count(*))
    into v_compliance
    from sme_applicability_evaluations e
    join businesses b on b.org_id = e.org_id
   where e.evaluated_at >= v_start and e.evaluated_at < v_end;

  -- Data issues still open when the period ended: the two data-quality actions.
  select jsonb_build_object(
           'import_failures', per_100((select count(*) from sme_import_batches i join businesses b on b.org_id = i.org_id
                                        where i.status = 'failed' and i.created_at >= v_start and i.created_at < v_end), v_active),
           'document_failures', per_100((select count(*) from sme_documents d join businesses b on b.org_id = d.org_id
                                          where d.status = 'failed' and d.created_at >= v_start and d.created_at < v_end), v_active),
           'open_data_issues', per_100((select count(*) from sme_actions a join businesses b on b.org_id = a.org_id
                                         where a.rule_code in ('stale_account_data', 'uncategorized_backlog') and a.created_at < v_end
                                           and (a.status in ('open', 'snoozed') or a.decided_at >= v_end)), v_active))
    into v_support;

  return jsonb_build_object(
    'version', 'pilot-kpi-v1-proposed',
    'from', p_from, 'to', p_to, 'as_of', now(),
    'min_businesses', min_businesses(),
    'businesses', (select count(*) from businesses where created_at < v_end),
    'active', v_active,
    'activation', v_activation,
    'data_trust', v_trust,
    'useful_action', v_action,
    'forecast_reliability', coalesce(v_forecast, '[]'::jsonb),
    'ai_grounded', v_ai,
    'retention', v_retention,
    'compliance_accuracy', v_compliance,
    'support_burden', v_support);
end;
$$;

revoke all on function sme_pilot_kpis(date, date) from public, anon;
grant execute on function sme_pilot_kpis(date, date) to authenticated;
