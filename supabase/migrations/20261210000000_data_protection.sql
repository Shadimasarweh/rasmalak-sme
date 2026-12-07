-- ============================================================
-- DATA PROTECTION (W3b-08, F5.09): privacy notice, owner data export, deletion requests
-- ============================================================
-- Platform mechanics only. The notice text, the owner guidance, the lawful bases and the retention
-- periods come from counsel and the legal reviewer (gate G3); nothing here is legal content (R16).

-- ── Placeholders for reviewers ──────────────────────────────
-- The platform registers the two regulated items so the app can find them by slug; staff write,
-- review and publish every version. A registered item has no human author.
alter table content_items alter column created_by drop not null;

insert into content_items (slug, kind, regulated, level, topic_tags) values
  ('privacy-notice', 'notice', true, null, array['pdp']),
  ('pdp-owner-guide', 'playbook', true, 'beginner', array['pdp'])
on conflict (slug) do nothing;

-- The published privacy notice, per locale, for anyone (sign-up shows it before an account exists).
-- The label is what a consent records as the notice version.
create or replace function content_published_notice(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(v.locale, jsonb_build_object(
           'version', v.version,
           'label', i.slug || '/' || v.locale || '/v' || v.version,
           'title', v.title, 'summary', v.summary, 'body', v.body,
           'valid_from', v.valid_from, 'published_at', v.published_at)), '{}'::jsonb)
    from content_items i
    join content_versions v on v.item_id = i.id and v.state = 'published'
   where i.slug = p_slug and i.kind = 'notice';
$$;

-- ── Requests ────────────────────────────────────────────────
-- Every export and every deletion request is tracked here. Deletion requests wait on hold: nothing
-- is purged until the retention policy (gate G3) says what may go and what the law keeps.
create table sme_data_requests (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references organizations(id) on delete restrict,
  kind          text not null check (kind in ('export', 'deletion')),
  scope         text not null check (scope in ('organization', 'personal')),
  status        text not null check (status in ('completed', 'on_hold', 'withdrawn')),
  hold_reason   text check (hold_reason in ('retention_policy_pending')),
  note          text check (length(note) <= 1000),
  details       jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  requested_by  uuid not null references auth.users(id),
  closed_at     timestamptz,
  created_at    timestamptz not null default now(),
  check (kind = 'deletion' or (scope = 'organization' and status = 'completed')),
  check ((status = 'on_hold') = (hold_reason is not null))
);
create index sme_data_requests_org_idx on sme_data_requests (org_id, created_at desc);
create unique index sme_data_requests_one_open_org on sme_data_requests (org_id)
  where kind = 'deletion' and scope = 'organization' and status = 'on_hold';
create unique index sme_data_requests_one_open_personal on sme_data_requests (org_id, requested_by)
  where kind = 'deletion' and scope = 'personal' and status = 'on_hold';

create or replace function sme_is_owner(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from org_members
                  where org_id = p_org and user_id = auth.uid() and role = 'owner' and is_active and revoked_at is null);
$$;

alter table sme_data_requests enable row level security;
create policy sme_data_requests_select on sme_data_requests for select to authenticated
  using (requested_by = auth.uid() or sme_is_owner(org_id) or is_staff('compliance_lead'));
revoke all on sme_data_requests from anon, authenticated;
grant select on sme_data_requests to authenticated;

-- ── What an export contains ─────────────────────────────────
-- Every table that holds an organization's rows is listed, included or not, with the reason when
-- not. pgTAP fails when a new tenant table is missing here, so a new table is a decision, not a gap.
-- parent_table: rows found through a parent that carries org_id. order_by: a unique key, for paging.
-- omit_columns: never selected (credentials, storage paths, full identifier values: lists and
-- exports see the last four digits only).
create or replace function sme_data_export_tables()
returns table (table_name text, grp text, org_column text, parent_table text, order_by text,
               omit_columns text[], included boolean, reason text)
