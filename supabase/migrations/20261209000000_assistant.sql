-- ============================================================
-- AI BUSINESS ASSISTANT (W3b-07, blueprint §7 F3.01–F3.04, F3.06, F3.11)
-- ============================================================
-- Conversations, their messages (stored redacted), a trace for every answer, and durable rate
-- limits. A user reads only their own conversations; owners read traces (sme.audit.read).
-- There is no staff policy: platform support has no default access to prompts or answers (§7).

create table ai_conversations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text check (length(title) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index ai_conversations_user_idx on ai_conversations (user_id, org_id, updated_at desc);

create table ai_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  conversation_id uuid not null references ai_conversations(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content_redacted text not null check (length(content_redacted) <= 8000),
  -- Assistant turns: the reply's kind, assumptions, next action, the evidence shown and what the
  -- turn still waits for. Redacted like the text.
  payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now()
);
create index ai_messages_conversation_idx on ai_messages (conversation_id, created_at);

create table ai_answer_traces (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid references ai_conversations(id) on delete set null,
  intent text not null check (length(intent) <= 40),
  intent_confidence text not null check (intent_confidence in ('high', 'medium', 'low')),
  tool_calls jsonb not null default '[]' check (jsonb_typeof(tool_calls) = 'array'),
  evidence_ids text[] not null default '{}',
  citations jsonb not null default '[]' check (jsonb_typeof(citations) = 'array'),
  validation jsonb not null default '[]' check (jsonb_typeof(validation) = 'array'),
  model text not null check (length(model) <= 80),
  latency_ms int not null check (latency_ms >= 0),
  redaction_log jsonb not null default '{}' check (jsonb_typeof(redaction_log) = 'object'),
  retention_class text not null default 'standard' check (retention_class in ('standard', 'extended')),
  created_at timestamptz not null default now()
);
create index ai_answer_traces_org_idx on ai_answer_traces (org_id, created_at desc);

create table sme_rate_limits (
  subject text not null check (length(subject) <= 120),
  window_start timestamptz not null,
  count int not null default 0,
  primary key (subject, window_start)
);

alter table ai_conversations enable row level security;
alter table ai_messages enable row level security;
alter table ai_answer_traces enable row level security;
alter table sme_rate_limits enable row level security;
create policy ai_conversations_select on ai_conversations for select to authenticated
  using (user_id = auth.uid() and sme_has_perm(org_id, 'sme.assistant.use'));
create policy ai_messages_select on ai_messages for select to authenticated
  using (exists (select 1 from ai_conversations c where c.id = conversation_id and c.user_id = auth.uid())
         and sme_has_perm(org_id, 'sme.assistant.use'));
create policy ai_answer_traces_select on ai_answer_traces for select to authenticated
  using (sme_has_perm(org_id, 'sme.audit.read'));
-- sme_rate_limits: no policies; only the functions below touch it.
revoke all on ai_conversations, ai_messages, ai_answer_traces, sme_rate_limits from anon, authenticated;
grant select on ai_conversations, ai_messages, ai_answer_traces to authenticated;

-- ── Rate limits ─────────────────────────────────────────────

-- Counts one hit for the subject in the current window and says whether it is within the limit.
-- Durable across server instances, unlike an in-memory counter.
create or replace function sme_rate_limit_hit(p_subject text, p_limit int, p_window interval)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_start timestamptz := date_bin(p_window, now(), timestamptz '2000-01-01 00:00:00+00');
  v_count int;
begin
  insert into sme_rate_limits as r (subject, window_start, count) values (p_subject, v_start, 1)
  on conflict (subject, window_start) do update set count = r.count + 1
  returning count into v_count;
  return v_count <= p_limit;
end;
$$;

-- ── Before an answer ────────────────────────────────────────

-- W3b-07 step 2: permission, the user's AI-processing consent for this organization, and the
-- rate limits (20 a minute per user, 300 a day per organization). Runs before any model call.
create or replace function sme_assistant_begin(p_org uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform sme_require(p_org, 'sme.assistant.use');
  if not exists (select 1 from user_consents where user_id = auth.uid() and org_id = p_org and purpose = 'ai_processing' and revoked_at is null) then
    perform sme_fail('ACCESS_DENIED', '{"reason":"consent_required","purpose":"ai_processing"}');
  end if;
  if not sme_rate_limit_hit('assistant:user:' || auth.uid(), 20, interval '1 minute') then
    perform sme_fail('RATE_LIMITED', '{"scope":"user"}');
  end if;
  if not sme_rate_limit_hit('assistant:org:' || p_org, 300, interval '1 day') then
    perform sme_fail('RATE_LIMITED', '{"scope":"organization"}');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- ── After an answer ─────────────────────────────────────────

-- p_turn: {user_text, assistant_text, assistant_payload, trace: {intent, intent_confidence,
-- tool_calls, evidence_ids, citations, validation, model, latency_ms, redaction_log}}. Texts
-- arrive redacted. Starts a conversation when p_conversation is null.
create or replace function sme_assistant_record(p_org uuid, p_conversation uuid, p_turn jsonb, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_replay jsonb;
  v_conversation uuid := p_conversation;
  v_trace jsonb := p_turn -> 'trace';
  v_trace_id uuid;
  v_message_id uuid;
  v_result jsonb;
begin
  perform sme_require(p_org, 'sme.assistant.use');
  if jsonb_typeof(p_turn) is distinct from 'object' or jsonb_typeof(v_trace) is distinct from 'object' then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_body"}');
  end if;
  v_replay := sme_idem_begin(p_org, p_idem, 'assistant.turn', jsonb_build_object('conversation', p_conversation, 'user_text', p_turn ->> 'user_text'));
  if v_replay is not null then return v_replay; end if;

  begin
    if v_conversation is null then
      insert into ai_conversations (org_id, user_id, title)
      values (p_org, auth.uid(), left(btrim(p_turn ->> 'user_text'), 120))
      returning id into v_conversation;
    else
      update ai_conversations set updated_at = now()
      where id = v_conversation and org_id = p_org and user_id = auth.uid();
      if not found then perform sme_fail('NOT_FOUND', '{"field":"conversation"}'); end if;
    end if;

    insert into ai_messages (org_id, conversation_id, role, content_redacted)
    values (p_org, v_conversation, 'user', p_turn ->> 'user_text');
    insert into ai_messages (org_id, conversation_id, role, content_redacted, payload)
    values (p_org, v_conversation, 'assistant', p_turn ->> 'assistant_text', coalesce(p_turn -> 'assistant_payload', '{}'))
    returning id into v_message_id;

    insert into ai_answer_traces (org_id, user_id, conversation_id, intent, intent_confidence, tool_calls, evidence_ids, citations,
                                  validation, model, latency_ms, redaction_log)
    values (p_org, auth.uid(), v_conversation, v_trace ->> 'intent', v_trace ->> 'intent_confidence',
            coalesce(v_trace -> 'tool_calls', '[]'), coalesce(array(select jsonb_array_elements_text(v_trace -> 'evidence_ids')), '{}'),
            coalesce(v_trace -> 'citations', '[]'), coalesce(v_trace -> 'validation', '[]'), v_trace ->> 'model',
            (v_trace ->> 'latency_ms')::int, coalesce(v_trace -> 'redaction_log', '{}'))
    returning id into v_trace_id;
  exception when check_violation or not_null_violation or invalid_text_representation or numeric_value_out_of_range then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_turn"}');
  end;

  v_result := jsonb_build_object('conversation_id', v_conversation, 'message_id', v_message_id, 'trace_id', v_trace_id);
  return sme_idem_finish(p_org, p_idem, 'assistant.turn', jsonb_build_object('conversation', p_conversation, 'user_text', p_turn ->> 'user_text'), v_result);
end;
$$;

revoke all on function sme_rate_limit_hit(text, int, interval) from public, anon, authenticated;
revoke all on function sme_assistant_begin(uuid) from public, anon;
revoke all on function sme_assistant_record(uuid, uuid, jsonb, uuid, text) from public, anon;
grant execute on function sme_assistant_begin(uuid) to authenticated;
grant execute on function sme_assistant_record(uuid, uuid, jsonb, uuid, text) to authenticated;
