-- W3b-05: recorded applicability results keep their history, change only when the facts or the
-- rule in force change, raise one action per topic, and stay inside the organization. The staff
-- dry run sees answers, never organizations.
begin;
create extension if not exists pgtap with schema extensions;

select plan(24);

create schema tests;
grant usage on schema tests to authenticated, service_role;
create function tests.act_as(p_user uuid) returns void language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on function tests.act_as(uuid) to authenticated;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
values ('00000000-0000-0000-0000-000000000000', '5e000000-0000-4000-a000-000000000031', 'authenticated', 'authenticated', 'rules.dry@staff.example.test', '', now(), '{}', '{}', now(), now(), '', '', '', '');
insert into platform_staff (user_id, roles) values ('5e000000-0000-4000-a000-000000000031', array['rules_admin']);

-- A TEST_ rule in force, and an amendment drafted for the dry run.
insert into legal_topics (code, domain, title_en, title_ar) values ('test.applicability', 'other', 'TEST_ Topic', 'TEST_ موضوع');
insert into legal_sources (authority_en, authority_ar, title_en, title_ar, official_url, category, review_state, reviewed_by, reviewed_at)
values ('TEST_ Authority', 'TEST_ جهة', 'TEST_ Source', 'TEST_ مصدر', 'https://test.example.jo/applicability', 'other', 'approved', '5e000000-0000-4000-a000-000000000031', now());
create temp table ids (name text primary key, id uuid);
grant select on ids to authenticated, service_role;
insert into ids select 'topic', id from legal_topics where code = 'test.applicability';
insert into ids select 'source', id from legal_sources where official_url = 'https://test.example.jo/applicability';
insert into legal_rule_versions (topic_id, version, state, effective_from, applicability, summary_en, summary_ar, source_ids, author_id, published_at)
select (select id from ids where name = 'topic'), 1, 'published', '2026-01-01',
  '{"all":[{"fact":"income_tax.registered","op":"eq","value":true},{"fact":"jofotara.status","op":"eq","value":"registered_active"}]}',
  'TEST_', 'TEST_', array[(select id from ids where name = 'source')], '5e000000-0000-4000-a000-000000000031', now();
insert into ids select 'v1', id from legal_rule_versions where topic_id = (select id from ids where name = 'topic') and version = 1;
insert into legal_rule_versions (topic_id, version, state, effective_from, applicability, summary_en, summary_ar, source_ids, author_id)
select (select id from ids where name = 'topic'), 2, 'draft', (now() at time zone 'Asia/Amman')::date + 10,
  '{"fact":"ssc.registered","op":"eq","value":true}', 'TEST_', 'TEST_', array[(select id from ids where name = 'source')], '5e000000-0000-4000-a000-000000000031';
insert into ids select 'v2', id from legal_rule_versions where topic_id = (select id from ids where name = 'topic') and version = 2;

create function tests.row(p_result text, p_digest text, p_missing text[] default '{}', p_version text default 'v1') returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object(
    'topic_id', (select id from ids where name = 'topic'), 'rule_version_id', (select id from ids where name = p_version),
    'engine_version', 'app-1.0.0', 'result', p_result, 'reasons', '[]'::jsonb, 'missing_facts', to_jsonb(p_missing), 'facts_digest', p_digest));
$$;
grant execute on function tests.row(text, text, text[], text) to service_role;

create temp table sme_orgs as select count(*)::int as n from organizations o where sme_enabled(o.id) and not o.is_demo;
grant select on sme_orgs to authenticated;

select has_table('public', 'sme_applicability_evaluations', 'results are recorded with their history');

-- ── The screen's inputs ─────────────────────────────────────
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select sme_set_fact('00000000-0000-4000-a000-00000000000a', 'income_tax.registered', 'true', 'known', null, 'app-fact-1');
select sme_set_fact('00000000-0000-4000-a000-00000000000a', 'employees.count', '3', 'known', null, 'app-fact-2');
select is(sme_compliance_facts('00000000-0000-4000-a000-00000000000a') #>> '{facts,income_tax.registered,status}', 'known',
  'members who read compliance get the owner''s answers');
select tests.act_as('b0000000-0000-4000-b000-000000000001');
select throws_ok($$ select sme_compliance_facts('00000000-0000-4000-a000-00000000000a') $$, 'P0001', 'ACCESS_DENIED',
  'another organization''s owner cannot read them');
select throws_ok($$ select sme_record_applicability_worker('00000000-0000-4000-a000-00000000000a', tests.row('applies', repeat('1', 64))) $$,
  '42501', null, 'a signed-in user cannot record results; only the worker can');

-- ── Recording ───────────────────────────────────────────────
reset role;
set local role service_role;
select is(sme_record_applicability_worker('00000000-0000-4000-a000-00000000000a',
  tests.row('needs_confirmation', repeat('1', 64), array['jofotara.status'])), '{"recorded":1,"changed":1}'::jsonb,
  'a first result is recorded and counts as a change');
reset role;
select is((select severity || ' ' || title_key || ' ' || (params ->> 'count') from sme_actions
           where org_id = '00000000-0000-4000-a000-00000000000a' and dedupe_key = 'compliance:test.applicability'),
  'info compliance.action.check.title 1', 'an open question raises a "check whether it applies" action');