language sql
immutable
as $$
  values
    ('organizations',                   'organization', 'id',     null, 'id', '{}'::text[], true,  null),
    ('org_members',                     'organization', 'org_id', null, 'id', '{}',         true,  null),
    ('org_roles',                       'organization', 'org_id', null, 'id', '{}',         true,  null),
    ('org_invitations',                 'organization', 'org_id', null, 'id', '{token_hash}', true, null),
    ('sme_business_profiles',           'organization', 'org_id', null, 'org_id', '{}',     true,  null),
    ('sme_profile_facts',               'organization', 'org_id', null, 'fact_key', '{}',   true,  null),
    ('user_consents',                   'organization', 'org_id', null, 'id', '{}',         true,  null),
    ('sme_data_requests',               'organization', 'org_id', null, 'id', '{}',         true,  null),
    ('sme_accounts',                    'money',        'org_id', null, 'id', '{}',         true,  null),
    ('sme_categories',                  'money',        'org_id', null, 'id', '{}',         true,  null),
    ('sme_transactions',                'money',        'org_id', null, 'id', '{}',         true,  null),
    ('sme_transaction_classifications', 'money',        'org_id', null, 'id', '{}',         true,  null),
    ('sme_import_batches',              'money',        'org_id', null, 'id', '{storage_path}', true, null),
    ('sme_import_rows',                 'money',        'org_id', null, 'id', '{}',         true,  null),
    ('sme_party_identifiers',           'registers',    'org_id', null, 'id', '{value}',    true,  null),
    ('sme_invoices',                    'registers',    'org_id', null, 'id', '{}',         true,  null),
    ('sme_invoice_lines',               'registers',    'org_id', null, 'id', '{}',         true,  null),
    ('sme_invoice_allocations',         'registers',    'org_id', null, 'id', '{}',         true,  null),
    ('sme_bills',                       'registers',    'org_id', null, 'id', '{}',         true,  null),
    ('sme_bill_lines',                  'registers',    'org_id', null, 'id', '{}',         true,  null),
    ('sme_bill_allocations',            'registers',    'org_id', null, 'id', '{}',         true,  null),
    ('sme_scheduled_items',             'planning',     'org_id', null, 'id', '{}',         true,  null),
    ('sme_scenarios',                   'planning',     'org_id', null, 'id', '{}',         true,  null),
    ('sme_forecast_settings',           'planning',     'org_id', null, 'org_id', '{}',     true,  null),
    ('sme_forecast_runs',               'planning',     'org_id', null, 'id', '{}',         true,  null),
    ('sme_calculation_records',         'planning',     'org_id', null, 'id', '{}',         true,  null),
    ('sme_kpi_snapshots',               'planning',     'org_id', null, 'period_key,kpi_version', '{}', true, null),
    ('sme_actions',                     'planning',     'org_id', null, 'id', '{}',         true,  null),
    ('sme_action_settings',             'planning',     'org_id', null, 'rule_code', '{}',  true,  null),
    ('sme_applicability_evaluations',   'compliance',   'org_id', null, 'id', '{}',         true,  null),
    ('sme_obligations',                 'compliance',   'org_id', null, 'id', '{}',         true,  null),
    ('sme_obligation_reminders',        'compliance',   'org_id', null, 'obligation_id,due_date,offset_days', '{}', true, null),
    ('crm_contacts',                    'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_companies',                   'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_pipelines',                   'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_deal_stages',                 'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_deals',                       'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_deal_stage_history',          'sales',        null,     'crm_deals', 'id', '{}',  true,  null),
    ('crm_tasks',                       'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_communications',              'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_documents',                   'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_document_versions',           'sales',        null,     'crm_documents', 'id', '{}', true, null),
    ('crm_document_templates',          'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_custom_field_defs',           'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_workflows',                   'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_workflow_log',                'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_lead_scoring_rules',          'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_routing_rules',               'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_imports',                     'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_outbound_drafts',             'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_notifications',               'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('whatsapp_conversations',          'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('whatsapp_templates',              'sales',        'org_id', null, 'id', '{}',         true,  null),
    ('lesson_progress',                 'learning',     'org_id', null, 'user_id,item_id', '{}', true, null),
    ('lesson_feedback',                 'learning',     'org_id', null, 'id', '{}',         true,  null),
    ('ai_conversations',                'assistant',    'org_id', null, 'id', '{}',         true,  null),
    ('ai_messages',                     'assistant',    'org_id', null, 'id', '{}',         true,  null),
    ('ai_answer_traces',                'assistant',    'org_id', null, 'id', '{}',         true,  null),
    ('sme_audit_events',                'audit',        'org_id', null, 'id', '{}',         true,  null),
    ('crm_audit_log',                   'audit',        'org_id', null, 'id', '{}',         true,  null),
    ('api_keys',                        null, 'org_id', null, null, '{}', false, 'credentials'),
    ('api_webhook_subscriptions',       null, 'org_id', null, null, '{}', false, 'credentials'),
    ('service_connections',             null, 'org_id', null, null, '{}', false, 'credentials'),
    ('event_sync_map',                  null, null, 'service_connections', null, '{}', false, 'credentials'),
    ('whatsapp_accounts',               null, 'org_id', null, null, '{}', false, 'credentials'),
    ('slack_channel_configs',           null, 'org_id', null, null, '{}', false, 'integration_settings'),
    ('subscriptions',                   null, 'org_id', null, null, '{}', false, 'billing'),
    ('billing_invoices',                null, 'org_id', null, null, '{}', false, 'billing'),
    ('payment_methods',                 null, 'org_id', null, null, '{}', false, 'billing'),
    ('sme_idempotency',                 null, 'org_id', null, null, '{}', false, 'internal'),
    ('sme_outbox',                      null, 'org_id', null, null, '{}', false, 'internal'),
    ('sme_action_evaluations',          null, 'org_id', null, null, '{}', false, 'internal'),
    ('sme_product_events',              null, 'org_id', null, null, '{}', false, 'internal'),
    ('api_request_log',                 null, 'org_id', null, null, '{}', false, 'internal'),
    ('health_events',                   null, 'org_id', null, null, '{}', false, 'internal'),
    ('ai_task_runs',                    null, 'org_id', null, null, '{}', false, 'internal')
$$;

-- What the owner's export reads, column by column, so an omitted column is never even selected.
-- Owner only: an export carries every member's records.
create or replace function sme_data_export_manifest(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then perform sme_fail('UNAUTHENTICATED'); end if;
  if not sme_is_owner(p_org) then perform sme_fail('ACCESS_DENIED', '{"reason":"owner_only"}'); end if;
  return jsonb_build_object(
    'tables', (select jsonb_agg(jsonb_build_object('table', t.table_name, 'group', t.grp, 'org_column', t.org_column,
                                                   'parent', t.parent_table, 'order_by', t.order_by,
                                                   'columns', (select jsonb_agg(c.column_name::text order by c.ordinal_position)
                                                                 from information_schema.columns c
                                                                where c.table_schema = 'public' and c.table_name = t.table_name
                                                                  and c.column_name::text <> all (t.omit_columns)))
                                order by t.grp, t.table_name)
                 from sme_data_export_tables() t where t.included),
    'excluded', (select jsonb_agg(jsonb_build_object('table', t.table_name, 'reason', t.reason) order by t.reason, t.table_name)
                   from sme_data_export_tables() t where not t.included));
end;
$$;

-- Recorded once the files are built and before they are returned (R12): a completed export
-- request with the row counts and the digest of what was sent, and its audit event.
create or replace function sme_record_data_export(p_org uuid, p_tables jsonb, p_digest text, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request jsonb := jsonb_build_object('tables', p_tables, 'digest', p_digest);
  v_replay jsonb;
  v_id uuid;
  v_response jsonb;
begin
  if auth.uid() is null then perform sme_fail('UNAUTHENTICATED'); end if;
  if not sme_is_owner(p_org) then perform sme_fail('ACCESS_DENIED', '{"reason":"owner_only"}'); end if;
  if jsonb_typeof(p_tables) is distinct from 'object'
     or exists (select 1 from jsonb_each(p_tables) e
                 where case when jsonb_typeof(e.value) = 'number' then (e.value)::numeric < 0 else true end
                    or e.key not in (select table_name from sme_data_export_tables() where included))
     or coalesce(p_digest, '') !~ '^[0-9a-f]{64}$' then
    perform sme_fail('VALIDATION_FAILED', '{"field":"export"}');
  end if;

  v_replay := sme_idem_begin(p_org, p_idem, 'data.export', v_request);
  if v_replay is not null then return v_replay; end if;

  insert into sme_data_requests (org_id, kind, scope, status, details, requested_by, closed_at)
  values (p_org, 'export', 'organization', 'completed', v_request, auth.uid(), now())
  returning id into v_id;
  perform sme_audit(p_org, 'data.exported', 'data_request', v_id, null, null, v_request, p_correlation_id);

  v_response := jsonb_build_object('request_id', v_id, 'exported_at', now());
  perform sme_idem_finish(p_org, p_idem, 'data.export', v_request, v_response);
  return v_response;
end;
$$;

-- A member asks for their personal data to be deleted; the owner may ask for the organization's.
-- The request waits on hold for the retention policy, and it is audited.
create or replace function sme_data_request_create(p_org uuid, p_scope text, p_note text, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request jsonb := jsonb_build_object('scope', p_scope, 'note', p_note);
  v_replay jsonb;
  v_row sme_data_requests;
  v_response jsonb;
begin
  if auth.uid() is null then perform sme_fail('UNAUTHENTICATED'); end if;
  if not is_org_member(p_org) then perform sme_fail('ACCESS_DENIED'); end if;
  if p_scope not in ('organization', 'personal') or length(coalesce(p_note, '')) > 1000 then
    perform sme_fail('VALIDATION_FAILED', '{"field":"scope"}');
  end if;
  if p_scope = 'organization' and not sme_is_owner(p_org) then perform sme_fail('ACCESS_DENIED', '{"reason":"owner_only"}'); end if;

  v_replay := sme_idem_begin(p_org, p_idem, 'data.deletion_request', v_request);
  if v_replay is not null then return v_replay; end if;

  begin
    insert into sme_data_requests (org_id, kind, scope, status, hold_reason, note, requested_by)
    values (p_org, 'deletion', p_scope, 'on_hold', 'retention_policy_pending', nullif(trim(p_note), ''), auth.uid())
    returning * into v_row;
  exception when unique_violation then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"already_open"}');
  end;
  perform sme_audit(p_org, 'data.deletion_requested', 'data_request', v_row.id, null, to_jsonb(v_row),
    jsonb_build_object('scope', p_scope), p_correlation_id);

  v_response := to_jsonb(v_row);
  perform sme_idem_finish(p_org, p_idem, 'data.deletion_request', v_request, v_response);
  return v_response;
end;
$$;

create or replace function sme_data_request_withdraw(p_request uuid, p_correlation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before sme_data_requests;
  v_row sme_data_requests;
begin
  if auth.uid() is null then perform sme_fail('UNAUTHENTICATED'); end if;
  select * into v_before from sme_data_requests where id = p_request for update;
  if v_before.id is null or v_before.requested_by <> auth.uid() then perform sme_fail('NOT_FOUND'); end if;
  if v_before.status <> 'on_hold' then perform sme_fail('VALIDATION_FAILED', '{"reason":"not_open"}'); end if;

  update sme_data_requests set status = 'withdrawn', hold_reason = null, closed_at = now()
   where id = p_request returning * into v_row;
  perform sme_audit(v_row.org_id, 'data.deletion_withdrawn', 'data_request', v_row.id, to_jsonb(v_before), to_jsonb(v_row),
    jsonb_build_object('scope', v_row.scope), p_correlation_id);
  return to_jsonb(v_row);
end;
$$;

revoke all on function content_published_notice(text) from public;
revoke all on function sme_is_owner(uuid) from public, anon;
revoke all on function sme_data_export_tables() from public, anon;
revoke all on function sme_data_export_manifest(uuid) from public, anon;
revoke all on function sme_record_data_export(uuid, jsonb, text, uuid, text) from public, anon;
revoke all on function sme_data_request_create(uuid, text, text, uuid, text) from public, anon;
revoke all on function sme_data_request_withdraw(uuid, uuid) from public, anon;
grant execute on function content_published_notice(text) to anon, authenticated;
grant execute on function sme_is_owner(uuid) to authenticated;
grant execute on function sme_data_export_tables() to authenticated;
grant execute on function sme_data_export_manifest(uuid) to authenticated;
grant execute on function sme_record_data_export(uuid, jsonb, text, uuid, text) to authenticated;
grant execute on function sme_data_request_create(uuid, text, text, uuid, text) to authenticated;
grant execute on function sme_data_request_withdraw(uuid, uuid) to authenticated;
