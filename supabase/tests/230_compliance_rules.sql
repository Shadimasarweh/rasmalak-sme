-- W3b-04: the Jordan source register and rule versions. Four eyes, checked sources, and
-- publication that never rewrites the past (CMP-S02); businesses read only what is published.
begin;
create extension if not exists pgtap with schema extensions;

select plan(37);

create schema tests;
grant usage on schema tests to authenticated;
create function tests.add_user(p_id uuid, p_email text, p_name text default null) returns void language sql as $$
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', p_id, 'authenticated', 'authenticated', p_email, '', now(), '{}',
    case when p_name is null then '{}'::jsonb else jsonb_build_object('full_name', p_name) end, now(), now(), '', '', '', '');
$$;
create function tests.act_as(p_user uuid) returns void language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on function tests.act_as(uuid) to authenticated;

-- Author (rules admin), legal reviewer, and a second legal reviewer who also writes.
select tests.add_user('5e000000-0000-4000-a000-000000000021', 'rules.admin@staff.example.test');
select tests.add_user('5e000000-0000-4000-a000-000000000022', 'legal.reviewer@staff.example.test', 'Lina Reviewer');
insert into platform_staff (user_id, roles) values
  ('5e000000-0000-4000-a000-000000000021', array['rules_admin']),
  ('5e000000-0000-4000-a000-000000000022', array['legal_reviewer']);

-- ── Seeds ───────────────────────────────────────────────────
select is((select count(*)::int from legal_sources where review_state = 'unreviewed'), 10, 'the ten blueprint source families are seeded, unchecked');
select is((select count(*)::int from legal_topics where code like 'jo.%'), 8, 'the eight MVP topics are seeded');
select is((select count(*)::int from legal_rule_versions), 0, 'no rule version is seeded (R16)');
select is((select param_units from legal_topics where code = 'jo.ssc'),
  '{"jo.ssc.employer_rate":"percent","jo.ssc.wage_cap_monthly":"money_minor"}'::jsonb, 'topics name the figures calculators read');

set local role authenticated;

-- ── Sources ─────────────────────────────────────────────────
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select throws_ok($$ select legal_source_create('{"authority_en":"X Authority","authority_ar":"جهة","title_en":"Title","title_ar":"عنوان","official_url":"https://x.example.jo/","category":"tax"}') $$,
  'P0001', 'ACCESS_DENIED', 'an organization owner cannot add a source');
select is((select count(*)::int from legal_sources), 0, 'a business sees no unchecked source');

select tests.act_as('5e000000-0000-4000-a000-000000000021');
create temp table src as select legal_source_create('{"authority_en":"Test Authority","authority_ar":"جهة اختبار","title_en":"TEST_ source","title_ar":"مصدر اختبار","official_url":"https://test.example.jo/rules","category":"ssc"}') as id;
select throws_ok($$ select legal_source_create('{"authority_en":"Test Authority","authority_ar":"جهة اختبار","title_en":"Again","title_ar":"مرة أخرى","official_url":"https://test.example.jo/rules","category":"ssc"}') $$,
  'P0001', 'VALIDATION_FAILED', 'the same official address cannot be registered twice');
select throws_ok($$ select legal_source_create('{"authority_en":"Test Authority","authority_ar":"جهة اختبار","title_en":"Plain","title_ar":"عادي","official_url":"http://test.example.jo/x","category":"ssc"}') $$,
  'P0001', 'VALIDATION_FAILED', 'an official address must use https');
select throws_ok(format($$ select legal_source_approve(%L) $$, (select id from src)), 'P0001', 'ACCESS_DENIED', 'only a legal reviewer approves a source');

-- ── Drafts ──────────────────────────────────────────────────
create temp table v as select (rule_version_save_draft('jo.ssc', null, jsonb_build_object(
  'effective_from', '2026-01-01', 'summary_en', 'Employers pay a share of each wage.', 'summary_ar', 'يدفع صاحب العمل حصة من كل أجر.',
  'applicability', '{"all":[{"fact":"employees.count","op":"gte","value":1}]}'::jsonb,
  'parameters', '{"jo.ssc.employer_rate":{"value":"10","unit":"percent"}}'::jsonb,
  'source_ids', jsonb_build_array((select id from src)))) ->> 'version_id')::uuid as id;
