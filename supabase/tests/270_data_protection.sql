-- W3b-08 (F5.09): every tenant table is classified for the owner's export; only the owner exports;
-- deletion requests wait on hold; consent revocation applies at once; the notice is public.
begin;
create extension if not exists pgtap with schema extensions;

select plan(29);

create schema tests;
grant usage on schema tests to authenticated, anon;
create function tests.act_as(p_user uuid) returns void language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on function tests.act_as(uuid) to authenticated;

-- join.me becomes a viewer in Org A: a member who is not the owner.
insert into org_members (org_id, user_id, role) values ('00000000-0000-4000-a000-00000000000a', 'e0000000-0000-4000-e000-000000000001', 'viewer');

-- ── The export register ─────────────────────────────────────
select is_empty(
  $$ select c.table_name::text from information_schema.columns c
       join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public' and c.column_name = 'org_id' and t.table_type = 'BASE TABLE'
     except select table_name from sme_data_export_tables() $$,
  'every table with an org_id is either exported or excluded with a reason');
select is_empty(
  $$ select unnest(array['crm_deal_stage_history', 'crm_document_versions', 'event_sync_map'])
     except select table_name from sme_data_export_tables() where parent_table is not null $$,
  'tables reached through a parent are classified too');
select is_empty(
  $$ select table_name from sme_data_export_tables() where to_regclass('public.' || table_name) is null
     union all
     select table_name from sme_data_export_tables() where not included and reason is null
     union all
     select table_name from sme_data_export_tables() where included and (order_by is null or grp is null) $$,
  'every listed table exists, every exclusion has a reason, every exported table has a group and an order');
select is_empty(
  $$ select t.table_name || '.' || col
       from sme_data_export_tables() t,
            unnest(t.omit_columns || coalesce(array[t.org_column], '{}') || string_to_array(coalesce(t.order_by, ''), ',')) col
      where col <> '' and not exists (select 1 from information_schema.columns c
                                       where c.table_schema = 'public' and c.table_name = t.table_name and c.column_name = col) $$,
  'every named column exists');
select is_empty(
  $$ select t.table_name
       from sme_data_export_tables() t
       join information_schema.table_constraints tc on tc.table_schema = 'public' and tc.table_name = t.table_name and tc.constraint_type = 'PRIMARY KEY'
       join information_schema.key_column_usage k on k.constraint_schema = tc.constraint_schema and k.constraint_name = tc.constraint_name
      where t.included and k.column_name <> all (string_to_array(t.order_by, ',') || array['org_id']) $$,
  'every exported table pages by its primary key within the organization');
select is_empty(
  $$ select table_name from sme_data_export_tables() t
      where included and exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = t.table_name
                                   and c.column_name in ('access_token', 'refresh_token', 'secret', 'key_hash', 'token_hash')
                                   and c.column_name <> all (t.omit_columns)) $$,
  'no exported table carries a credential column');

select ok(not has_table_privilege('authenticated', 'sme_data_requests', 'insert')
          and not has_table_privilege('authenticated', 'sme_data_requests', 'update')
          and not has_table_privilege('authenticated', 'sme_data_requests', 'delete'),
  'requests change only through the RPCs (R10)');

-- ── Export: the owner only ──────────────────────────────────
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select ok((select jsonb_array_length(sme_data_export_manifest('00000000-0000-4000-a000-00000000000a') -> 'tables') > 50)
          and sme_data_export_manifest('00000000-0000-4000-a000-00000000000a') -> 'excluded' @> '[{"table":"service_connections","reason":"credentials"}]',
  'the owner gets the list of what an export reads and what it leaves out');

select tests.act_as('e0000000-0000-4000-e000-000000000001');
select throws_ok($$ select sme_data_export_manifest('00000000-0000-4000-a000-00000000000a') $$, 'P0001', 'ACCESS_DENIED',
  'a member who is not the owner cannot export');
select throws_ok($$ select sme_record_data_export('00000000-0000-4000-a000-00000000000a', '{"sme_transactions":1}', repeat('a', 64), null, 'x-1') $$,
  'P0001', 'ACCESS_DENIED', 'nor record one');

select tests.act_as('b0000000-0000-4000-b000-000000000001');
select throws_ok($$ select sme_data_export_manifest('00000000-0000-4000-a000-00000000000a') $$, 'P0001', 'ACCESS_DENIED',
  'another organization''s owner cannot export this one');

select tests.act_as('a0000000-0000-4000-a000-000000000001');
create temp table e1 as
  select sme_record_data_export('00000000-0000-4000-a000-00000000000a', '{"sme_transactions":3,"crm_contacts":1}', repeat('a', 64), null, 'export-1') as j;
