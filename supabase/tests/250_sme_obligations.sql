-- W3b-06: checklist items from reviewed rules and from the owner, their dates and reminders. Only
-- a reviewed rule's own date is verified; estimates never remind; done is the owner's record.
begin;
create extension if not exists pgtap with schema extensions;

select plan(31);

create schema tests;
grant usage on schema tests to authenticated, service_role;
create function tests.act_as(p_user uuid) returns void language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on function tests.act_as(uuid) to authenticated;

create temp table ids (name text primary key, id uuid);
create temp table v (name text primary key, value text);
grant select on ids, v to authenticated, service_role;

-- TEST_ rules in force: one with a reviewer's annual template, one without.
insert into legal_sources (authority_en, authority_ar, title_en, title_ar, official_url, category, review_state, reviewed_by, reviewed_at)
values ('TEST_ Authority', 'TEST_ جهة', 'TEST_ Source', 'TEST_ مصدر', 'https://test.example.jo/obligations', 'other', 'approved', 'b0000000-0000-4000-b000-000000000001', now());
insert into legal_topics (code, domain, title_en, title_ar) values ('test.obligation', 'other', 'TEST_ Topic', 'TEST_ موضوع'), ('test.no_template', 'other', 'TEST_ Other', 'TEST_ آخر');
insert into ids select 'topic', id from legal_topics where code = 'test.obligation';
insert into legal_rule_versions (topic_id, version, state, effective_from, applicability, summary_en, summary_ar, source_ids, author_id, obligation_template)
select t.id, 1, 'published', '2026-01-01', '{"all":[]}', 'TEST_', 'TEST_',
  array[(select id from legal_sources where official_url = 'https://test.example.jo/obligations')], 'b0000000-0000-4000-b000-000000000001',
  case when t.code = 'test.obligation'
    then '{"title_en":"TEST_ Annual filing","title_ar":"TEST_ إقرار سنوي","priority":"high","schedule":{"kind":"annual","month":12,"day":31}}'::jsonb end
from legal_topics t where t.code in ('test.obligation', 'test.no_template');
insert into ids select 'rule', id from legal_rule_versions where topic_id = (select id from ids where name = 'topic');
insert into ids select 'rule_plain', v.id from legal_rule_versions v join legal_topics t on t.id = v.topic_id where t.code = 'test.no_template';
insert into v values ('today', ((now() at time zone 'Asia/Amman')::date)::text);
insert into v values ('first_due', (sme_obligation_next_due('{"kind":"annual","month":12,"day":31}', (now() at time zone 'Asia/Amman')::date, null))::text);

create function tests.eval(p_result text, p_digest text) returns jsonb language sql as $$
  select jsonb_build_object('result', p_result, 'engine_version', 'app-1.0.0', 'reasons', '[]'::jsonb, 'missing_facts', '[]'::jsonb, 'facts_digest', p_digest);
$$;
grant execute on function tests.eval(text, text) to authenticated, service_role;

-- ── Dates ───────────────────────────────────────────────────
select is(sme_obligation_next_due('{"kind":"annual","month":2,"day":31}', '2027-01-10', null), '2027-02-28'::date, 'an annual day past the month''s end falls on its last day');
select is(sme_obligation_next_due('{"kind":"annual","month":1,"day":5}', '2027-03-01', null), '2028-01-05'::date, 'a date already passed this year moves to next year');
select is(sme_obligation_next_due('{"kind":"monthly","day":15}', '2027-03-20', null), '2027-04-15'::date, 'a monthly date already passed moves to next month');
select is(sme_obligation_next_due('{"kind":"once","date":"2027-01-01"}', '2027-02-01', null), null::date, 'a one-off date in the past gives nothing');
select is(sme_obligation_next_due('{"kind":"annual","month":6,"day":1}', '2027-01-01', '2027-05-01'), null::date, 'no date after the rule version ends');
select ok(not sme_obligation_template_valid('{"title_en":"TEST_","title_ar":"TEST_","priority":"high"}'), 'a template needs a schedule');

-- ── From a rule ─────────────────────────────────────────────
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
create temp table r1 as select sme_create_rule_obligation('00000000-0000-4000-a000-00000000000a', (select id from ids where name = 'rule'),
  tests.eval('applies', repeat('a', 64)), null, 'obl-1') as j;
