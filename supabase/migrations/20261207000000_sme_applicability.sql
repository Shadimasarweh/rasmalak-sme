-- ============================================================
-- APPLICABILITY (W3b-05, blueprint §9 CMP-01, F5.02–F5.07 structure)
-- ============================================================
-- The engine runs in the app (src/sme/compliance/domain/evaluate.ts): three-valued, so an
-- incomplete profile is never told for certain that a rule applies or does not. The "What applies
-- to my business?" screen evaluates live. The outbox worker records a result here when the facts
-- or the rule in force change, keeps every earlier result, and raises an action when a result
-- changes; an unchanged result notifies nobody.

create table sme_applicability_evaluations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  topic_id uuid not null references legal_topics(id),
  rule_version_id uuid not null references legal_rule_versions(id),
  engine_version text not null check (length(engine_version) between 1 and 40),
  result text not null check (result in ('applies', 'does_not_apply', 'needs_confirmation')),
  reasons jsonb not null default '[]' check (jsonb_typeof(reasons) = 'array'),
  missing_facts text[] not null default '{}' check (missing_facts <@ sme_fact_keys()),
  facts_digest text not null check (facts_digest ~ '^[0-9a-f]{64}$'),
  evaluated_at timestamptz not null default now(),
  superseded_at timestamptz,
  check (result = 'needs_confirmation' or cardinality(missing_facts) = 0)
);
create unique index sme_applicability_current on sme_applicability_evaluations (org_id, topic_id) where superseded_at is null;
create index sme_applicability_history on sme_applicability_evaluations (org_id, topic_id, evaluated_at desc);

alter table sme_applicability_evaluations enable row level security;
create policy sme_applicability_evaluations_select on sme_applicability_evaluations
  for select to authenticated using (sme_has_perm(org_id, 'sme.compliance.read'));
revoke all on sme_applicability_evaluations from anon, authenticated;
grant select on sme_applicability_evaluations to authenticated;

-- ── The screen's inputs ─────────────────────────────────────

-- The owner's answers, for members who may read compliance guidance. The reasons on the screen
-- show these answers, so reading them needs only sme.compliance.read.
create or replace function sme_compliance_facts(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform sme_require(p_org, 'sme.compliance.read');
  return jsonb_build_object(
    'today', (now() at time zone 'Asia/Amman')::date,
    'facts', coalesce((select jsonb_object_agg(fact_key, jsonb_build_object('status', status, 'value', value))
                       from sme_profile_facts where org_id = p_org), '{}'::jsonb));
end;
$$;

-- ── Actions ─────────────────────────────────────────────────

-- One action per topic: "check whether it applies" while answers are missing, "it applies" once it
-- does, resolved when it does not. Runs only when a result changes, so a new result is news even
-- if the owner dismissed the earlier one.
create or replace function sme_sync_compliance_action(p_org uuid, p_topic legal_topics, p_result text, p_missing int)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := 'compliance:' || p_topic.code;
begin
  if p_result = 'does_not_apply' then
    update sme_actions set status = 'resolved', decided_by = null, decided_at = now(), decision_reason = 'condition_cleared', updated_at = now()
    where org_id = p_org and dedupe_key = v_key and status in ('open', 'snoozed');
    return;
  end if;
  insert into sme_actions (org_id, rule_code, rule_version, dedupe_key, subject_type, subject_id, severity, title_key, body_key, params, required_perm)
  values (p_org, 'compliance.applicability', 'app-1', v_key, 'legal_topic', p_topic.id,
          case p_result when 'applies' then 'warning' else 'info' end,
          case p_result when 'applies' then 'compliance.action.applies.title' else 'compliance.action.check.title' end,
          case p_result when 'applies' then 'compliance.action.applies.body' else 'compliance.action.check.body' end,
          jsonb_build_object('topic', p_topic.code, 'topic_en', p_topic.title_en, 'topic_ar', p_topic.title_ar, 'count', p_missing),
          'sme.compliance.read')
  on conflict (org_id, dedupe_key) do update
     set severity = excluded.severity, title_key = excluded.title_key, body_key = excluded.body_key, params = excluded.params,
         status = 'open', snooze_until = null, decided_by = null, decided_at = null, decision_reason = null, updated_at = now();
end;
$$;

-- ── Worker: record results ──────────────────────────────────

-- p_rows: [{topic_id, rule_version_id, engine_version, result, reasons, missing_facts, facts_digest}],
-- each for the version of its topic in force today. A row whose version, result and facts are
-- unchanged is skipped, so evaluating twice records once.
create or replace function sme_record_applicability_worker(p_org uuid, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Amman')::date;
  r jsonb;
  v_topic legal_topics;
  v_version legal_rule_versions;
  v_prev sme_applicability_evaluations;
  v_new sme_applicability_evaluations;
  v_recorded int := 0;
  v_changed int := 0;
begin
  if not sme_enabled(p_org) then
    raise exception using errcode = 'P0001', message = 'FEATURE_NOT_ENABLED';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then perform sme_fail('VALIDATION_FAILED', '{"field":"rows"}'); end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    select * into v_version from legal_rule_versions where id = sme_json_uuid(r, 'rule_version_id', true);
    if not found or v_version.state <> 'published' or v_version.topic_id is distinct from sme_json_uuid(r, 'topic_id', true)
       or v_version.effective_from > v_today or (v_version.effective_to is not null and v_version.effective_to <= v_today) then
      perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'rule_version_id', 'reason', 'not_in_force'));
    end if;
    select * into v_topic from legal_topics where id = v_version.topic_id;

    select * into v_prev from sme_applicability_evaluations
    where org_id = p_org and topic_id = v_topic.id and superseded_at is null for update;
    if found and v_prev.rule_version_id = v_version.id and v_prev.result = r ->> 'result' and v_prev.facts_digest = r ->> 'facts_digest' then
      continue;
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
    v_recorded := v_recorded + 1;

    if v_prev.id is null or v_prev.result <> v_new.result then
      v_changed := v_changed + 1;
      perform sme_emit(p_org, 'ApplicabilityEvaluated',
        jsonb_build_object('evaluationId', v_new.id, 'ruleVersionId', v_version.id, 'result', v_new.result),
        'applicability:' || v_new.id);
      perform sme_sync_compliance_action(p_org, v_topic, v_new.result, cardinality(v_new.missing_facts));
    end if;
  end loop;
  return jsonb_build_object('recorded', v_recorded, 'changed', v_changed);
