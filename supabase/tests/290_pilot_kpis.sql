-- Wave 4 (blueprint §13): the pilot KPIs are read by platform staff only, as counts and
-- percentages, never per business and never behind fewer than five businesses. Each KPI is
-- checked against figures worked out by hand from the fixtures below.
begin;
create extension if not exists pgtap with schema extensions;

select plan(32);

create schema tests;
grant usage on schema tests to authenticated, anon;
create function tests.act_as(p_user uuid) returns void language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on function tests.act_as(uuid) to authenticated;
create table tests.ids (k text primary key, v uuid);
grant select on tests.ids to authenticated;
create function tests.id(p text) returns uuid language sql stable as $$ select v from tests.ids where k = p $$;
grant execute on function tests.id(text) to authenticated;
create table tests.res (k text primary key, v jsonb);
grant all on tests.res to authenticated;
create function tests.r(p text) returns jsonb language sql stable as $$ select v from tests.res where k = p $$;
create function tests.today() returns date language sql stable as $$ select (now() at time zone 'Asia/Amman')::date $$;
grant execute on function tests.today() to authenticated;
-- Noon in Amman on a date.
create function tests.at(p date) returns timestamptz language sql stable as $$ select (p + time '12:00') at time zone 'Asia/Amman' $$;
-- The most recent Sunday at least a week ago: a whole retention week that has ended.
create function tests.week() returns date language sql stable as $$ select (tests.today() - 7) - extract(dow from tests.today() - 7)::int $$;
grant execute on function tests.week() to authenticated;

create function tests.audit(p_org text, p_action text, p_at timestamptz, p_payload jsonb default '{}', p_actor uuid default 'a0000000-0000-4000-a000-000000000001')
returns void language sql as $$
  insert into sme_audit_events (org_id, actor_id, action, subject_type, payload, correlation_id, created_at)
  values (tests.id(p_org), p_actor, p_action, 'test', p_payload, gen_random_uuid(), p_at) $$;
create function tests.event(p_org text, p_event text, p_at timestamptz) returns void language sql as $$
  insert into sme_product_events (org_id, user_id, event_name, created_at)
  values (tests.id(p_org), 'a0000000-0000-4000-a000-000000000001', p_event, p_at) $$;
create function tests.batch(p_n int, p_status text, p_created timestamptz, p_committed timestamptz) returns uuid language sql as $$
  insert into sme_import_batches (org_id, account_id, file_name, storage_path, mime_type, byte_size, source_hash, parser_version,
                                  status, uploaded_by, created_at, committed_at)
  values (tests.id('p' || p_n), tests.id('a' || p_n), 'TEST_.csv', 'test/' || gen_random_uuid(), 'text/csv', 10,
          md5(random()::text) || md5(random()::text), 'test', p_status, 'a0000000-0000-4000-a000-000000000001', p_created, p_committed)
  returning id $$;
create function tests.tx(p_n int, p_value date, p_amount bigint, p_source text, p_created timestamptz,
                         p_batch uuid default null, p_reversal_of uuid default null) returns uuid language sql as $$
  insert into sme_transactions (org_id, account_id, value_date, amount_minor, currency, base_amount_minor, source_kind, import_batch_id,
                                fingerprint, idempotency_key, created_by, created_at, reversal_of, reason)
  values (tests.id('p' || p_n), tests.id('a' || p_n), p_value, p_amount, 'JOD', p_amount, p_source, p_batch,
          md5(random()::text), gen_random_uuid()::text, 'a0000000-0000-4000-a000-000000000001', p_created, p_reversal_of,
          case when p_source = 'reversal' then 'TEST_ reversal' end)
  returning id $$;
create function tests.categorize(p_tx uuid, p_at timestamptz) returns void language sql as $$
  insert into sme_transaction_classifications (org_id, transaction_id, category_id, classified_by, classified_at)
  select t.org_id, t.id, (select c.id from sme_categories c where c.org_id is null and c.kind = 'expense' order by c.code limit 1),
         'a0000000-0000-4000-a000-000000000001', p_at
  from sme_transactions t where t.id = p_tx $$;