select is((select status || ' ' || due_basis || ' ' || priority || ' ' || (due_date = (select value::date from v where name = 'first_due'))::text
           from sme_obligations where id = (select (j ->> 'obligation_id')::uuid from r1)),
  'needs_confirmation verified_rule high true', 'a rule that applies, with a reviewer''s template, gives an item on the rule''s date, waiting for the owner');
select is((select result from sme_applicability_evaluations where org_id = '00000000-0000-4000-a000-00000000000a'
           and topic_id = (select id from ids where name = 'topic') and superseded_at is null), 'applies', 'and records the evaluation it came from');
select is((sme_create_rule_obligation('00000000-0000-4000-a000-00000000000a', (select id from ids where name = 'rule'),
  tests.eval('applies', repeat('a', 64)), null, 'obl-1b') ->> 'obligation_id')::uuid, (select (j ->> 'obligation_id')::uuid from r1),
  'asking again for the same date gives the same item');
select throws_ok(format($$ select sme_create_rule_obligation('00000000-0000-4000-a000-00000000000a', %L, tests.eval('applies', repeat('a', 64)), null, 'obl-x') $$,
  (select id from ids where name = 'rule_plain')), 'P0001', 'VALIDATION_FAILED', 'a rule without a reviewer''s template gives no item');
select throws_ok(format($$ select sme_create_rule_obligation('00000000-0000-4000-a000-00000000000a', %L, tests.eval('needs_confirmation', repeat('a', 64)), null, 'obl-y') $$,
  (select id from ids where name = 'rule')), 'P0001', 'VALIDATION_FAILED', 'nor does a rule that does not apply');

-- ── Confirming ──────────────────────────────────────────────
select throws_ok(format($$ select sme_confirm_obligation('00000000-0000-4000-a000-00000000000a', %L,
  jsonb_build_object('due_date', (select value::date + 1 from v where name = 'first_due'), 'due_basis', 'verified_rule'), null, 'c-1') $$,
  (select (j ->> 'obligation_id')::uuid from r1)), 'P0001', 'VALIDATION_FAILED', 'another date cannot be called the verified one');
select is(sme_confirm_obligation('00000000-0000-4000-a000-00000000000a', (select (j ->> 'obligation_id')::uuid from r1),
  jsonb_build_object('due_date', (select value from v where name = 'first_due'), 'due_basis', 'verified_rule', 'reminder_offsets_days', '[7,1]'::jsonb), null, 'c-2') ->> 'status',
  'scheduled', 'the owner confirms the rule''s date and the reminders');

-- ── The owner's own items ───────────────────────────────────
create temp table own as select
  sme_create_owner_obligation('00000000-0000-4000-a000-00000000000a', jsonb_build_object('title', 'TEST_ dated', 'due_date', (select value::date + 1 from v where name = 'today'), 'reminder_offsets_days', '[1]'::jsonb), null, 'o-1') as dated,
  sme_create_owner_obligation('00000000-0000-4000-a000-00000000000a', jsonb_build_object('title', 'TEST_ estimate', 'due_date', (select value::date + 1 from v where name = 'today'), 'due_basis', 'estimated'), null, 'o-2') as estimate,
  sme_create_owner_obligation('00000000-0000-4000-a000-00000000000a', jsonb_build_object('title', 'TEST_ caught up', 'due_date', (select value::date + 1 from v where name = 'today')), null, 'o-3') as missed,
  sme_create_owner_obligation('00000000-0000-4000-a000-00000000000a', '{"title":"TEST_ undated"}', null, 'o-4') as undated;
grant select on own to service_role;
select is((select status || ' ' || due_basis from sme_obligations where id = (select (dated ->> 'obligation_id')::uuid from own)), 'scheduled owner_entered',
  'an owner''s dated item is scheduled on their date');
select is((select status from sme_obligations where id = (select (undated ->> 'obligation_id')::uuid from own)), 'needs_confirmation', 'an undated one waits for a date');
select is((select reminder_offsets_days from sme_obligations where id = (select (missed ->> 'obligation_id')::uuid from own)), '{7,1}'::int[], 'reminders default to a week and a day before');
select throws_ok($$ select sme_create_owner_obligation('00000000-0000-4000-a000-00000000000a', '{"title":"TEST_ x","due_date":"2027-01-01","due_basis":"verified_rule"}', null, 'o-5') $$,
  'P0001', 'VALIDATION_FAILED', 'an owner''s date is never "verified"');