select is((select version from legal_rule_versions where id = (select id from v)), 1, 'the first draft of a topic is version 1');
select throws_ok(format($$ select rule_version_save_draft('jo.ssc', null, '{"effective_from":"2026-01-01","summary_en":"x","summary_ar":"س","applicability":{"all":[]},"parameters":{"jo.gst.standard_rate":{"value":"16","unit":"percent"}},"source_ids":[%I]}') $$, (select id from src)),
  'P0001', 'VALIDATION_FAILED', 'a version cannot carry another topic''s figures');
select throws_ok(format($$ select rule_version_save_draft('jo.ssc', null, '{"effective_from":"2026-01-01","summary_en":"x","summary_ar":"س","applicability":{"all":[]},"parameters":{"jo.ssc.wage_cap_monthly":{"value":"10.5","unit":"money_minor"}},"source_ids":[%I]}') $$, (select id from src)),
  'P0001', 'VALIDATION_FAILED', 'money figures are whole minor units');
select throws_ok($$ select rule_version_save_draft('jo.ssc', null, '{"effective_from":"2026-01-01","summary_en":"x","summary_ar":"س","applicability":{"all":[]},"source_ids":[]}') $$,
  'P0001', 'VALIDATION_FAILED', 'a version rests on at least one source');

select tests.act_as('5e000000-0000-4000-a000-000000000022');
select throws_ok(format($$ select rule_version_save_draft(null, %L, '{"effective_from":"2026-01-01","summary_en":"x","summary_ar":"س","applicability":{"all":[]},"source_ids":[%I]}') $$, (select id from v), (select id from src)),
  'P0001', 'ACCESS_DENIED', 'only the author edits a draft');

-- ── Review and publication ──────────────────────────────────
select tests.act_as('5e000000-0000-4000-a000-000000000021');
select lives_ok(format($$ select rule_version_submit(%L) $$, (select id from v)), 'the author sends the draft for review');
select throws_ok(format($$ select rule_version_approve(%L) $$, (select id from v)), 'P0001', 'ACCESS_DENIED', 'a rules admin is not a legal reviewer');

select tests.act_as('5e000000-0000-4000-a000-000000000022');
select lives_ok(format($$ select rule_version_approve(%L, 'Checked against the law.') $$, (select id from v)), 'a legal reviewer who did not write it approves it');
select is((select reviewer_name from legal_rule_versions where id = (select id from v)), 'Lina Reviewer', 'the reviewer''s name is kept for businesses to see');

select tests.act_as('5e000000-0000-4000-a000-000000000021');
select throws_ok(format($$ select rule_version_publish(%L) $$, (select id from v)), 'P0001', 'RULE_NOT_VERIFIED', 'a version citing an unchecked source cannot be published');

select tests.act_as('5e000000-0000-4000-a000-000000000022');
select lives_ok(format($$ select legal_source_approve(%L) $$, (select id from src)), 'the legal reviewer checks the source');
select ok((select reviewed_by = '5e000000-0000-4000-a000-000000000022' and reviewed_at is not null from legal_sources where id = (select id from src)),
  'approval records who checked the address and when');

select tests.act_as('5e000000-0000-4000-a000-000000000021');
select is(rule_version_publish((select id from v)) ->> 'state', 'published', 'the rules admin publishes version 1');

-- calculators read published figures only, with an inclusive end date
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select is((select p -> 'value' from jsonb_array_elements(sme_calc_context('00000000-0000-4000-a000-00000000000a') -> 'params') p
           where p ->> 'key' = 'jo.ssc.employer_rate'), '"10"'::jsonb, 'calculators read the published employer rate');

