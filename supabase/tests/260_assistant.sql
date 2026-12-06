-- W3b-07: the assistant's permission, consent and rate-limit gate, and what each turn records.
-- A user reads only their own conversations; owners read traces; nothing crosses organizations.
begin;
create extension if not exists pgtap with schema extensions;

select plan(14);

create schema tests;
grant usage on schema tests to authenticated;
create function tests.act_as(p_user uuid) returns void language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on function tests.act_as(uuid) to authenticated;
create function tests.turn(p_text text) returns jsonb language sql as $$
  select jsonb_build_object('user_text', p_text, 'assistant_text', 'TEST_ answer', 'assistant_payload', '{"kind":"answer"}'::jsonb,
    'trace', jsonb_build_object('intent', 'financial_qa', 'intent_confidence', 'high', 'tool_calls', '[{"tool":"get_financial_summary"}]'::jsonb,
      'evidence_ids', '["summary:2026-12"]'::jsonb, 'citations', '[]'::jsonb, 'validation', '[]'::jsonb, 'model', 'mock', 'latency_ms', 12,
      'redaction_log', '{"phone":1}'::jsonb));
$$;
grant execute on function tests.turn(text) to authenticated;

select has_table('public', 'ai_answer_traces', 'every answer leaves a trace');

-- ── Rate limits ─────────────────────────────────────────────
select is(array[sme_rate_limit_hit('test:subject', 2, interval '1 hour'), sme_rate_limit_hit('test:subject', 2, interval '1 hour'),
                sme_rate_limit_hit('test:subject', 2, interval '1 hour')], array[true, true, false], 'a limit allows its count, then refuses');

-- ── The gate ────────────────────────────────────────────────
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select throws_ok($$ select sme_assistant_begin('00000000-0000-4000-a000-00000000000a') $$, 'P0001', 'ACCESS_DENIED',
  'without consent to AI processing the assistant does not answer');
select sme_record_consent('00000000-0000-4000-a000-00000000000a', 'ai_processing', 'draft-2026-11', true, null);
select is(sme_assistant_begin('00000000-0000-4000-a000-00000000000a') ->> 'ok', 'true', 'with consent it does');

reset role;
insert into sme_rate_limits (subject, window_start, count)
values ('assistant:user:a0000000-0000-4000-a000-000000000001', date_bin(interval '1 minute', now(), timestamptz '2000-01-01 00:00:00+00'), 20)
on conflict (subject, window_start) do update set count = 20;
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select throws_ok($$ select sme_assistant_begin('00000000-0000-4000-a000-00000000000a') $$, 'P0001', 'RATE_LIMITED',
  'the 21st question in a minute is refused');

select tests.act_as('b0000000-0000-4000-b000-000000000001');
select throws_ok($$ select sme_assistant_begin('00000000-0000-4000-a000-00000000000a') $$, 'P0001', 'ACCESS_DENIED',
  'another organization''s owner cannot ask about this one');
select throws_ok($$ select sme_rate_limit_hit('x', 1, interval '1 minute') $$, '42501', null, 'nobody counts hits directly');

-- ── Recording ───────────────────────────────────────────────
select tests.act_as('a0000000-0000-4000-a000-000000000001');
create temp table t1 as select sme_assistant_record('00000000-0000-4000-a000-00000000000a', null, tests.turn('How is cash?'), null, 'turn-1') as j;
select is((select count(*)::int from ai_messages where conversation_id = (select (j ->> 'conversation_id')::uuid from t1)), 2,
  'a turn keeps the question and the answer');
select is((select title from ai_conversations where id = (select (j ->> 'conversation_id')::uuid from t1)), 'How is cash?', 'a new conversation is titled by its first question');
select is(sme_assistant_record('00000000-0000-4000-a000-00000000000a', null, tests.turn('How is cash?'), null, 'turn-1'), (select j from t1),
  'retrying a turn records it once');
select is((select evidence_ids from ai_answer_traces where id = (select (j ->> 'trace_id')::uuid from t1)), array['summary:2026-12'], 'the trace keeps the evidence ids');

select tests.act_as('b0000000-0000-4000-b000-000000000001');
select throws_ok(format($$ select sme_assistant_record('00000000-0000-4000-b000-00000000000b', %L, tests.turn('x'), null, 'turn-b') $$,
  (select j ->> 'conversation_id' from t1)), 'P0001', 'NOT_FOUND', 'nobody adds to another person''s conversation');
select is((select count(*)::int from ai_messages where org_id = '00000000-0000-4000-a000-00000000000a'), 0, 'or reads it');
select is((select count(*)::int from ai_answer_traces where org_id = '00000000-0000-4000-a000-00000000000a'), 0, 'or its traces');

select * from finish();
rollback;
