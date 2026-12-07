-- ============================================================
-- OBLIGATIONS AND THE COMPLIANCE CALENDAR (W3b-06, blueprint §9 F5.08, CMP-02, CMP-04)
-- ============================================================
-- A checklist item comes from a reviewed rule that applies, only when its reviewer gave a dated
-- template, or from the owner. Only the date the reviewed rule gives is "verified"; a date the owner
-- sets is theirs, and an estimate is labelled and never reminds anyone. Marking an item done is the
-- owner's record, never a confirmation from an authority: nothing here files anything.

-- ── Tables ──────────────────────────────────────────────────

create or replace function sme_valid_reminder_offsets(p_offsets int[])
returns boolean
language sql
immutable
as $$
  select cardinality(p_offsets) <= 5 and coalesce(bool_and(o between 0 and 60), true) from unnest(p_offsets) o;
$$;

create table sme_obligations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  source text not null check (source in ('rule', 'owner')),
  topic_id uuid references legal_topics(id),
  rule_version_id uuid references legal_rule_versions(id),
  evaluation_id uuid references sme_applicability_evaluations(id),
  title_key text check (length(title_key) <= 120),
  title_custom text check (length(title_custom) between 2 and 200),
  -- From a rule: the reviewer's titles, the topic and the authority, copied when the item is made.
  params jsonb not null default '{}' check (jsonb_typeof(params) = 'object'),
  priority text not null default 'normal' check (priority in ('high', 'normal', 'low')),
  due_date date,
  -- The date the reviewed rule gives. Only this date can carry the basis verified_rule.
  rule_due_date date,
  due_basis text check (due_basis in ('verified_rule', 'owner_entered', 'estimated')),
  owner_confirmed_at timestamptz,
  owner_confirmed_by uuid references auth.users(id),
  status text not null default 'needs_confirmation'
    check (status in ('needs_confirmation', 'scheduled', 'completed', 'dismissed', 'superseded')),
  reminder_offsets_days int[] not null default '{7,1}' check (sme_valid_reminder_offsets(reminder_offsets_days)),
  completed_at timestamptz,
  completed_by uuid references auth.users(id),
  completion_note text check (length(completion_note) <= 1000),
  dismissed_reason text check (length(dismissed_reason) <= 500),
  evidence_document_id uuid,   -- the document module (W3b-09) adds its foreign key
  crm_task_id uuid references crm_tasks(id),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (source = 'owner' or (topic_id is not null and rule_version_id is not null and rule_due_date is not null)),
  check (source = 'rule' or title_custom is not null),
  check (due_basis is distinct from 'verified_rule' or (source = 'rule' and due_date = rule_due_date)),
  check (status <> 'scheduled' or (due_date is not null and due_basis is not null and owner_confirmed_at is not null)),
  check (status <> 'completed' or completed_at is not null)
);
create unique index sme_obligations_one_per_rule_date on sme_obligations (org_id, rule_version_id, rule_due_date)
  where source = 'rule' and status in ('needs_confirmation', 'scheduled', 'completed');
create index sme_obligations_org_due on sme_obligations (org_id, status, due_date);

-- Each reminder is sent once per obligation, date and offset.
create table sme_obligation_reminders (
  org_id uuid not null references organizations(id) on delete cascade,
  obligation_id uuid not null references sme_obligations(id) on delete cascade,
  due_date date not null,
  offset_days int not null,
  sent_at timestamptz not null default now(),
  primary key (obligation_id, due_date, offset_days)
);

alter table sme_obligations enable row level security;
alter table sme_obligation_reminders enable row level security;
create policy sme_obligations_select on sme_obligations for select to authenticated using (sme_has_perm(org_id, 'sme.compliance.read'));
create policy sme_obligation_reminders_select on sme_obligation_reminders for select to authenticated using (sme_has_perm(org_id, 'sme.compliance.read'));
revoke all on sme_obligations, sme_obligation_reminders from anon, authenticated;
grant select on sme_obligations, sme_obligation_reminders to authenticated;

-- ── Templates and dates ─────────────────────────────────────