create function tests.run(p_n int, p_grade text, p_projected bigint, p_created timestamptz) returns void language sql as $$
  insert into sme_forecast_runs (org_id, engine_version, as_of, input_digest, result, data_quality, trigger, created_at)
  values (tests.id('p' || p_n), 'test', tests.today() - 16, md5(random()::text) || md5(random()::text),
          jsonb_build_object('accounts', jsonb_build_array(jsonb_build_object('id', tests.id('a' || p_n))),
                             'weeks', jsonb_build_array(jsonb_build_object('end', tests.today() - 10, 'closingMinor', p_projected::text))),
          jsonb_build_object('grade', p_grade), 'request', p_created) $$;
create function tests.trace(p_n int, p_intent text, p_passed boolean, p_evidence text[], p_citations jsonb, p_model text default 'test')
returns void language sql as $$
  insert into ai_answer_traces (org_id, user_id, intent, intent_confidence, evidence_ids, citations, validation, model, latency_ms)
  values (tests.id('p' || p_n), 'a0000000-0000-4000-a000-000000000001', p_intent, 'high', p_evidence, p_citations,
          jsonb_build_array(jsonb_build_object('stage', 'schema', 'passed', p_passed, 'errors', '[]'::jsonb)), p_model, 10) $$;

-- ── Fixtures ────────────────────────────────────────────────
-- Only this test's businesses count: every other organization stops being Jordanian for now.
update organizations set country = null;
insert into tests.ids select 'p' || n, gen_random_uuid() from generate_series(1, 7) n;
insert into tests.ids select 'a' || n, gen_random_uuid() from generate_series(1, 6) n;
insert into tests.ids values ('demo', gen_random_uuid()), ('abroad', gen_random_uuid());
-- P1–P6 opened 45 days ago; P7 two days ago, too recent to judge activation.
insert into organizations (id, name, country, created_by, created_at)
select tests.id('p' || n), 'TEST_ Pilot ' || n, 'JO', 'a0000000-0000-4000-a000-000000000001',
       case when n = 7 then now() - interval '2 days' else now() - interval '45 days' end
from generate_series(1, 7) n;
-- A demo workspace and a business outside Jordan, both busy, neither counted.
insert into organizations (id, name, country, created_by, created_at)
values (tests.id('abroad'), 'TEST_ Abroad', 'AE', 'a0000000-0000-4000-a000-000000000001', now() - interval '45 days');
select set_config('sme.creating_demo', 'on', true);
insert into organizations (id, name, country, is_demo, created_by, created_at)
values (tests.id('demo'), 'TEST_ Demo', 'JO', true, 'a0000000-0000-4000-a000-000000000001', now() - interval '45 days');
select set_config('sme.creating_demo', 'off', true);
select tests.audit(o, 'action.resolve', now()), tests.event(o, 'DashboardViewed', now()),
       tests.audit(o, 'profile.updated', now() - interval '44 days', '{"changed":["governorate","municipality","premises_type","sector"]}')
from unnest(array['demo', 'abroad']) o;

insert into sme_accounts (id, org_id, kind, name, currency, created_by, created_at)
select tests.id('a' || n), tests.id('p' || n), 'bank', 'TEST_ Account', 'JOD', 'a0000000-0000-4000-a000-000000000001', now() - interval '45 days'
from generate_series(1, 6) n;
select tests.tx(n, tests.today() - 44, 100000, 'opening_balance', now() - interval '44 days') from generate_series(1, 6) n;