select is((select status || '/' || kind || '/' || (details -> 'tables' ->> 'sme_transactions') from sme_data_requests
            where id = (select (j ->> 'request_id')::uuid from e1)), 'completed/export/3',
  'an export is kept as a completed request with its row counts');
select is((select count(*)::int from sme_audit_events where action = 'data.exported' and subject_id = (select (j ->> 'request_id')::uuid from e1)), 1,
  'and audited (R12)');
select is(sme_record_data_export('00000000-0000-4000-a000-00000000000a', '{"sme_transactions":3,"crm_contacts":1}', repeat('a', 64), null, 'export-1'),
  (select j from e1), 'retrying the same export records it once');
select throws_ok($$ select sme_record_data_export('00000000-0000-4000-a000-00000000000a', '{"api_keys":1}', repeat('a', 64), null, 'export-2') $$,
  'P0001', 'VALIDATION_FAILED', 'an export cannot claim a table the register leaves out');

-- ── Deletion requests ───────────────────────────────────────
select tests.act_as('e0000000-0000-4000-e000-000000000001');
create temp table d1 as select sme_data_request_create('00000000-0000-4000-a000-00000000000a', 'personal', 'Please delete my data', null, 'del-1') as j;
select is((select j ->> 'status' || '/' || (j ->> 'hold_reason') from d1), 'on_hold/retention_policy_pending',
  'a deletion request waits for the retention policy');
select throws_ok($$ select sme_data_request_create('00000000-0000-4000-a000-00000000000a', 'organization', null, null, 'del-2') $$,
  'P0001', 'ACCESS_DENIED', 'only the owner asks for the organization''s data to be deleted');
select throws_ok($$ select sme_data_request_create('00000000-0000-4000-a000-00000000000a', 'personal', null, null, 'del-3') $$,
  'P0001', 'VALIDATION_FAILED', 'one open personal request at a time');

select tests.act_as('a0000000-0000-4000-a000-000000000001');
select is(sme_data_request_create('00000000-0000-4000-a000-00000000000a', 'organization', null, null, 'del-4') ->> 'scope', 'organization',
  'the owner can');
select is((select count(*)::int from sme_audit_events where action = 'data.deletion_requested' and org_id = '00000000-0000-4000-a000-00000000000a'), 2,
  'each request is audited');
select is((select count(*)::int from sme_data_requests where org_id = '00000000-0000-4000-a000-00000000000a'), 3,
  'the owner sees every request in the organization');
select throws_ok(format($$ select sme_data_request_withdraw(%L, null) $$, (select j ->> 'id' from d1)), 'P0001', 'NOT_FOUND',
  'only the person who asked can withdraw a request');

select tests.act_as('e0000000-0000-4000-e000-000000000001');
select is((select count(*)::int from sme_data_requests), 1, 'a member sees only their own request');
select is(sme_data_request_withdraw((select (j ->> 'id')::uuid from d1), null) ->> 'status', 'withdrawn', 'and can withdraw it');
select throws_ok(format($$ select sme_data_request_withdraw(%L, null) $$, (select j ->> 'id' from d1)), 'P0001', 'VALIDATION_FAILED',
  'a closed request stays closed');

select tests.act_as('b0000000-0000-4000-b000-000000000001');
select is((select count(*)::int from sme_data_requests where org_id = '00000000-0000-4000-a000-00000000000a'), 0,
  'another organization sees none of them');

-- ── Consent revocation applies to the next request ──────────
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select sme_record_consent('00000000-0000-4000-a000-00000000000a', 'ai_processing', 'draft-2026-11', true, null);
select sme_record_consent('00000000-0000-4000-a000-00000000000a', 'ai_processing', 'draft-2026-11', false, null);
select throws_ok($$ select sme_assistant_begin('00000000-0000-4000-a000-00000000000a') $$, 'P0001', 'ACCESS_DENIED',
  'once AI processing is withdrawn the assistant refuses the next question');

-- ── The privacy notice ──────────────────────────────────────
reset role;
insert into content_versions (item_id, version, locale, title, summary, body, author_id, state, published_at)
select id, 1, 'en', 'TEST_ Notice', 'TEST_ summary', '{"sections":[]}', 'b0000000-0000-4000-b000-000000000001', 'published', now()
  from content_items where slug = 'privacy-notice';
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select is(content_published_notice('privacy-notice') -> 'en' ->> 'label', 'privacy-notice/en/v1',
  'anyone can read the published notice, with the version a consent records');
select is(content_published_notice('pdp-owner-guide'), '{}'::jsonb, 'only notices are public; guidance stays with members');

reset role;
select * from finish();
rollback;