select tests.act_as('b0000000-0000-4000-b000-000000000001');
select throws_ok($$ select sme_create_owner_obligation('00000000-0000-4000-a000-00000000000a', '{"title":"TEST_ x"}', null, 'o-6') $$,
  'P0001', 'ACCESS_DENIED', 'another organization''s owner cannot add items');
select is((select count(*)::int from sme_obligations where org_id = '00000000-0000-4000-a000-00000000000a'), 0, 'or see them');

-- ── Reminders ───────────────────────────────────────────────
select throws_ok($$ select * from sme_obligation_reminders_claim(current_date) $$, '42501', null, 'only the worker claims reminders');
reset role;
set local role service_role;
create temp table sent as select * from sme_obligation_reminders_claim((select value::date from v where name = 'today'));
select set_eq($$ select title_en from sent where org_id = '00000000-0000-4000-a000-00000000000a' and title_en like 'TEST_%' $$,
  array['TEST_ dated', 'TEST_ caught up'], 'dated items remind on their offsets; estimates and far-off dates do not');
select is((select count(*)::int from sme_obligation_reminders where obligation_id = (select (missed ->> 'obligation_id')::uuid from own)), 2,
  'after a missed week a single reminder catches up and both offsets are marked sent');
select is((select count(*)::int from sme_obligation_reminders_claim((select value::date from v where name = 'today')) c where c.title_en like 'TEST_%'), 0,
  'claiming again the same day sends nothing');
reset role;

-- ── Done, dismissed, superseded ─────────────────────────────
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select is(sme_complete_obligation('00000000-0000-4000-a000-00000000000a', (select (j ->> 'obligation_id')::uuid from r1), '{"note":"TEST_ done"}', null, 'd-1') ->> 'status',
  'completed', 'the owner marks the rule''s item done');
select throws_ok(format($$ select sme_complete_obligation('00000000-0000-4000-a000-00000000000a', %L, '{}', null, 'd-2') $$, (select (j ->> 'obligation_id')::uuid from r1)),
  'P0001', 'VALIDATION_FAILED', 'a done item cannot be done again');
create temp table r2 as select sme_create_rule_obligation('00000000-0000-4000-a000-00000000000a', (select id from ids where name = 'rule'),
  tests.eval('applies', repeat('a', 64)), null, 'obl-2') as j;
select ok((select (j ->> 'due_date')::date from r2) > (select value::date from v where name = 'first_due'), 'the next item starts after the one done');
select throws_ok(format($$ select sme_dismiss_obligation('00000000-0000-4000-a000-00000000000a', %L, ' ', null, 'x-1') $$, (select (undated ->> 'obligation_id')::uuid from own)),
  'P0001', 'VALIDATION_FAILED', 'dismissing needs a reason');
select is(sme_dismiss_obligation('00000000-0000-4000-a000-00000000000a', (select (undated ->> 'obligation_id')::uuid from own), 'TEST_ not ours', null, 'x-2') ->> 'status',
  'dismissed', 'with one it is dismissed');

reset role;
set local role service_role;
select sme_record_applicability_worker('00000000-0000-4000-a000-00000000000a', jsonb_build_array(
  tests.eval('does_not_apply', repeat('b', 64)) || jsonb_build_object('topic_id', (select id from ids where name = 'topic'), 'rule_version_id', (select id from ids where name = 'rule'))));
reset role;
select is((select status from sme_obligations where id = (select (j ->> 'obligation_id')::uuid from r2)), 'superseded', 'when the rule stops applying, its open item is superseded');
select is((select status from sme_obligations where id = (select (j ->> 'obligation_id')::uuid from r1)), 'completed', 'and the one done stays done');
select is((select count(*)::int from sme_audit_events where org_id = '00000000-0000-4000-a000-00000000000a' and subject_type = 'sme_obligation'
           and action in ('obligation.created', 'obligation.confirmed', 'obligation.completed', 'obligation.dismissed')
           and subject_id in ((select (j ->> 'obligation_id')::uuid from r1), (select (j ->> 'obligation_id')::uuid from r2), (select (undated ->> 'obligation_id')::uuid from own))), 6,
  'creating, confirming, completing and dismissing are audited');

select * from finish();
rollback;