-- Activation. P1–P4 filled in the profile on day 1; P5 did it in two saves within the week.
-- P6 saved one field in the week and the rest on day 15.
select tests.audit('p' || n, 'profile.updated', now() - interval '44 days', '{"changed":["governorate","municipality","premises_type","sector"]}')
from generate_series(1, 4) n;
select tests.audit('p5', 'profile.updated', now() - interval '44 days', '{"changed":["governorate","sector"]}'),
       tests.audit('p5', 'profile.updated', now() - interval '43 days', '{"changed":["municipality","premises_type"]}'),
       tests.audit('p6', 'profile.updated', now() - interval '44 days', '{"changed":["sector"]}'),
       tests.audit('p6', 'profile.updated', now() - interval '30 days', '{"changed":["governorate","municipality","premises_type"]}');
-- First data: P1–P3 committed an import on day 3, P4 entered a transaction on day 3, P5 only on day 44.
insert into tests.ids select 'b' || n, tests.batch(n, 'committed', now() - interval '44 days', now() - interval '43 days') from generate_series(1, 3) n;
select tests.categorize(tests.tx(1, tests.today() - 3, 5000, 'import', now() - interval '3 days', tests.id('b1')), now() - interval '3 days');
select tests.tx(1, tests.today() - 2, -2000, 'manual', now() - interval '2 days');
select tests.categorize(tests.tx(2, tests.today() - 4, 1000, 'import', now() - interval '4 days', tests.id('b2')), now() - interval '4 days');
select tests.categorize(tests.tx(3, tests.today() - 30, -10000, 'import', now() - interval '30 days', tests.id('b3')), now() - interval '30 days');
select tests.categorize(tests.tx(4, tests.today() - 42, 3000, 'manual', now() - interval '42 days'), now() - interval '42 days');
-- P5's entry is categorized only after the period, and a reversed pair cancels out.
select tests.categorize(tests.tx(5, tests.today() - 1, -1000, 'manual', now() - interval '1 day'), now() + interval '2 days');
insert into tests.ids values ('rev', tests.tx(5, tests.today() - 6, 7000, 'manual', now() - interval '6 days'));
select tests.tx(5, tests.today() - 6, -7000, 'reversal', now() - interval '6 days', null, tests.id('rev'));
-- Reconciliation at the period's end: P1's import is matched to an invoice in full and P2's is
-- marked as needing no invoice. P3's mark was withdrawn, P4's receipt is matched only in part,
-- P5's mark came after the period, and P1's manual payment has nothing.
do $$
declare
  v_tx uuid;
  v_inv uuid;
  v_mark uuid;
  n int;
  amount bigint;
  u constant uuid := 'a0000000-0000-4000-a000-000000000001';
begin
  for n, amount in select * from (values (1, 5000::bigint), (4, 1000::bigint)) v loop
    select id into v_tx from sme_transactions where org_id = tests.id('p' || n) and amount_minor > 0 and source_kind in ('import', 'manual');
    with c as (insert into crm_companies (org_id, name, created_by) values (tests.id('p' || n), 'TEST_ Customer', u) returning id)
    insert into sme_invoices (org_id, number, customer_company_id, issue_date, due_date, currency, subtotal_minor, total_minor, status, idempotency_key, created_by)
    select tests.id('p' || n), 'TEST_-1', c.id, tests.today() - 40, tests.today() - 10, 'JOD', 5000, 5000, 'open', 'test-inv-' || n, u from c
    returning id into v_inv;
    insert into sme_invoice_allocations (org_id, invoice_id, transaction_id, amount_minor, idempotency_key, created_by, created_at)
    values (tests.id('p' || n), v_inv, v_tx, amount, 'test-alloc-' || n, u, now() - interval '2 days');
  end loop;
  insert into sme_reconciliation_marks (org_id, transaction_id, mark, reason_code, idempotency_key, created_by, created_at)
  select tests.id('p2'), id, 'no_match_needed', 'no_document', 'test-mark-2', u, now() - interval '3 days'
    from sme_transactions where org_id = tests.id('p2') and source_kind = 'import';
  insert into sme_reconciliation_marks (org_id, transaction_id, mark, reason_code, idempotency_key, created_by, created_at)
  select tests.id('p3'), id, 'no_match_needed', 'payroll', 'test-mark-3', u, now() - interval '20 days'
    from sme_transactions where org_id = tests.id('p3') and source_kind = 'import'
  returning id into v_mark;
  insert into sme_reconciliation_marks (org_id, transaction_id, mark, note, withdraws, idempotency_key, created_by, created_at)
  select tests.id('p3'), transaction_id, 'withdrawn', 'TEST_ wrong', id, 'test-withdraw-3', u, now() - interval '10 days'
    from sme_reconciliation_marks where id = v_mark;
  insert into sme_reconciliation_marks (org_id, transaction_id, mark, reason_code, idempotency_key, created_by, created_at)
  select tests.id('p5'), id, 'no_match_needed', 'bank_charge', 'test-mark-5', u, now() + interval '2 days'
    from sme_transactions where org_id = tests.id('p5') and source_kind = 'manual' and amount_minor = -1000;
