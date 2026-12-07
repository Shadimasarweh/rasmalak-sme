-- ============================================================
-- JORDAN SOURCE REGISTER AND RULE VERSIONS (W3b-04, blueprint §9 F5.01, F5.15, CMP-03, CMP-05)
-- ============================================================
-- Official sources and effective-dated rule versions are platform data, like lessons. A rule
-- version is written by rules staff, approved by a legal reviewer who is not its author, and
-- published by a rules admin, citing only sources a legal reviewer has checked. Publishing never
-- rewrites the past: a new version starts after every published version of its topic and no
-- earlier than today, and the version before it ends where the new one starts. Nothing here
-- seeds a rule (R16): sources start unreviewed and topics have no versions.

create extension if not exists btree_gist with schema extensions;

-- ── Tables ──────────────────────────────────────────────────

create table legal_sources (
  id uuid primary key default gen_random_uuid(),
  authority_en text not null check (length(authority_en) between 2 and 200),
  authority_ar text not null check (length(authority_ar) between 2 and 200),
  title_en text not null check (length(title_en) between 2 and 300),
  title_ar text not null check (length(title_ar) between 2 and 300),
  official_url text not null check (official_url ~ '^https://\S+$' and length(official_url) <= 1000),
  document_reference text check (length(document_reference) <= 200),
  document_date date,
  retrieved_at timestamptz,
  content_hash text check (content_hash ~ '^[0-9a-f]{64}$'),
  category text not null check (category in (
    'registration', 'licensing', 'tax', 'einvoicing', 'labour', 'ssc', 'pdp', 'payments', 'finance', 'consumer', 'trade', 'sector', 'other')),
  review_state text not null default 'unreviewed' check (review_state in ('unreviewed', 'approved', 'archived')),
  -- The legal reviewer who opened the official URL and checked it, and when.
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  superseded_by uuid references legal_sources(id),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  check (superseded_by is distinct from id),
  check (review_state <> 'approved' or (reviewed_by is not null and reviewed_at is not null))
);
create unique index legal_sources_current_url on legal_sources (official_url) where review_state <> 'archived';