select is((select count(*)::int from sme_outbox where event_type = 'ApplicabilityEvaluated' and org_id = '00000000-0000-4000-a000-00000000000a'
           and payload ->> 'ruleVersionId' = (select id from ids where name = 'v1')::text), 1, 'and emits ApplicabilityEvaluated');

set local role service_role;
select is(sme_record_applicability_worker('00000000-0000-4000-a000-00000000000a',
  tests.row('needs_confirmation', repeat('1', 64), array['jofotara.status'])), '{"recorded":0,"changed":0}'::jsonb,
  'the same result from the same facts records nothing');
select is(sme_record_applicability_worker('00000000-0000-4000-a000-00000000000a',
  tests.row('needs_confirmation', repeat('2', 64), array['jofotara.status'])), '{"recorded":1,"changed":0}'::jsonb,
  'new facts with the same result are recorded but notify nobody');
reset role;
select is((select count(*)::int from sme_outbox where event_type = 'ApplicabilityEvaluated' and org_id = '00000000-0000-4000-a000-00000000000a'
           and payload ->> 'ruleVersionId' = (select id from ids where name = 'v1')::text), 1, 'so no second event');
select is((select count(*)::int from sme_applicability_evaluations where org_id = '00000000-0000-4000-a000-00000000000a'
           and topic_id = (select id from ids where name = 'topic') and superseded_at is null), 1, 'one current result per topic');

update sme_actions set status = 'dismissed', decided_at = now() where org_id = '00000000-0000-4000-a000-00000000000a' and dedupe_key = 'compliance:test.applicability';
set local role service_role;
select is((sme_record_applicability_worker('00000000-0000-4000-a000-00000000000a', tests.row('applies', repeat('3', 64))) ->> 'changed')::int, 1,
  'a different result is a change');
reset role;
select is((select status || ' ' || severity || ' ' || title_key from sme_actions
           where org_id = '00000000-0000-4000-a000-00000000000a' and dedupe_key = 'compliance:test.applicability'),
  'open warning compliance.action.applies.title', 'it reopens the action as "it applies", even after a dismissal');

set local role service_role;
select sme_record_applicability_worker('00000000-0000-4000-a000-00000000000a', tests.row('does_not_apply', repeat('4', 64)));
reset role;
select is((select status || ' ' || decision_reason from sme_actions
           where org_id = '00000000-0000-4000-a000-00000000000a' and dedupe_key = 'compliance:test.applicability'),
  'resolved condition_cleared', 'when it no longer applies the action resolves by itself');
select is((select count(*)::int from sme_applicability_evaluations where org_id = '00000000-0000-4000-a000-00000000000a'
           and topic_id = (select id from ids where name = 'topic')), 4, 'every earlier result is kept');

set local role service_role;
select throws_ok($$ select sme_record_applicability_worker('00000000-0000-4000-a000-00000000000a', tests.row('applies', repeat('5', 64), '{}', 'v2')) $$,
  'P0001', 'VALIDATION_FAILED', 'only the version in force today can be recorded');
select throws_ok($$ select sme_record_applicability_worker('00000000-0000-4000-a000-00000000000a', tests.row('applies', repeat('5', 64), array['ssc.registered'])) $$,
  'P0001', 'VALIDATION_FAILED', 'a decided result names no missing facts');
select throws_ok($$ select sme_record_applicability_worker('00000000-0000-4000-a000-00000000000a', tests.row('needs_confirmation', repeat('5', 64), array['revenue.annual'])) $$,
  'P0001', 'VALIDATION_FAILED', 'missing facts are real fact keys');
reset role;

-- ── Tenancy ─────────────────────────────────────────────────
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select is((select count(*)::int from sme_applicability_evaluations where topic_id = (select id from ids where name = 'topic')), 4,
  'the owner reads their own history');
select tests.act_as('b0000000-0000-4000-b000-000000000001');
select is((select count(*)::int from sme_applicability_evaluations where org_id = '00000000-0000-4000-a000-00000000000a'), 0,
  'another organization reads none of it');

-- ── Staff dry run ───────────────────────────────────────────
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select throws_ok(format($$ select rule_impact_inputs(%L) $$, (select id from ids where name = 'v2')), 'P0001', 'ACCESS_DENIED',
  'an organization owner cannot run the dry run');
select tests.act_as('5e000000-0000-4000-a000-000000000031');
create temp table impact as select rule_impact_inputs((select id from ids where name = 'v2')) as j;
select is((select j -> 'current_applicability' -> 'all' -> 0 ->> 'fact' from impact), 'income_tax.registered', 'the dry run compares with the condition in force');
select is((select jsonb_array_length(j -> 'fact_sets') from impact),
  (select n from sme_orgs), 'one answer set per SME organization, sample ones excluded');
select ok((select bool_and(k in ('income_tax.registered', 'jofotara.status', 'ssc.registered'))
           from impact, jsonb_array_elements(j -> 'fact_sets') s, jsonb_object_keys(s) k),
  'answer sets hold only the facts the two conditions read, and no organization id');

select * from finish();
rollback;