-- ── CMP-S02: a future-dated amendment ───────────────────────
select tests.act_as('5e000000-0000-4000-a000-000000000021');
create temp table v2 as select (rule_version_save_draft('jo.ssc', null, jsonb_build_object(
  'effective_from', ((now() at time zone 'Asia/Amman')::date + 30)::text, 'summary_en', 'The employer share changes.', 'summary_ar', 'تتغيّر حصة صاحب العمل.',
  'applicability', '{"all":[{"fact":"employees.count","op":"gte","value":1}]}'::jsonb,
  'parameters', '{"jo.ssc.employer_rate":{"value":"11","unit":"percent"}}'::jsonb,
  'change_note', 'Amendment', 'source_ids', jsonb_build_array((select id from src)))) ->> 'version_id')::uuid as id;
select rule_version_submit((select id from v2));
select tests.act_as('5e000000-0000-4000-a000-000000000022');
select rule_version_approve((select id from v2));
select tests.act_as('5e000000-0000-4000-a000-000000000021');
select is((rule_version_publish((select id from v2)) ->> 'in_force')::boolean, false, 'the amendment is published but not yet in force');

select is((select effective_to from legal_rule_versions where id = (select id from v)), (now() at time zone 'Asia/Amman')::date + 30,
  'version 1 stays in force until the amendment''s date, then ends');
select is((select count(*)::int from legal_rule_versions where topic_id = (select id from legal_topics where code = 'jo.ssc') and state = 'published'), 2,
  'both versions stay published and readable');
select is((select count(*)::int from sme_outbox where event_type = 'RulePublished' and payload ->> 'ruleVersionId' = (select id from v2)::text
           and available_at = (((now() at time zone 'Asia/Amman')::date + 30)::timestamp at time zone 'Asia/Amman')),
  (select count(*)::int from organizations o where sme_enabled(o.id)),
  'every SME organization is flagged for re-evaluation on the amendment''s date');

-- the past is never rewritten
create temp table v3 as select (rule_version_save_draft('jo.ssc', null, jsonb_build_object(
  'effective_from', ((now() at time zone 'Asia/Amman')::date + 10)::text, 'summary_en', 'Out of order.', 'summary_ar', 'خارج الترتيب.',
  'applicability', '{"all":[]}'::jsonb, 'source_ids', jsonb_build_array((select id from src)))) ->> 'version_id')::uuid as id;
select rule_version_submit((select id from v3));
select tests.act_as('5e000000-0000-4000-a000-000000000022');
select rule_version_approve((select id from v3));
select tests.act_as('5e000000-0000-4000-a000-000000000021');
select throws_ok(format($$ select rule_version_publish(%L) $$, (select id from v3)), 'P0001', 'RULE_CONFLICT',
  'a version cannot start before the latest published one');
select throws_ok(format($$ select rule_version_retire(%L, 'Wrong') $$, (select id from v)), 'P0001', 'RULE_CONFLICT',
  'a version already in force cannot be retired');
select lives_ok(format($$ select rule_version_retire(%L, 'Abandoned') $$, (select id from v3)), 'an unpublished version can be retired');

-- retiring the scheduled amendment hands its dates back
select lives_ok(format($$ select rule_version_retire(%L, 'The amendment was withdrawn') $$, (select id from v2)), 'a scheduled amendment can be withdrawn before its date');
select ok((select effective_to is null from legal_rule_versions where id = (select id from v)), 'version 1 is in force again with no end');
select is((select count(*)::int from sme_outbox where event_type = 'RulePublished' and processed_at is null and payload ->> 'ruleVersionId' = (select id from v2)::text), 0,
  'the withdrawn amendment''s re-evaluations are cancelled');

-- ── What businesses see ─────────────────────────────────────
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select is((select count(*)::int from legal_rule_versions), 1, 'a business sees the published version only, not drafts or retired ones');
select is((select count(*)::int from legal_sources), 1, 'a business sees checked sources only');

reset role;
select throws_ok(format($$ update legal_rule_versions set state = 'published', effective_from = '2026-06-01' where id = %L $$, (select id from v3)),
  '23P01', null, 'published versions of a topic can never overlap');
select is((select count(*)::int from sme_audit_events where org_id is null
           and subject_id in ((select id from src), (select id from v), (select id from v2), (select id from v3))), 15,
  'every change to sources and rule versions is audited');

select * from finish();
rollback;
