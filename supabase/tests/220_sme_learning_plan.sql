-- W3b-03: lessons name their calculators; only content editors change a lesson's links, every
-- change is audited, and the learning plan's PathAssigned event is accepted.
begin;
create extension if not exists pgtap with schema extensions;

select plan(12);

create schema tests;
grant usage on schema tests to authenticated;
create function tests.add_user(p_id uuid, p_email text) returns void language sql as $$
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', p_id, 'authenticated', 'authenticated', p_email, '', now(), '{}', '{}', now(), now(), '', '', '', '');
$$;
create function tests.act_as(p_user uuid) returns void language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on function tests.act_as(uuid) to authenticated;

select tests.add_user('5e000000-0000-4000-a000-000000000011', 'editor.plan@staff.example.test');
insert into platform_staff (user_id, roles) values ('5e000000-0000-4000-a000-000000000011', array['content_editor']);

select has_column('public', 'content_items', 'tool_codes', 'lessons can name the calculators behind "Try it in my business"');

set local role authenticated;

select tests.act_as('5e000000-0000-4000-a000-000000000011');
create temp table i as
  select content_create_item('{"slug":"plan-collections","kind":"lesson","level":"beginner","competency_tags":["collections"],"tool_codes":["working_capital"]}') as id;
select is((select tool_codes from content_items where id = (select id from i)), array['working_capital'], 'creating a lesson stores its calculators');

select tests.act_as('a0000000-0000-4000-a000-000000000001');
select throws_ok(format($$ select content_update_item_links(%L, '{"tool_codes":["break_even"]}') $$, (select id from i)),
  'P0001', 'ACCESS_DENIED', 'an organization owner cannot change a lesson''s links');

select tests.act_as('5e000000-0000-4000-a000-000000000011');
select lives_ok(format($$ select content_update_item_links(%L, '{"competency_tags":["collections","cash_planning"],"tool_codes":["break_even","working_capital"]}') $$, (select id from i)),
  'a content editor sets a lesson''s competency tags and calculators');
select is((select competency_tags from content_items where id = (select id from i)), array['collections', 'cash_planning'], 'the competency tags change');
select is((select tool_codes from content_items where id = (select id from i)), array['break_even', 'working_capital'], 'the calculators change');

select lives_ok(format($$ select content_update_item_links(%L, '{"tool_codes":[]}') $$, (select id from i)), 'calculators can be cleared');
select is((select competency_tags from content_items where id = (select id from i)), array['collections', 'cash_planning'], 'keys that are not sent stay as they were');

select throws_ok(format($$ select content_update_item_links(%L, '{"tool_codes":["Not A Code"]}') $$, (select id from i)),
  'P0001', 'VALIDATION_FAILED', 'a calculator code must look like one');
select throws_ok($$ select content_update_item_links('00000000-0000-4000-a000-0000000000ff', '{"tool_codes":[]}') $$,
  'P0001', 'NOT_FOUND', 'an unknown lesson is reported');

select tests.act_as('a0000000-0000-4000-a000-000000000001');
select ok(sme_track('00000000-0000-4000-a000-00000000000a', 'PathAssigned', '{"version":"rec-1","confidence":"low"}'),
  'PathAssigned is an allowed product event');

reset role;
select is((select count(*)::int from sme_audit_events where action = 'content.item_links_updated' and subject_id = (select id from i)), 2,
  'every change to a lesson''s links is audited');

select * from finish();
rollback;