end $$;

-- Acting on insight in the last 30 days: P1 resolved an action, P2 made it a task, P3 saved a
-- scenario. P4 exported a report and P5, P6 only looked. A worker's resolution is nobody's action.
select tests.audit('p1', 'action.resolve', now()), tests.audit('p2', 'action.task_created', now()),
       tests.event('p3', 'ScenarioSaved', now()), tests.audit('p4', 'report.exported', now()),
       tests.event('p5', 'DashboardViewed', now()), tests.event('p6', 'DashboardViewed', now()),
       tests.audit('p6', 'action.resolve', now(), '{}', null);

-- Retention: everyone recorded something in the four weeks before the week; P1–P3 came back in it.
select tests.audit('p' || n, 'ledger.transaction.posted', tests.at(tests.week() - 3)) from generate_series(1, 6) n;
select tests.audit('p' || n, 'ledger.transaction.posted', tests.at(tests.week() + 1)) from generate_series(1, 3) n;

-- Forecasts made 16 days ago, checked at week 1 (10 days ago). Actual cash then: 100.000 for
-- P1, P2, P5; 90.000 for P3; 103.000 for P4. P1's second run that week does not count, nor
-- P6's grade-C run.
select tests.run(1, 'A', 100000, now() - interval '16 days'), tests.run(1, 'A', 1, now() - interval '15 days'),
       tests.run(2, 'B', 95000, now() - interval '16 days'), tests.run(3, 'A', 99000, now() - interval '16 days'),
       tests.run(4, 'A', 80000, now() - interval '16 days'), tests.run(5, 'B', 50000, now() - interval '16 days'),
       tests.run(6, 'C', 0, now() - interval '16 days');

-- Answers: P1, P3 and P5 grounded; P2 failed validation; P4 cited nothing. A greeting and a
-- canned reply are not numeric or regulatory answers.
select tests.trace(1, 'financial_qa', true, '{tx:1}', '[]'), tests.trace(2, 'financial_qa', false, '{tx:2}', '[]'),
       tests.trace(3, 'tax_info', true, '{}', '[{"source_id":"s1"}]'), tests.trace(4, 'tax_info', true, '{}', '[]'),
       tests.trace(5, 'calculator_request', true, '{calc:1}', '[]'), tests.trace(1, 'greeting', true, '{}', '[]'),
       tests.trace(2, 'financial_qa', true, '{}', '[]', 'none');

-- Support: two failed imports, one failed document, and two data-quality actions still open.
select tests.batch(1, 'failed', now() - interval '1 day', null), tests.batch(2, 'failed', now() - interval '1 day', null);
insert into sme_documents (org_id, file_name, storage_path, sha256, mime_type, byte_size, status, error_code, uploaded_by, created_at)
values (tests.id('p3'), 'TEST_.pdf', 'test/' || gen_random_uuid(), md5('x') || md5('y'), 'application/pdf', 10, 'failed', 'model_timeout',
        'a0000000-0000-4000-a000-000000000001', now() - interval '1 day');