-- A reviewer's template: {title_en, title_ar, priority, schedule}, where schedule is
-- {kind:'annual', month, day}, {kind:'monthly', day} or {kind:'once', date}. Mirrors
-- obligationTemplateSchema in src/sme/compliance/domain/obligations.ts.
create or replace function sme_obligation_template_valid(p jsonb)
returns boolean
language sql
immutable
as $$
  select jsonb_typeof(p) = 'object'
    and length(coalesce(p ->> 'title_en', '')) between 2 and 200
    and length(coalesce(p ->> 'title_ar', '')) between 2 and 200
    and p ->> 'priority' in ('high', 'normal', 'low')
    and case p #>> '{schedule,kind}'
      when 'annual' then (p #>> '{schedule,month}') ~ '^\d{1,2}$' and (p #>> '{schedule,month}')::int between 1 and 12
                     and (p #>> '{schedule,day}') ~ '^\d{1,2}$' and (p #>> '{schedule,day}')::int between 1 and 31
      when 'monthly' then (p #>> '{schedule,day}') ~ '^\d{1,2}$' and (p #>> '{schedule,day}')::int between 1 and 28
      when 'once' then (p #>> '{schedule,date}') ~ '^\d{4}-\d{2}-\d{2}$'
      else false
    end;
$$;

-- The first date on or after p_from that the schedule gives, before p_until (the end of the rule
-- version), or null. An annual day past the month's end falls on its last day.
create or replace function sme_obligation_next_due(p_schedule jsonb, p_from date, p_until date)
returns date
language plpgsql
immutable
as $$
declare
  v date;
  v_month int;
  v_day int;
  v_year int := extract(year from p_from)::int;
begin
  case p_schedule ->> 'kind'
    when 'once' then
      v := (p_schedule ->> 'date')::date;
      if v < p_from then v := null; end if;
    when 'monthly' then
      v_day := (p_schedule ->> 'day')::int;
      v := make_date(v_year, extract(month from p_from)::int, v_day);
      if v < p_from then v := (v + interval '1 month')::date; end if;
    when 'annual' then
      v_month := (p_schedule ->> 'month')::int;
      v_day := (p_schedule ->> 'day')::int;
      v := least(make_date(v_year, v_month, 1) + (v_day - 1), (make_date(v_year, v_month, 1) + interval '1 month - 1 day')::date);
      if v < p_from then
        v := least(make_date(v_year + 1, v_month, 1) + (v_day - 1), (make_date(v_year + 1, v_month, 1) + interval '1 month - 1 day')::date);
      end if;
    else
      perform sme_fail('VALIDATION_FAILED', '{"field":"schedule"}');
  end case;
  if v is not null and p_until is not null and v >= p_until then return null; end if;
  return v;
end;
$$;

-- ── Applicability: one row at a time, shared by the worker and the checklist ─

create or replace function sme_applicability_record_row(p_org uuid, r jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Amman')::date;
  v_topic legal_topics;
  v_version legal_rule_versions;
  v_prev sme_applicability_evaluations;
  v_new sme_applicability_evaluations;
  v_changed boolean := false;
begin
  select * into v_version from legal_rule_versions where id = sme_json_uuid(r, 'rule_version_id', true);
  if not found or v_version.state <> 'published' or v_version.topic_id is distinct from sme_json_uuid(r, 'topic_id', true)
     or v_version.effective_from > v_today or (v_version.effective_to is not null and v_version.effective_to <= v_today) then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'rule_version_id', 'reason', 'not_in_force'));
  end if;
  select * into v_topic from legal_topics where id = v_version.topic_id;

  select * into v_prev from sme_applicability_evaluations
  where org_id = p_org and topic_id = v_topic.id and superseded_at is null for update;
  if found and v_prev.rule_version_id = v_version.id and v_prev.result = r ->> 'result' and v_prev.facts_digest = r ->> 'facts_digest' then
    return jsonb_build_object('evaluation_id', v_prev.id, 'result', v_prev.result, 'recorded', false, 'changed', false);
  end if;

  begin
    update sme_applicability_evaluations set superseded_at = now() where id = v_prev.id;
    insert into sme_applicability_evaluations (org_id, topic_id, rule_version_id, engine_version, result, reasons, missing_facts, facts_digest)
    values (p_org, v_topic.id, v_version.id, r ->> 'engine_version', r ->> 'result', coalesce(r -> 'reasons', '[]'),
            coalesce(array(select jsonb_array_elements_text(r -> 'missing_facts')), '{}'), r ->> 'facts_digest')
    returning * into v_new;
  exception when check_violation or not_null_violation then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_evaluation"}');
  end;

  if v_prev.id is null or v_prev.result <> v_new.result then
    v_changed := true;
    perform sme_emit(p_org, 'ApplicabilityEvaluated',
      jsonb_build_object('evaluationId', v_new.id, 'ruleVersionId', v_version.id, 'result', v_new.result),
      'applicability:' || v_new.id);
    perform sme_sync_compliance_action(p_org, v_topic, v_new.result, cardinality(v_new.missing_facts));
  end if;

  -- Checklist items from a rule follow its result: once another version is in force, or the rule no
  -- longer applies, the ones still open are superseded. Done items stay done.
  update sme_obligations set status = 'superseded', updated_at = now()
  where org_id = p_org and topic_id = v_topic.id and source = 'rule' and status in ('needs_confirmation', 'scheduled')
    and (v_new.result <> 'applies' or rule_version_id <> v_version.id);

  return jsonb_build_object('evaluation_id', v_new.id, 'result', v_new.result, 'recorded', true, 'changed', v_changed);
end;
$$;

create or replace function sme_record_applicability_worker(p_org uuid, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r jsonb;
  v_res jsonb;
  v_recorded int := 0;
  v_changed int := 0;
begin
  if not sme_enabled(p_org) then
    raise exception using errcode = 'P0001', message = 'FEATURE_NOT_ENABLED';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then perform sme_fail('VALIDATION_FAILED', '{"field":"rows"}'); end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v_res := sme_applicability_record_row(p_org, r);
    if (v_res ->> 'recorded')::boolean then v_recorded := v_recorded + 1; end if;
    if (v_res ->> 'changed')::boolean then v_changed := v_changed + 1; end if;
  end loop;
  return jsonb_build_object('recorded', v_recorded, 'changed', v_changed);
end;
$$;

-- ── Writes (sme.compliance.confirm, audited, idempotent) ────

create or replace function sme_obligation_lock(p_org uuid, p_obligation uuid)
returns sme_obligations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row sme_obligations;
begin
  select * into v_row from sme_obligations where id = p_obligation and org_id = p_org for update;
  if not found then perform sme_fail('NOT_FOUND', '{"field":"obligation"}'); end if;
  return v_row;
end;
$$;

-- From a rule that applies, live as the app evaluated it: the evaluation is recorded with the item.
create or replace function sme_create_rule_obligation(p_org uuid, p_rule_version uuid, p_evaluation jsonb, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_input jsonb := jsonb_build_object('rule_version', p_rule_version, 'evaluation', p_evaluation);
  v_replay jsonb;
  v_today date := (now() at time zone 'Asia/Amman')::date;
  v_version legal_rule_versions;
  v_topic legal_topics;
  v_template jsonb;
  v_eval jsonb;
  v_from date;
  v_due date;
  v_source legal_sources;
  v_row sme_obligations;
begin
  perform sme_require(p_org, 'sme.compliance.confirm');
  v_replay := sme_idem_begin(p_org, p_idem, 'obligation.from_rule', v_input);
  if v_replay is not null then return v_replay; end if;

  select * into v_version from legal_rule_versions where id = p_rule_version;
  if not found or v_version.state <> 'published' or v_version.effective_from > v_today
     or (v_version.effective_to is not null and v_version.effective_to <= v_today) then
    perform sme_fail('VALIDATION_FAILED', '{"field":"rule_version","reason":"not_in_force"}');
  end if;
  v_template := v_version.obligation_template;
  if v_template is null or not sme_obligation_template_valid(v_template) then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"no_obligation_template"}');
  end if;
  if jsonb_typeof(p_evaluation) is distinct from 'object' or p_evaluation ->> 'result' is distinct from 'applies' then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"does_not_apply"}');
  end if;
  select * into v_topic from legal_topics where id = v_version.topic_id;
  v_eval := sme_applicability_record_row(p_org, p_evaluation || jsonb_build_object('topic_id', v_topic.id, 'rule_version_id', v_version.id));

  -- After a done item, the next one starts the day after its date.
  select greatest(v_today, coalesce(max(due_date) + 1, v_today)) into v_from
  from sme_obligations where org_id = p_org and rule_version_id = v_version.id and source = 'rule' and status = 'completed';
  v_due := sme_obligation_next_due(v_template -> 'schedule', v_from, v_version.effective_to);
  if v_due is null then perform sme_fail('VALIDATION_FAILED', '{"reason":"no_upcoming_date"}'); end if;

  select * into v_row from sme_obligations
  where org_id = p_org and rule_version_id = v_version.id and rule_due_date = v_due and source = 'rule'
    and status in ('needs_confirmation', 'scheduled', 'completed');
  if not found then
    select l.* into v_source from unnest(v_version.source_ids) with ordinality s(id, n) join legal_sources l on l.id = s.id order by s.n limit 1;
    insert into sme_obligations (org_id, source, topic_id, rule_version_id, evaluation_id, params, priority, due_date, rule_due_date, due_basis, created_by)
    values (p_org, 'rule', v_topic.id, v_version.id, (v_eval ->> 'evaluation_id')::uuid,
            jsonb_build_object('title_en', v_template ->> 'title_en', 'title_ar', v_template ->> 'title_ar', 'topic', v_topic.code,
                               'regulator_en', v_source.authority_en, 'regulator_ar', v_source.authority_ar),
            v_template ->> 'priority', v_due, v_due, 'verified_rule', auth.uid())
    returning * into v_row;
    perform sme_audit(p_org, 'obligation.created', 'sme_obligation', v_row.id, null, to_jsonb(v_row),
      jsonb_build_object('source', 'rule', 'rule_version', v_version.id, 'due_date', v_due), p_correlation_id);
    perform sme_emit(p_org, 'ObligationCreated', jsonb_build_object('obligationId', v_row.id), 'obligation:' || v_row.id || ':created');
  end if;
  return sme_idem_finish(p_org, p_idem, 'obligation.from_rule', v_input,
    jsonb_build_object('obligation_id', v_row.id, 'status', v_row.status, 'due_date', v_row.due_date));
end;
$$;

-- p_input: {title, due_date?, due_basis?: owner_entered|estimated, priority?, reminder_offsets_days?}. With a
-- date and a basis the owner has set it, so it is scheduled; without one it waits for a date.
create or replace function sme_create_owner_obligation(p_org uuid, p_input jsonb, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_replay jsonb;
  v_due date;
  v_basis text;
  v_row sme_obligations;
begin
  perform sme_require(p_org, 'sme.compliance.confirm');
  if jsonb_typeof(p_input) is distinct from 'object' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_body"}'); end if;
  v_replay := sme_idem_begin(p_org, p_idem, 'obligation.create', p_input);
  if v_replay is not null then return v_replay; end if;

  v_basis := nullif(p_input ->> 'due_basis', '');
  if v_basis is not null and v_basis not in ('owner_entered', 'estimated') then
    perform sme_fail('VALIDATION_FAILED', '{"field":"due_basis"}');
  end if;
  begin
    v_due := nullif(p_input ->> 'due_date', '')::date;
    insert into sme_obligations (org_id, source, title_custom, priority, due_date, due_basis, status, owner_confirmed_at, owner_confirmed_by,
                                 reminder_offsets_days, created_by)
    values (p_org, 'owner', sme_json_text(p_input, 'title', 200, true), coalesce(nullif(p_input ->> 'priority', ''), 'normal'),
            v_due, case when v_due is null then null else coalesce(v_basis, 'owner_entered') end,
            case when v_due is null then 'needs_confirmation' else 'scheduled' end,
            case when v_due is null then null else now() end, case when v_due is null then null else auth.uid() end,
            case when p_input ? 'reminder_offsets_days' then array(select x::int from jsonb_array_elements_text(p_input -> 'reminder_offsets_days') x)
                 else '{7,1}'::int[] end,
            auth.uid())
    returning * into v_row;
  exception when check_violation or invalid_datetime_format or datetime_field_overflow or invalid_text_representation or invalid_parameter_value then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_obligation"}');
  end;
  perform sme_audit(p_org, 'obligation.created', 'sme_obligation', v_row.id, null, to_jsonb(v_row), jsonb_build_object('source', 'owner'), p_correlation_id);
  perform sme_emit(p_org, 'ObligationCreated', jsonb_build_object('obligationId', v_row.id), 'obligation:' || v_row.id || ':created');
  return sme_idem_finish(p_org, p_idem, 'obligation.create', p_input,
    jsonb_build_object('obligation_id', v_row.id, 'status', v_row.status, 'due_date', v_row.due_date));
end;
$$;

-- p_input: {due_date, due_basis, reminder_offsets_days?}. Only the reviewed rule's own date can stay
-- "verified"; a different date is the owner's or an estimate.
create or replace function sme_confirm_obligation(p_org uuid, p_obligation uuid, p_input jsonb, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_input jsonb := jsonb_build_object('obligation', p_obligation, 'input', p_input);
  v_replay jsonb;
  v_before sme_obligations;
  v_row sme_obligations;
begin
  perform sme_require(p_org, 'sme.compliance.confirm');
  v_replay := sme_idem_begin(p_org, p_idem, 'obligation.confirm', v_input);
  if v_replay is not null then return v_replay; end if;
  v_before := sme_obligation_lock(p_org, p_obligation);
  if v_before.status not in ('needs_confirmation', 'scheduled') then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_state"}'); end if;
  if p_input ->> 'due_basis' is null or p_input ->> 'due_basis' not in ('verified_rule', 'owner_entered', 'estimated') then
    perform sme_fail('VALIDATION_FAILED', '{"field":"due_basis"}');
  end if;
  if nullif(p_input ->> 'due_date', '') is null then perform sme_fail('VALIDATION_FAILED', '{"field":"due_date","reason":"required"}'); end if;
  begin
    update sme_obligations set
      due_date = (p_input ->> 'due_date')::date,
      due_basis = p_input ->> 'due_basis',
      reminder_offsets_days = case when p_input ? 'reminder_offsets_days'
                                   then array(select x::int from jsonb_array_elements_text(p_input -> 'reminder_offsets_days') x)
                                   else reminder_offsets_days end,
      status = 'scheduled', owner_confirmed_at = now(), owner_confirmed_by = auth.uid(), updated_at = now()
    where id = p_obligation
    returning * into v_row;
  exception
    when check_violation then perform sme_fail('VALIDATION_FAILED', '{"reason":"not_the_verified_date"}');
    when not_null_violation or invalid_datetime_format or datetime_field_overflow or invalid_text_representation or invalid_parameter_value then
      perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_confirmation"}');
  end;
  perform sme_audit(p_org, 'obligation.confirmed', 'sme_obligation', p_obligation, to_jsonb(v_before), to_jsonb(v_row),
    jsonb_build_object('due_date', v_row.due_date, 'due_basis', v_row.due_basis), p_correlation_id);
  perform sme_emit(p_org, 'ObligationConfirmed', jsonb_build_object('obligationId', p_obligation),
    'obligation:' || p_obligation || ':confirmed:' || p_idem);
  return sme_idem_finish(p_org, p_idem, 'obligation.confirm', v_input,
    jsonb_build_object('obligation_id', p_obligation, 'status', 'scheduled', 'due_date', v_row.due_date, 'due_basis', v_row.due_basis));
end;
$$;

-- The owner's record that they did it. It confirms nothing with any authority.
create or replace function sme_complete_obligation(p_org uuid, p_obligation uuid, p_input jsonb, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_input jsonb := jsonb_build_object('obligation', p_obligation, 'input', p_input);
  v_replay jsonb;
  v_before sme_obligations;
  v_row sme_obligations;
begin
  perform sme_require(p_org, 'sme.compliance.confirm');
  v_replay := sme_idem_begin(p_org, p_idem, 'obligation.complete', v_input);
  if v_replay is not null then return v_replay; end if;
  v_before := sme_obligation_lock(p_org, p_obligation);
  if v_before.status not in ('needs_confirmation', 'scheduled') then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_state"}'); end if;
  update sme_obligations set status = 'completed', completed_at = now(), completed_by = auth.uid(),
    completion_note = sme_json_text(coalesce(p_input, '{}'), 'note', 1000),
    evidence_document_id = sme_json_uuid(coalesce(p_input, '{}'), 'evidence_document_id'), updated_at = now()
  where id = p_obligation
  returning * into v_row;
  perform sme_audit(p_org, 'obligation.completed', 'sme_obligation', p_obligation, to_jsonb(v_before), to_jsonb(v_row),
    jsonb_build_object('due_date', v_row.due_date), p_correlation_id);
  perform sme_emit(p_org, 'ObligationCompleted', jsonb_build_object('obligationId', p_obligation), 'obligation:' || p_obligation || ':completed');
  return sme_idem_finish(p_org, p_idem, 'obligation.complete', v_input,
    jsonb_build_object('obligation_id', p_obligation, 'status', 'completed', 'completed_at', v_row.completed_at));
end;
$$;

create or replace function sme_dismiss_obligation(p_org uuid, p_obligation uuid, p_reason text, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_input jsonb := jsonb_build_object('obligation', p_obligation, 'reason', p_reason);
  v_replay jsonb;
  v_before sme_obligations;
begin
  perform sme_require(p_org, 'sme.compliance.confirm');
  if nullif(btrim(coalesce(p_reason, '')), '') is null then perform sme_fail('VALIDATION_FAILED', '{"field":"reason","reason":"required"}'); end if;
  if length(p_reason) > 500 then perform sme_fail('VALIDATION_FAILED', '{"field":"reason","reason":"too_long"}'); end if;
  v_replay := sme_idem_begin(p_org, p_idem, 'obligation.dismiss', v_input);
  if v_replay is not null then return v_replay; end if;
  v_before := sme_obligation_lock(p_org, p_obligation);
  if v_before.status not in ('needs_confirmation', 'scheduled') then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_state"}'); end if;
  update sme_obligations set status = 'dismissed', dismissed_reason = btrim(p_reason), updated_at = now() where id = p_obligation;
  perform sme_audit(p_org, 'obligation.dismissed', 'sme_obligation', p_obligation, to_jsonb(v_before), null,
    jsonb_build_object('due_date', v_before.due_date), p_correlation_id, btrim(p_reason));
  return sme_idem_finish(p_org, p_idem, 'obligation.dismiss', v_input, jsonb_build_object('obligation_id', p_obligation, 'status', 'dismissed'));
end;
$$;

-- ── Worker: reminders ───────────────────────────────────────

-- Reminders for confirmed items dated by a reviewed rule or by the owner, never for estimates. Each
-- offset reminds once per date; after a missed day the item catches up with a single reminder.
create or replace function sme_obligation_reminders_claim(p_today date)
returns table (org_id uuid, obligation_id uuid, due_date date, days_before int, title_en text, title_ar text)
language sql
volatile
security definer
set search_path = public
as $$
  with due as (
    select o.id, o.org_id, o.due_date, coalesce(o.title_custom, o.params ->> 'title_en') as title_en,
           coalesce(o.title_custom, o.params ->> 'title_ar') as title_ar,
           array(select x from unnest(o.reminder_offsets_days) x
                 where x >= o.due_date - p_today
                   and not exists (select 1 from sme_obligation_reminders s
                                   where s.obligation_id = o.id and s.due_date = o.due_date and s.offset_days = x)) as pending
    from sme_obligations o
    where o.status = 'scheduled' and o.owner_confirmed_at is not null and o.due_basis in ('verified_rule', 'owner_entered')
      and o.due_date >= p_today and sme_enabled(o.org_id)
  ), sent as (
    insert into sme_obligation_reminders (org_id, obligation_id, due_date, offset_days)
    select d.org_id, d.id, d.due_date, x from due d, unnest(d.pending) x
    on conflict do nothing
    returning sme_obligation_reminders.obligation_id
  )
  select d.org_id, d.id, d.due_date, d.due_date - p_today, d.title_en, d.title_ar
  from due d where d.id in (select s.obligation_id from sent s);
$$;

revoke all on function sme_obligation_template_valid(jsonb) from public, anon;
revoke all on function sme_obligation_next_due(jsonb, date, date) from public, anon;
revoke all on function sme_applicability_record_row(uuid, jsonb) from public, anon, authenticated;
revoke all on function sme_obligation_lock(uuid, uuid) from public, anon, authenticated;
revoke all on function sme_create_rule_obligation(uuid, uuid, jsonb, uuid, text) from public, anon;
revoke all on function sme_create_owner_obligation(uuid, jsonb, uuid, text) from public, anon;
revoke all on function sme_confirm_obligation(uuid, uuid, jsonb, uuid, text) from public, anon;
revoke all on function sme_complete_obligation(uuid, uuid, jsonb, uuid, text) from public, anon;
revoke all on function sme_dismiss_obligation(uuid, uuid, text, uuid, text) from public, anon;
revoke all on function sme_obligation_reminders_claim(date) from public, anon, authenticated;
grant execute on function sme_create_rule_obligation(uuid, uuid, jsonb, uuid, text) to authenticated;
grant execute on function sme_create_owner_obligation(uuid, jsonb, uuid, text) to authenticated;
grant execute on function sme_confirm_obligation(uuid, uuid, jsonb, uuid, text) to authenticated;
grant execute on function sme_complete_obligation(uuid, uuid, jsonb, uuid, text) to authenticated;
grant execute on function sme_dismiss_obligation(uuid, uuid, text, uuid, text) to authenticated;
grant execute on function sme_obligation_reminders_claim(date) to service_role;