create table legal_topics (
  id uuid primary key default gen_random_uuid(),
  code text unique not null check (code ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' and length(code) <= 80),
  domain text not null check (domain in (
    'registration', 'licensing', 'income_tax', 'sales_tax', 'einvoicing', 'labour', 'ssc', 'pdp', 'consumer', 'trade', 'sector', 'other')),
  title_en text not null check (length(title_en) between 2 and 200),
  title_ar text not null check (length(title_ar) between 2 and 200),
  -- The numeric parameters a version of this topic may carry and their units; calculators read
  -- them by key. Mirrors src/sme/compliance/ruleParams.ts.
  param_units jsonb not null default '{}' check (jsonb_typeof(param_units) = 'object'),
  sort_order int not null default 100
);

create table legal_rule_versions (
  id uuid primary key default gen_random_uuid(),
  topic_id uuid not null references legal_topics(id),
  version int not null check (version > 0),
  state text not null default 'draft' check (state in ('draft', 'in_review', 'approved', 'published', 'retired')),
  -- Half-open: in force from effective_from up to, not including, effective_to.
  effective_from date not null,
  effective_to date,
  applicability jsonb not null check (jsonb_typeof(applicability) = 'object'),  -- condition tree, W3b-05
  parameters jsonb not null default '{}' check (jsonb_typeof(parameters) = 'object'),
  obligation_template jsonb check (obligation_template is null or jsonb_typeof(obligation_template) = 'object'),
  summary_en text not null check (length(summary_en) between 1 and 2000),
  summary_ar text not null check (length(summary_ar) between 1 and 2000),
  interpretation_en text check (length(interpretation_en) <= 8000),
  interpretation_ar text check (length(interpretation_ar) <= 8000),
  source_ids uuid[] not null check (cardinality(source_ids) between 1 and 20),
  author_id uuid not null references auth.users(id),
  submitted_at timestamptz,
  reviewer_id uuid references auth.users(id),
  -- Shown to businesses beside the review date; taken from the reviewer's profile at approval.
  reviewer_name text,
  approved_at timestamptz,
  review_note text check (length(review_note) <= 2000),
  published_by uuid references auth.users(id),
  published_at timestamptz,
  retired_at timestamptz,
  retired_reason text check (length(retired_reason) <= 1000),
  change_note text check (length(change_note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (topic_id, version),
  check (effective_to is null or effective_to > effective_from)
);
alter table legal_rule_versions add constraint legal_rule_versions_no_overlap
  exclude using gist (topic_id with =, daterange(effective_from, coalesce(effective_to, 'infinity'::date), '[)') with &&)
  where (state = 'published');
create index legal_rule_versions_topic_idx on legal_rule_versions (topic_id, state, effective_from);

-- ── Who reads what ──────────────────────────────────────────

-- Members of an SME organization allowed to read compliance guidance (CMP-03).
create or replace function compliance_can_read()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from org_members m
    where m.user_id = auth.uid() and m.is_active and m.revoked_at is null
      and sme_enabled(m.org_id) and sme_has_perm(m.org_id, 'sme.compliance.read')
  );
$$;

alter table legal_sources enable row level security;
alter table legal_topics enable row level security;
alter table legal_rule_versions enable row level security;

create policy legal_topics_select on legal_topics for select to authenticated
  using ((select is_staff(null)) or (select compliance_can_read()));
-- Businesses see sources a legal reviewer has checked (and archived ones that history cites);
-- regulated lessons cite them too.
create policy legal_sources_select on legal_sources for select to authenticated
  using ((select is_staff(null))
    or (review_state in ('approved', 'archived') and ((select compliance_can_read()) or (select content_can_read()))));
-- Drafts and review data are staff-only; businesses see published versions, past and scheduled.
create policy legal_rule_versions_select on legal_rule_versions for select to authenticated
  using ((select is_staff(null)) or (state = 'published' and (select compliance_can_read())));

revoke all on legal_sources, legal_topics, legal_rule_versions from anon, authenticated;
grant select on legal_sources, legal_topics, legal_rule_versions to authenticated;

-- ── Sources ─────────────────────────────────────────────────

create or replace function legal_source_lock(p_source uuid)
returns legal_sources
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row legal_sources;
begin
  select * into v_row from legal_sources where id = p_source for update;
  if not found then perform sme_fail('NOT_FOUND', '{"field":"source"}'); end if;
  return v_row;
end;
$$;

create or replace function legal_source_create(p_source jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform content_require_staff(array['rules_admin', 'legal_reviewer', 'compliance_lead']);
  if jsonb_typeof(p_source) is distinct from 'object' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_body"}'); end if;
  begin
    insert into legal_sources (authority_en, authority_ar, title_en, title_ar, official_url, document_reference, document_date, category, created_by)
    values (
      sme_json_text(p_source, 'authority_en', 200, true),
      sme_json_text(p_source, 'authority_ar', 200, true),
      sme_json_text(p_source, 'title_en', 300, true),
      sme_json_text(p_source, 'title_ar', 300, true),
      sme_json_text(p_source, 'official_url', 1000, true),
      sme_json_text(p_source, 'document_reference', 200),
      nullif(p_source ->> 'document_date', '')::date,
      sme_json_text(p_source, 'category', 40, true),
      auth.uid())
    returning id into v_id;
  exception
    when check_violation or invalid_datetime_format or datetime_field_overflow then
      perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_source"}');
    when unique_violation then
      perform sme_fail('VALIDATION_FAILED', '{"field":"official_url","reason":"already_registered"}');
  end;
  perform sme_audit(null, 'legal_source.created', 'legal_source', v_id, null, null, jsonb_build_object('url', p_source ->> 'official_url'), null);
  return v_id;
end;
$$;

-- Approval records that this reviewer opened the official URL now and found it authoritative.
create or replace function legal_source_approve(p_source uuid, p_content_hash text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row legal_sources;
begin
  perform content_require_staff(array['legal_reviewer']);
  v_row := legal_source_lock(p_source);
  if v_row.review_state <> 'unreviewed' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_state"}'); end if;
  if p_content_hash is not null and p_content_hash !~ '^[0-9a-f]{64}$' then
    perform sme_fail('VALIDATION_FAILED', '{"field":"content_hash"}');
  end if;
  update legal_sources set review_state = 'approved', reviewed_by = auth.uid(), reviewed_at = now(), retrieved_at = now(),
    content_hash = coalesce(p_content_hash, content_hash)
  where id = p_source;
  perform sme_audit(null, 'legal_source.approved', 'legal_source', p_source, null, null,
    jsonb_build_object('url', v_row.official_url, 'content_hash', p_content_hash), null);
  return jsonb_build_object('source_id', p_source, 'review_state', 'approved');
end;
$$;

create or replace function legal_source_archive(p_source uuid, p_superseded_by uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row legal_sources;
begin
  perform content_require_staff(array['legal_reviewer']);
  v_row := legal_source_lock(p_source);
  if v_row.review_state = 'archived' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_state"}'); end if;
  if p_superseded_by is not null and (p_superseded_by = p_source
      or not exists (select 1 from legal_sources where id = p_superseded_by and review_state <> 'archived')) then
    perform sme_fail('VALIDATION_FAILED', '{"field":"superseded_by"}');
  end if;
  update legal_sources set review_state = 'archived', superseded_by = p_superseded_by where id = p_source;
  perform sme_audit(null, 'legal_source.archived', 'legal_source', p_source, null, null,
    jsonb_build_object('url', v_row.official_url, 'superseded_by', p_superseded_by, 'was', v_row.review_state), null);
  return jsonb_build_object('source_id', p_source, 'review_state', 'archived');
end;
$$;

-- ── Rule versions ───────────────────────────────────────────

create or replace function legal_rule_lock(p_version uuid)
returns legal_rule_versions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row legal_rule_versions;
begin
  select * into v_row from legal_rule_versions where id = p_version for update;
  if not found then perform sme_fail('NOT_FOUND', '{"field":"version"}'); end if;
  return v_row;
end;
$$;

-- Parameters are { "<key>": { "value": "<non-negative decimal>", "unit": "percent|money_minor|number" } },
-- with keys and units the topic allows. Money is whole minor units.
create or replace function legal_rule_check_params(p_units jsonb, p_params jsonb)
returns void
language plpgsql
immutable
as $$
declare
  r record;
begin
  if jsonb_typeof(p_params) is distinct from 'object' then perform sme_fail('VALIDATION_FAILED', '{"field":"parameters"}'); end if;
  for r in select key, value from jsonb_each(p_params) loop
    if not (p_units ? r.key)
       or jsonb_typeof(r.value) is distinct from 'object'
       or (r.value ->> 'unit') is distinct from (p_units ->> r.key)
       or coalesce(r.value ->> 'value', '') !~ '^\d{1,12}(\.\d{1,6})?$'
       or ((r.value ->> 'unit') = 'money_minor' and (r.value ->> 'value') like '%.%') then
      perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'parameters', 'key', r.key));
    end if;
  end loop;
end;
$$;

create or replace function legal_rule_source_ids(p_draft jsonb)
returns uuid[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
begin
  if jsonb_typeof(p_draft -> 'source_ids') is distinct from 'array' then
    perform sme_fail('VALIDATION_FAILED', '{"field":"source_ids","reason":"required"}');
  end if;
  begin
    v_ids := array(select distinct x::uuid from jsonb_array_elements_text(p_draft -> 'source_ids') x);
  exception when invalid_text_representation then
    perform sme_fail('VALIDATION_FAILED', '{"field":"source_ids"}');
  end;
  if cardinality(v_ids) not between 1 and 20
     or exists (select 1 from unnest(v_ids) s left join legal_sources l on l.id = s and l.review_state <> 'archived' where l.id is null) then
    perform sme_fail('VALIDATION_FAILED', '{"field":"source_ids"}');
  end if;
  return v_ids;
end;
$$;

-- Creates the next version of a topic (p_version null) or replaces the author's own draft.
create or replace function rule_version_save_draft(p_topic_code text, p_version uuid, p_draft jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_topic legal_topics;
  v_row legal_rule_versions;
  v_sources uuid[];
  v_next int;
begin
  perform content_require_staff(array['rules_admin', 'legal_reviewer', 'compliance_lead']);
  if jsonb_typeof(p_draft) is distinct from 'object' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_body"}'); end if;
  if p_version is null then
    select * into v_topic from legal_topics where code = p_topic_code for update;
    if not found then perform sme_fail('NOT_FOUND', '{"field":"topic"}'); end if;
  else
    v_row := legal_rule_lock(p_version);
    if v_row.state <> 'draft' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_state"}'); end if;
    if v_row.author_id <> auth.uid() then perform sme_fail('ACCESS_DENIED', '{"reason":"not_author"}'); end if;
    select * into v_topic from legal_topics where id = v_row.topic_id;
  end if;

  perform legal_rule_check_params(v_topic.param_units, coalesce(p_draft -> 'parameters', '{}'));
  if jsonb_typeof(p_draft -> 'applicability') is distinct from 'object' then
    perform sme_fail('VALIDATION_FAILED', '{"field":"applicability"}');
  end if;
  if p_draft ? 'obligation_template' and jsonb_typeof(p_draft -> 'obligation_template') not in ('object', 'null') then
    perform sme_fail('VALIDATION_FAILED', '{"field":"obligation_template"}');
  end if;
  v_sources := legal_rule_source_ids(p_draft);

  begin
    if p_version is null then
      select coalesce(max(version), 0) + 1 into v_next from legal_rule_versions where topic_id = v_topic.id;
      insert into legal_rule_versions (topic_id, version, effective_from, effective_to, applicability, parameters, obligation_template,
        summary_en, summary_ar, interpretation_en, interpretation_ar, source_ids, change_note, author_id)
      values (v_topic.id, v_next,
        (p_draft ->> 'effective_from')::date, nullif(p_draft ->> 'effective_to', '')::date,
        p_draft -> 'applicability', coalesce(p_draft -> 'parameters', '{}'), nullif(p_draft -> 'obligation_template', 'null'::jsonb),
        sme_json_text(p_draft, 'summary_en', 2000, true), sme_json_text(p_draft, 'summary_ar', 2000, true),
        sme_json_text(p_draft, 'interpretation_en', 8000), sme_json_text(p_draft, 'interpretation_ar', 8000),
        v_sources, sme_json_text(p_draft, 'change_note', 1000), auth.uid())
      returning * into v_row;
    else
      update legal_rule_versions set
        effective_from = (p_draft ->> 'effective_from')::date,
        effective_to = nullif(p_draft ->> 'effective_to', '')::date,
        applicability = p_draft -> 'applicability',
        parameters = coalesce(p_draft -> 'parameters', '{}'),
        obligation_template = nullif(p_draft -> 'obligation_template', 'null'::jsonb),
        summary_en = sme_json_text(p_draft, 'summary_en', 2000, true),
        summary_ar = sme_json_text(p_draft, 'summary_ar', 2000, true),
        interpretation_en = sme_json_text(p_draft, 'interpretation_en', 8000),
        interpretation_ar = sme_json_text(p_draft, 'interpretation_ar', 8000),
        source_ids = v_sources,
        change_note = sme_json_text(p_draft, 'change_note', 1000),
        updated_at = now()
      where id = p_version
      returning * into v_row;
    end if;
  exception
    when not_null_violation or check_violation or invalid_datetime_format or datetime_field_overflow then
      perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_draft"}');
  end;
  perform sme_audit(null, 'rule_version.draft_saved', 'legal_rule_version', v_row.id, null, null,
    jsonb_build_object('topic', v_topic.code, 'version', v_row.version), null);
  return jsonb_build_object('version_id', v_row.id, 'version', v_row.version, 'state', v_row.state);
end;
$$;

create or replace function rule_version_submit(p_version uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row legal_rule_versions;
begin
  perform content_require_staff(array['rules_admin', 'legal_reviewer', 'compliance_lead']);
  v_row := legal_rule_lock(p_version);
  if v_row.state <> 'draft' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_state"}'); end if;
  update legal_rule_versions set state = 'in_review', submitted_at = now(), updated_at = now(),
    reviewer_id = null, reviewer_name = null, approved_at = null
  where id = p_version;
  perform sme_audit(null, 'rule_version.submitted', 'legal_rule_version', p_version, null, null, jsonb_build_object('version', v_row.version), null);
  return jsonb_build_object('version_id', p_version, 'state', 'in_review');
end;
$$;

-- Four eyes: a legal reviewer approves a version someone else wrote.
create or replace function rule_version_approve(p_version uuid, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row legal_rule_versions;
  v_name text;
begin
  perform content_require_staff(array['legal_reviewer']);
  v_row := legal_rule_lock(p_version);
  if v_row.state <> 'in_review' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_state"}'); end if;
  if v_row.author_id = auth.uid() then perform sme_fail('ACCESS_DENIED', '{"reason":"own_version"}'); end if;
  if length(p_note) > 2000 then perform sme_fail('VALIDATION_FAILED', '{"field":"note","reason":"too_long"}'); end if;
  select nullif(btrim(coalesce(raw_user_meta_data ->> 'full_name', raw_user_meta_data ->> 'name', '')), '') into v_name
  from auth.users where id = auth.uid();
  update legal_rule_versions set state = 'approved', reviewer_id = auth.uid(), reviewer_name = left(v_name, 120), approved_at = now(),
    review_note = coalesce(nullif(btrim(p_note), ''), review_note), updated_at = now()
  where id = p_version;
  perform sme_audit(null, 'rule_version.approved', 'legal_rule_version', p_version, null, null, jsonb_build_object('version', v_row.version), null);
  return jsonb_build_object('version_id', p_version, 'state', 'approved');
end;
$$;

create or replace function rule_version_request_changes(p_version uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row legal_rule_versions;
begin
  perform content_require_staff(array['legal_reviewer']);
  v_row := legal_rule_lock(p_version);
  if v_row.state not in ('in_review', 'approved') then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_state"}'); end if;
  if v_row.author_id = auth.uid() then perform sme_fail('ACCESS_DENIED', '{"reason":"own_version"}'); end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null then perform sme_fail('VALIDATION_FAILED', '{"field":"note","reason":"required"}'); end if;
  if length(p_note) > 2000 then perform sme_fail('VALIDATION_FAILED', '{"field":"note","reason":"too_long"}'); end if;
  update legal_rule_versions set state = 'draft', review_note = btrim(p_note), reviewer_id = null, reviewer_name = null, approved_at = null,
    updated_at = now()
  where id = p_version;
  perform sme_audit(null, 'rule_version.changes_requested', 'legal_rule_version', p_version, null, null, jsonb_build_object('version', v_row.version), null);
  return jsonb_build_object('version_id', p_version, 'state', 'draft');
end;
$$;

-- Publishing never rewrites the past. The new version must start after every published version
-- of its topic and, when one exists, no earlier than today (Amman); the version before it then
-- ends where the new one starts. A future-dated version leaves the current one in force until
-- its date, when every SME organization is flagged for re-evaluation (RulePublished, W3b-05).
create or replace function rule_version_publish(p_version uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row legal_rule_versions;
  v_prev legal_rule_versions;
  v_today date := (now() at time zone 'Asia/Amman')::date;
  v_available timestamptz;
  v_flagged int;
begin
  perform content_require_staff(array['rules_admin']);
  v_row := legal_rule_lock(p_version);
  if v_row.state <> 'approved' then perform sme_fail('VALIDATION_FAILED', '{"reason":"not_approved"}'); end if;
  if v_row.reviewer_id is null or v_row.reviewer_id = v_row.author_id then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"reviewer_required"}');
  end if;
  if exists (select 1 from unnest(v_row.source_ids) s left join legal_sources l on l.id = s and l.review_state = 'approved' where l.id is null) then
    perform sme_fail('RULE_NOT_VERIFIED', '{"reason":"source_not_approved"}');
  end if;

  perform 1 from legal_topics where id = v_row.topic_id for update;
  select * into v_prev from legal_rule_versions
  where topic_id = v_row.topic_id and state = 'published' order by effective_from desc limit 1;
  if found then
    if v_row.effective_from <= v_prev.effective_from then
      perform sme_fail('RULE_CONFLICT', jsonb_build_object('reason', 'starts_before_current', 'current_from', v_prev.effective_from));
    end if;
    if v_row.effective_from < v_today then
      perform sme_fail('RULE_CONFLICT', jsonb_build_object('reason', 'backdated', 'today', v_today));
    end if;
    if v_prev.effective_to is null or v_prev.effective_to > v_row.effective_from then
      update legal_rule_versions set effective_to = v_row.effective_from, updated_at = now() where id = v_prev.id;
    end if;
  end if;

  update legal_rule_versions set state = 'published', published_by = auth.uid(), published_at = now(), updated_at = now()
  where id = p_version;

  v_available := case when v_row.effective_from > v_today then (v_row.effective_from::timestamp at time zone 'Asia/Amman') else now() end;
  perform sme_emit(o.id, 'RulePublished', jsonb_build_object('ruleVersionId', p_version, 'topicId', v_row.topic_id),
    'rule_published:' || p_version || ':' || o.id, v_available)
  from organizations o where sme_enabled(o.id);
  get diagnostics v_flagged = row_count;

  perform sme_audit(null, 'rule_version.published', 'legal_rule_version', p_version, null, null,
    jsonb_build_object('topic', v_row.topic_id, 'version', v_row.version, 'effective_from', v_row.effective_from,
      'previous_version', v_prev.id, 'organizations_flagged', v_flagged), null);
  return jsonb_build_object('version_id', p_version, 'state', 'published', 'effective_from', v_row.effective_from,
    'in_force', v_row.effective_from <= v_today, 'previous_version_id', v_prev.id, 'organizations_flagged', v_flagged);
end;
$$;

-- Unpublished versions can be abandoned; a published one only before it takes effect, which hands
-- its dates back to the version before it. A version already in force is history and stays.
create or replace function rule_version_retire(p_version uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row legal_rule_versions;
  v_today date := (now() at time zone 'Asia/Amman')::date;
  v_prev uuid;
begin
  perform content_require_staff(array['rules_admin']);
  v_row := legal_rule_lock(p_version);
  if v_row.state = 'retired' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_state"}'); end if;
  if v_row.state = 'published' and v_row.effective_from <= v_today then
    perform sme_fail('RULE_CONFLICT', '{"reason":"in_force"}');
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then perform sme_fail('VALIDATION_FAILED', '{"field":"reason","reason":"required"}'); end if;
  if length(p_reason) > 1000 then perform sme_fail('VALIDATION_FAILED', '{"field":"reason","reason":"too_long"}'); end if;

  perform 1 from legal_topics where id = v_row.topic_id for update;
  update legal_rule_versions set state = 'retired', retired_at = now(), retired_reason = btrim(p_reason), updated_at = now()
  where id = p_version;
  if v_row.state = 'published' then
    update legal_rule_versions set effective_to = v_row.effective_to, updated_at = now()
    where id = (select id from legal_rule_versions
                where topic_id = v_row.topic_id and state = 'published' and effective_from < v_row.effective_from
                order by effective_from desc limit 1)
    returning id into v_prev;
    delete from sme_outbox
    where event_type = 'RulePublished' and processed_at is null and payload ->> 'ruleVersionId' = p_version::text;
  end if;
  perform sme_audit(null, 'rule_version.retired', 'legal_rule_version', p_version, null, null,
    jsonb_build_object('was', v_row.state, 'version', v_row.version, 'restored_version', v_prev), null, btrim(p_reason));
  return jsonb_build_object('version_id', p_version, 'state', 'retired', 'restored_version_id', v_prev);
end;
$$;

-- ── Calculators read published parameters only (W3a-05) ─────

-- Every published version's parameters with its dates; the calculation picks the one in force on
-- the date it needs. valid_to is inclusive, so it is the day before effective_to.
create or replace function sme_calc_context(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform sme_require(p_org, 'sme.calc.run');
  return jsonb_build_object(
    'as_of', (now() at time zone 'Asia/Amman')::date,
    'params', coalesce((
      select jsonb_agg(jsonb_build_object(
          'key', p.key,
          'value', p.value ->> 'value',
          'unit', p.value ->> 'unit',
          'rule_version_id', v.id,
          'source_url', (select l.official_url from unnest(v.source_ids) with ordinality s(id, n)
                         join legal_sources l on l.id = s.id order by s.n limit 1),
          'valid_from', v.effective_from,
          'valid_to', v.effective_to - 1)
        order by p.key, v.effective_from)
      from legal_rule_versions v
      cross join lateral jsonb_each(v.parameters) p
      where v.state = 'published'), '[]'::jsonb));
end;
$$;

-- ── Regulated lessons cite checked sources (W3b-01 left this to W3b-04) ─────

create or replace function content_publish(p_version uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row content_versions;
  v_regulated boolean;
  v_previous uuid;
begin
  perform content_require_staff(array['content_editor', 'subject_reviewer', 'compliance_lead']);
  v_row := content_lock_version(p_version);
  if v_row.state <> 'approved' then perform sme_fail('VALIDATION_FAILED', '{"reason":"not_approved"}'); end if;
  if v_row.reviewer_id is null or v_row.reviewer_id = v_row.author_id then perform sme_fail('VALIDATION_FAILED', '{"reason":"reviewer_required"}'); end if;
  select regulated into v_regulated from content_items where id = v_row.item_id;
  if v_regulated then
    if v_row.legal_reviewer_id is null or v_row.legal_reviewer_id = v_row.author_id then
      perform sme_fail('VALIDATION_FAILED', '{"reason":"legal_review_required"}');
    end if;
    if cardinality(v_row.legal_source_ids) = 0 then perform sme_fail('VALIDATION_FAILED', '{"reason":"legal_source_required"}'); end if;
    if exists (select 1 from unnest(v_row.legal_source_ids) s left join legal_sources l on l.id = s and l.review_state = 'approved' where l.id is null) then
      perform sme_fail('VALIDATION_FAILED', '{"reason":"legal_source_not_approved"}');
    end if;
    if v_row.valid_from is null then perform sme_fail('VALIDATION_FAILED', '{"reason":"valid_from_required"}'); end if;
  end if;

  update content_versions set state = 'retired' where item_id = v_row.item_id and locale = v_row.locale and state = 'published'
  returning id into v_previous;
  update content_versions set state = 'published', published_at = now() where id = p_version;
  perform sme_audit(null, 'content.published', 'content_version', p_version, null, null,
    jsonb_build_object('item', v_row.item_id, 'locale', v_row.locale, 'version', v_row.version, 'retired', v_previous), null);
  return jsonb_build_object('version_id', p_version, 'state', 'published', 'retired_version_id', v_previous);
end;
$$;

-- ── Grants ──────────────────────────────────────────────────

revoke all on function compliance_can_read() from public, anon;
revoke all on function legal_source_lock(uuid) from public, anon, authenticated;
revoke all on function legal_rule_lock(uuid) from public, anon, authenticated;
revoke all on function legal_rule_check_params(jsonb, jsonb) from public, anon, authenticated;
revoke all on function legal_rule_source_ids(jsonb) from public, anon, authenticated;
revoke all on function legal_source_create(jsonb) from public, anon;
revoke all on function legal_source_approve(uuid, text) from public, anon;
revoke all on function legal_source_archive(uuid, uuid) from public, anon;
revoke all on function rule_version_save_draft(text, uuid, jsonb) from public, anon;
revoke all on function rule_version_submit(uuid) from public, anon;
revoke all on function rule_version_approve(uuid, text) from public, anon;
revoke all on function rule_version_request_changes(uuid, text) from public, anon;
revoke all on function rule_version_publish(uuid) from public, anon;
revoke all on function rule_version_retire(uuid, text) from public, anon;
grant execute on function compliance_can_read() to authenticated;
grant execute on function legal_source_create(jsonb) to authenticated;
grant execute on function legal_source_approve(uuid, text) to authenticated;
grant execute on function legal_source_archive(uuid, uuid) to authenticated;
grant execute on function rule_version_save_draft(text, uuid, jsonb) to authenticated;
grant execute on function rule_version_submit(uuid) to authenticated;
grant execute on function rule_version_approve(uuid, text) to authenticated;
grant execute on function rule_version_request_changes(uuid, text) to authenticated;
grant execute on function rule_version_publish(uuid) to authenticated;
grant execute on function rule_version_retire(uuid, text) to authenticated;

-- ── Seeds (production-safe: no rule versions) ───────────────

-- Blueprint §14 source families, unreviewed until a legal reviewer checks each URL.
insert into legal_sources (authority_en, authority_ar, title_en, title_ar, official_url, category) values
  ('Income and Sales Tax Department', 'دائرة ضريبة الدخل والمبيعات',
   'National e-invoicing system: registration and manuals', 'نظام الفوترة الوطني الإلكتروني: التسجيل والأدلة',
   'https://www.istd.gov.jo/EN/Pages/Billing_system', 'einvoicing'),
  ('Income and Sales Tax Department', 'دائرة ضريبة الدخل والمبيعات',
   'Electronic tax services catalogue', 'دليل الخدمات الضريبية الإلكترونية',
   'https://istd.gov.jo/EBV4.0/Root_Storage/EN/EB_Info_Page/Electronic_Services_in_Income_and_Sales_Tax_Department.pdf', 'tax'),
  ('Ministry of Industry, Trade and Supply', 'وزارة الصناعة والتجارة والتموين',
   'Sole establishment and trade name guidance', 'إرشادات المؤسسة الفردية والاسم التجاري',
   'https://mit.gov.jo/Ar/Modules/FAQ', 'registration'),
  ('Companies Control Department', 'دائرة مراقبة الشركات',
   'Company registration services', 'خدمات تسجيل الشركات',
   'https://portal.ccd.gov.jo/home/homepage', 'registration'),
  ('Jordan Payments and Clearing Company', 'الشركة الأردنية لأنظمة الدفع والتقاص',
   'Payment systems: CliQ, JoMoPay and eFAWATEERcom', 'أنظمة الدفع: كليك وجوموباي وإي فواتيركم',
   'https://www.jopacc.com/faqs/jopacc-faqs', 'payments'),
  ('Social Security Corporation', 'المؤسسة العامة للضمان الاجتماعي',
   'Social Security Law and instructions', 'قانون الضمان الاجتماعي والتعليمات',
   'https://www.ssc.gov.jo/', 'ssc'),
  ('Ministry of Labour', 'وزارة العمل',
   'Labour regulation and employment services', 'تنظيم العمل وخدمات التشغيل',
   'https://www.mol.gov.jo/', 'labour'),
  ('Central Bank of Jordan', 'البنك المركزي الأردني',
   'Instructions, including open finance', 'التعليمات، بما فيها التمويل المفتوح',
   'https://www.cbj.gov.jo/EN/List/Instructions_', 'finance'),
  ('Ministry of Digital Economy and Entrepreneurship', 'وزارة الاقتصاد الرقمي والريادة',
   'Personal Data Protection Law and regulations', 'قانون حماية البيانات الشخصية وأنظمته',
   'https://www.modee.gov.jo/EN/List/The_law_regulations_and_instructions', 'pdp'),
  ('Greater Amman Municipality', 'أمانة عمّان الكبرى',
   'Licensing information', 'معلومات الترخيص',
   'https://amman.jo/ar/main/index.aspx', 'licensing');

-- Neutral topics for the MVP domains. Reviewers write their versions.
insert into legal_topics (code, domain, title_en, title_ar, param_units, sort_order) values
  ('jo.registration', 'registration', 'Registering the business', 'تسجيل النشاط التجاري', '{}', 10),
  ('jo.licensing', 'licensing', 'Municipal and profession licences', 'رخص المهن والبلدية', '{}', 20),
  ('jo.income_tax', 'income_tax', 'Income tax', 'ضريبة الدخل', '{}', 30),
  ('jo.sales_tax', 'sales_tax', 'General sales tax', 'الضريبة العامة على المبيعات', '{"jo.gst.standard_rate":"percent"}', 40),
  ('jo.einvoicing', 'einvoicing', 'E-invoicing (JoFotara)', 'الفوترة الإلكترونية (جو فوترة)', '{}', 50),
  ('jo.labour', 'labour', 'Employing people', 'توظيف العاملين', '{}', 60),
  ('jo.ssc', 'ssc', 'Social security (SSC)', 'الضمان الاجتماعي', '{"jo.ssc.employer_rate":"percent","jo.ssc.wage_cap_monthly":"money_minor"}', 70),
  ('jo.pdp', 'pdp', 'Personal data protection', 'حماية البيانات الشخصية', '{}', 80);