insert into sme_actions (org_id, rule_code, rule_version, dedupe_key, severity, title_key, body_key, status, decided_at, created_at)
values (tests.id('p3'), 'stale_account_data', 't', 'x1', 'warning', 't', 'b', 'open', null, now() - interval '10 days'),
       (tests.id('p5'), 'uncategorized_backlog', 't', 'x2', 'info', 't', 'b', 'snoozed', null, now() - interval '5 days'),
       (tests.id('p1'), 'uncategorized_backlog', 't', 'x3', 'info', 't', 'b', 'resolved', now() - interval '1 day', now() - interval '5 days'),
       (tests.id('p2'), 'receivable_overdue', 't', 'x4', 'warning', 't', 'b', 'open', null, now() - interval '5 days');

-- Owner A is platform staff; Owner B is not; join.me was staff and has been revoked.
insert into platform_staff (user_id, roles) values ('a0000000-0000-4000-a000-000000000001', '{content_editor}');
insert into platform_staff (user_id, roles, revoked_at) values ('e0000000-0000-4000-e000-000000000001', '{compliance_lead}', now());

-- ── Who can read ────────────────────────────────────────────
select ok(not has_schema_privilege('authenticated', 'sme_pilot', 'usage') and not has_schema_privilege('anon', 'sme_pilot', 'usage'),
  'the per-business views are in a schema no client role can use');

set local role anon;
select throws_ok($$ select sme_pilot_kpis(current_date - 7, current_date) $$, '42501', null, 'anonymous callers cannot run it');

set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select throws_ok($$ select count(*) from sme_pilot.activity $$, '42501', null, 'even staff cannot read a view directly');

select tests.act_as('b0000000-0000-4000-b000-000000000001');
select throws_ok($$ select sme_pilot_kpis(tests.today() - 7, tests.today()) $$, 'P0001', 'ACCESS_DENIED', 'an owner who is not staff is refused');
select tests.act_as('e0000000-0000-4000-e000-000000000001');
select throws_ok($$ select sme_pilot_kpis(tests.today() - 7, tests.today()) $$, 'P0001', 'ACCESS_DENIED', 'revoked staff are refused');

select tests.act_as('a0000000-0000-4000-a000-000000000001');
select throws_ok($$ select sme_pilot_kpis(tests.today(), tests.today() - 1) $$, 'P0001', 'VALIDATION_FAILED', 'a period cannot end before it starts');
select throws_ok($$ select sme_pilot_kpis(tests.today(), tests.today() + 1) $$, 'P0001', 'VALIDATION_FAILED', 'a period cannot end in the future');
select throws_ok($$ select sme_pilot_kpis(tests.today() - 400, tests.today()) $$, 'P0001', 'VALIDATION_FAILED', 'a period is at most about a year');

insert into tests.res values
  ('main', sme_pilot_kpis(tests.today() - 13, tests.today())),
  ('cohort', sme_pilot_kpis(tests.today() - 46, tests.today())),
  ('week', sme_pilot_kpis(tests.week(), tests.week() + 6));
reset role;

-- ── The figures ─────────────────────────────────────────────
select is(tests.r('main') ->> 'businesses' || '/' || (tests.r('main') ->> 'active'), '7/6',
  'seven pilot businesses, six active in the period; demo and non-Jordanian organizations are left out');
select ok(not exists (select 1 from tests.ids where position(v::text in tests.r('main')::text || tests.r('cohort')::text || tests.r('week')::text) > 0)
          and position('TEST_' in tests.r('main')::text) = 0,
  'no organization id or name leaves the function');

select is(tests.r('cohort') -> 'activation' ->> 'percent', '66.7', 'activation: 4 of the 6 businesses old enough to judge');
select is(tests.r('cohort') -> 'activation' -> 'profile' ->> 'part', '5', 'profile by day 7: P1–P5, including two saves; P6 finished too late');
select is(tests.r('cohort') -> 'activation' -> 'first_data' ->> 'part', '4', 'first data by day 7: three committed imports and one manual entry');
select is(tests.r('cohort') -> 'activation' ->> 'too_recent', '1', 'a business younger than 7 days is not judged yet');