end;
$$;

-- ── Staff: impacted audience (CMP-05 dry run) ───────────────

-- What a dry run needs to count the businesses whose result a version would change: the
-- condition in force for its topic and, for each SME organization (sample ones excluded), its
-- answers to the facts either condition reads. No organization is named; nothing is written.
create or replace function rule_impact_inputs(p_version uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_row legal_rule_versions;
  v_today date := (now() at time zone 'Asia/Amman')::date;
  v_current jsonb;
  v_keys text[];
begin
  perform content_require_staff(array['rules_admin', 'legal_reviewer', 'compliance_lead']);
  select * into v_row from legal_rule_versions where id = p_version;
  if not found then perform sme_fail('NOT_FOUND', '{"field":"version"}'); end if;
  select applicability into v_current from legal_rule_versions
  where topic_id = v_row.topic_id and state = 'published' and id <> p_version
    and effective_from <= v_today and (effective_to is null or effective_to > v_today);
  select coalesce(array_agg(distinct k), '{}') into v_keys
  from (select jsonb_path_query(v_row.applicability, 'lax $.**.fact') #>> '{}' as k
        union all
        select jsonb_path_query(coalesce(v_current, '{}'::jsonb), 'lax $.**.fact') #>> '{}') f;
  return jsonb_build_object(
    'current_applicability', v_current,
    'fact_sets', coalesce((
      select jsonb_agg(coalesce((select jsonb_object_agg(f.fact_key, jsonb_build_object('status', f.status, 'value', f.value))
                                 from sme_profile_facts f where f.org_id = o.id and f.fact_key = any (v_keys)), '{}'::jsonb)
                       order by random())
      from organizations o where sme_enabled(o.id) and not o.is_demo), '[]'::jsonb));
end;
$$;

revoke all on function sme_compliance_facts(uuid) from public, anon;
revoke all on function sme_sync_compliance_action(uuid, legal_topics, text, int) from public, anon, authenticated;
revoke all on function sme_record_applicability_worker(uuid, jsonb) from public, anon, authenticated;
revoke all on function rule_impact_inputs(uuid) from public, anon;
grant execute on function sme_compliance_facts(uuid) to authenticated;
grant execute on function sme_record_applicability_worker(uuid, jsonb) to service_role;
grant execute on function rule_impact_inputs(uuid) to authenticated;