select is(tests.r('main') -> 'data_trust' ->> 'part' || '/' || (tests.r('main') -> 'data_trust' ->> 'whole') || ' from ' || (tests.r('main') -> 'data_trust' ->> 'businesses'),
  '2/6 from 5', 'data trust: 2 of 6 records are sourced, categorized, reconciled and current; opening balances and the reversed pair are left out');
select is(tests.r('main') -> 'data_trust' -> 'source' ->> 'percent', '50.0', 'records from an import or a document');
select is(tests.r('main') -> 'data_trust' -> 'category' ->> 'percent', '66.7', 'categorized by the period''s end; a later categorization does not count');
select is(tests.r('main') -> 'data_trust' -> 'recent' ->> 'percent', '66.7', 'records on accounts updated within 14 days');
select is(tests.r('main') -> 'data_trust' -> 'reconciliation' ->> 'part' || '/' || (tests.r('main') -> 'data_trust' -> 'reconciliation' ->> 'whole'), '2/6',
  'reconciled at the period''s end: a full match and a live mark; a withdrawn mark, a part match and a later mark do not count');

select is(tests.r('main') -> 'useful_action' ->> 'part' || '/' || (tests.r('main') -> 'useful_action' ->> 'whole'), '3/6',
  'useful action: P1–P3 acted on insight; exports, page views and a worker''s resolution do not count');

select is((tests.r('main') -> 'forecast_reliability' -> 0) - '{weeks,status}'::text[],
  '{"checks": 5, "businesses": 5, "median_error_percent": 9.1, "within_10_percent": 60.0}',
  'week 1: errors 0, 5, 9.1, 22.3 and 50 %, so the median is 9.1 % and 3 of 5 are within 10 %');
select is((select array_agg(e ->> 'status' order by (e ->> 'weeks')::int) from jsonb_array_elements(tests.r('main') -> 'forecast_reliability') e),
  array['measured', 'no_data', 'no_data'], 'no week-4 or week-13 check falls in the period');

select is(tests.r('main') -> 'ai_grounded' -> 'all' ->> 'part' || '/' || (tests.r('main') -> 'ai_grounded' -> 'all' ->> 'whole'), '3/5',
  'grounded answers: 3 of 5 numeric and regulatory model answers');
select is(tests.r('main') -> 'ai_grounded' -> 'numeric', '{"status":"too_few"}', 'three businesses are too few: no figure, not even the count');
select is(tests.r('main') -> 'ai_grounded' -> 'review' ->> 'status', 'review_needed', 'the independent review of a sample is still to come');

select is(tests.r('week') -> 'retention' -> 'weeks' -> 0 ->> 'part' || '/' || (tests.r('week') -> 'retention' -> 'weeks' -> 0 ->> 'whole'), '3/6',
  'retention: of six businesses with a reason in the four weeks before, three came back with one in the week');
select is(jsonb_array_length(tests.r('week') -> 'retention' -> 'weeks'), 1, 'a seven-day period starting on Sunday is one week');

select is(tests.r('main') -> 'compliance_accuracy' ->> 'status', 'review_needed', 'compliance accuracy needs expert review');

select is(tests.r('main') -> 'support_burden' -> 'import_failures' ->> 'per_100', '33.3', 'two failed imports for six active businesses');
select is(tests.r('main') -> 'support_burden' -> 'document_failures' ->> 'per_100', '16.7', 'one document could not be read');
select is(tests.r('main') -> 'support_burden' -> 'open_data_issues' ->> 'count', '2', 'open data-quality actions; resolved ones and other rules do not count');

select is(tests.r('main') ->> 'version', 'pilot-kpi-v2-proposed', 'the method is versioned');

select * from finish();
rollback;
