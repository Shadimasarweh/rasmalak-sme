-- Baseline tenancy checks: RLS is on everywhere, and no member of one organization can
-- read another organization's rows in any table. Relies on supabase/seed.sql (Org A, Org B).
begin;
create extension if not exists pgtap with schema extensions;

select plan(7);

-- ── Helpers (rolled back with the transaction) ───────────────────────────────

create schema tests;
grant usage on schema tests to authenticated, anon;

-- Tables reachable only through a parent row, with the join that finds the owning organization.
create function tests.child_table_org_sql() returns table (table_name text, org_sql text)
language sql immutable as $$
  values
    ('crm_deal_stage_history', 'select d.org_id from crm_deal_stage_history h join crm_deals d on d.id = h.deal_id'),
    ('crm_document_versions',  'select d.org_id from crm_document_versions v join crm_documents d on d.id = v.document_id'),
    ('event_sync_map',         'select c.org_id from event_sync_map e join service_connections c on c.id = e.connection_id'),
    ('organizations',          'select id as org_id from organizations')
$$;

-- Row count per tenant-scoped table for one organization, as seen by the current role.
create function tests.rows_per_table(p_org uuid) returns table (table_name text, n bigint)
language plpgsql security invoker as $$
declare
  r record;
begin
  for r in
    select c.table_name::text as table_name, format('select org_id from public.%I', c.table_name) as org_sql
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and c.column_name = 'org_id' and t.table_type = 'BASE TABLE'
    union all
    select * from tests.child_table_org_sql()
  loop
    table_name := r.table_name;
    execute format('select count(*) from (%s) s where s.org_id = $1', r.org_sql) into n using p_org;
    return next;
  end loop;
end $$;
grant execute on all functions in schema tests to authenticated, anon;

create function tests.act_as(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on function tests.act_as(uuid) to authenticated;

-- ── 1. RLS everywhere ────────────────────────────────────────────────────────

select is_empty(
  $$ select c.relname::text
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity $$,
  'every public table has row-level security enabled'
);

select is_empty(
  $$ select c.relname::text
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
       and c.relname not in (select table_name from tests.rows_per_table('00000000-0000-4000-b000-00000000000b'))
       and c.relname not in ('crm_vertical_templates', 'crm_workflow_templates', 'sme_lookup_values', 'sme_currencies', 'fx_rates',
                             'platform_staff', 'content_items', 'content_versions',
                             'legal_sources', 'legal_topics', 'legal_rule_versions', 'sme_rate_limits') $$,
  'every table except the global catalogues is covered by the tenancy check'
);

-- ── 2. Fixtures: one Org B row in every tenant-scoped table ──────────────────

do $$
declare
  b  constant uuid := '00000000-0000-4000-b000-00000000000b';
  ub constant uuid := 'b0000000-0000-4000-b000-000000000001';
  v_contact uuid; v_pipeline uuid; v_stage uuid; v_deal uuid; v_workflow uuid;
  v_doc uuid; v_key uuid; v_conn uuid; v_wa uuid;
begin
  select id into v_contact from crm_contacts where org_id = b limit 1;
  select id into v_pipeline from crm_pipelines where org_id = b limit 1;
  select id into v_stage from crm_deal_stages where pipeline_id = v_pipeline order by position limit 1;

  insert into crm_companies (org_id, name, created_by) values (b, 'B Co', ub);
  insert into crm_deals (org_id, pipeline_id, stage_id, title, created_by)
    values (b, v_pipeline, v_stage, 'B deal', ub) returning id into v_deal;
  insert into crm_deal_stage_history (deal_id, to_stage_id, moved_by) values (v_deal, v_stage, ub);
  insert into crm_tasks (org_id, title, created_by) values (b, 'B task', ub);
  insert into crm_communications (org_id, contact_id, type, logged_by) values (b, v_contact, 'note', ub);
  insert into crm_custom_field_defs (org_id, entity_type, field_key, label, field_type)
    values (b, 'contact', 'b_field', 'B field', 'text');
  insert into crm_notifications (org_id, user_id, type, title) values (b, ub, 'info', 'B notice');
  insert into crm_audit_log (org_id, user_id, action, entity_type) values (b, ub, 'create', 'contact');
  insert into crm_imports (org_id, source, entity_type, created_by) values (b, 'csv', 'contact', ub);
  insert into crm_workflows (org_id, name, trigger_type) values (b, 'B workflow', 'deal_created')
    returning id into v_workflow;
  insert into crm_workflow_log (workflow_id, org_id) values (v_workflow, b);
  insert into crm_lead_scoring_rules (org_id, field, operator, value, points) values (b, 'source', 'eq', 'web', 5);
  insert into crm_routing_rules (org_id, name, type) values (b, 'B route', 'manual');
  insert into crm_document_templates (org_id, name, content) values (b, 'B template', 'x');
  insert into crm_documents (org_id, name, file_url) values (b, 'B doc', 'https://example.test/b.pdf')
    returning id into v_doc;
  insert into crm_document_versions (document_id, version, file_url) values (v_doc, 1, 'https://example.test/b1.pdf');
  insert into subscriptions (org_id, plan, seats_included, seats_max) values (b, 'organization', 3, 10);
  insert into billing_invoices (org_id, amount, currency) values (b, 10, 'USD');
  insert into payment_methods (org_id, type) values (b, 'card');
  insert into api_keys (org_id, name, key_hash, key_prefix) values (b, 'B key', 'hash-b', 'rk_b')
    returning id into v_key;
  insert into api_webhook_subscriptions (org_id, api_key_id, url, event_types, secret)
    values (b, v_key, 'https://example.test/hook', array['contact.created'], 's');
  insert into api_request_log (org_id, api_key_id, method, path, status_code) values (b, v_key, 'GET', '/v1/contacts', 200);
  insert into service_connections (org_id, user_id, provider, service_type, access_token)
    values (b, ub, 'google', 'calendar', 'token') returning id into v_conn;
  insert into event_sync_map (connection_id, external_event_id, entity_type, entity_id) values (v_conn, 'ext-1', 'task', v_deal);
  insert into slack_channel_configs (org_id, connection_id, channel_id) values (b, v_conn, 'C1');
  insert into health_events (org_id, event_type, severity, message) values (b, 'sync', 'info', 'ok');
  insert into whatsapp_accounts (org_id, phone_number, waba_id, access_token)
    values (b, '+962700000000', 'waba-b', 'token') returning id into v_wa;
  insert into whatsapp_templates (org_id, account_id, name, language, category, body)
    values (b, v_wa, 'b_template', 'ar', 'utility', 'x');
  insert into whatsapp_conversations (org_id, contact_phone) values (b, '+962700000001');
  insert into org_invitations (org_id, email, role, token_hash, invited_by)
    values (b, 'invitee.b@example.test', 'viewer', 'hash-of-b-token', ub);
  insert into ai_task_runs (org_id, task, provider, model, status, latency_ms, input_digest)
    values (b, 'deal_scoring', 'gemini', 'test-model', 'ok', 10, 'digest-b');
  insert into crm_outbound_drafts (org_id, workflow_id, channel, recipient, payload)
    values (b, v_workflow, 'slack', 'C-B', '{"message":"b"}');
  insert into sme_idempotency (org_id, key, operation, request_hash, response)
    values (b, 'idem-b', 'test', 'hash', '{}');
  insert into sme_audit_events (org_id, action, subject_type, correlation_id)
    values (b, 'test.event', 'test', gen_random_uuid());
  insert into sme_outbox (org_id, event_type, payload, dedupe_key) values (b, 'Test', '{}', 'b-1');
  insert into sme_business_profiles (org_id, legal_name) values (b, 'B Services');
  insert into sme_profile_facts (org_id, fact_key, value, status, source) values (b, 'employees.count', '3', 'known', 'owner');
  insert into user_consents (user_id, org_id, purpose, document_version) values (ub, b, 'ai_processing', 'test');
  insert into sme_actions (org_id, rule_code, rule_version, dedupe_key, severity, title_key, body_key)
    values (b, 'profile.missing_fact', '1', 'b-action', 'info', 't', 'b');
  insert into sme_accounts (id, org_id, kind, name, currency, created_by)
    values ('b1000000-0000-4000-b000-0000000000a1', b, 'bank', 'B bank', 'JOD', ub);
  insert into sme_categories (org_id, code, name_en, name_ar, kind) values (b, 'b_custom', 'B custom', 'ب', 'expense');
  insert into sme_transactions (id, org_id, account_id, value_date, amount_minor, currency, base_amount_minor, source_kind, fingerprint, idempotency_key, created_by)
    values ('b1000000-0000-4000-b000-0000000000f1', b, 'b1000000-0000-4000-b000-0000000000a1', current_date, 1000, 'JOD', 1000, 'manual', 'fp-b', 'idem-b', ub);
  insert into sme_transaction_classifications (org_id, transaction_id, classified_by)
    values (b, 'b1000000-0000-4000-b000-0000000000f1', ub);
  insert into sme_import_batches (id, org_id, account_id, file_name, storage_path, mime_type, byte_size, source_hash, parser_version, uploaded_by, status)
    values ('b1000000-0000-4000-b000-0000000000b1', b, 'b1000000-0000-4000-b000-0000000000a1', 'b.csv',
            b || '/b1000000-0000-4000-b000-0000000000b1/b.csv', 'text/csv', 10, repeat('b', 64), 'sme-import/1', ub, 'in_review');
  insert into sme_import_rows (org_id, batch_id, row_number, raw, status)
    values (b, 'b1000000-0000-4000-b000-0000000000b1', 1, '{}', 'valid');
  insert into sme_party_identifiers (org_id, company_id, kind, value, last4, created_by)
    values (b, (select id from crm_companies where org_id = b limit 1), 'tax_number', 'B0001234', '1234', ub);
  insert into sme_invoices (id, org_id, number, customer_company_id, issue_date, due_date, currency, subtotal_minor, total_minor, idempotency_key, created_by)
    values ('b1000000-0000-4000-b000-0000000000c1', b, 'B-1', (select id from crm_companies where org_id = b limit 1), current_date, current_date, 'JOD', 1000, 1000, 'b-inv', ub);
  insert into sme_invoice_lines (org_id, invoice_id, position, description, quantity, unit_price_minor, line_subtotal_minor, line_tax_minor)
    values (b, 'b1000000-0000-4000-b000-0000000000c1', 1, 'B line', 1, 1000, 1000, 0);
  insert into sme_invoice_allocations (org_id, invoice_id, transaction_id, amount_minor, idempotency_key, created_by)
    values (b, 'b1000000-0000-4000-b000-0000000000c1', 'b1000000-0000-4000-b000-0000000000f1', 500, 'b-alloc', ub);
  insert into sme_bills (id, org_id, supplier_company_id, issue_date, due_date, currency, subtotal_minor, total_minor, idempotency_key, created_by)
    values ('b1000000-0000-4000-b000-0000000000d1', b, (select id from crm_companies where org_id = b limit 1), current_date, current_date, 'JOD', 1000, 1000, 'b-bill', ub);
  insert into sme_bill_lines (org_id, bill_id, position, description, quantity, unit_price_minor, line_subtotal_minor, line_tax_minor)
    values (b, 'b1000000-0000-4000-b000-0000000000d1', 1, 'B bill line', 1, 1000, 1000, 0);
  insert into sme_bill_allocations (org_id, bill_id, transaction_id, amount_minor, idempotency_key, created_by)
    values (b, 'b1000000-0000-4000-b000-0000000000d1', 'b1000000-0000-4000-b000-0000000000f1', 100, 'b-bill-alloc', ub);
  insert into sme_reconciliation_marks (org_id, transaction_id, mark, reason_code, idempotency_key, created_by)
    values (b, 'b1000000-0000-4000-b000-0000000000f1', 'no_match_needed', 'no_document', 'b-rec-mark', ub);
  insert into sme_calculation_records (org_id, calculator_code, calculator_version, as_of, input_snapshot, output, created_by)
    values (b, 'break_even', '1.0.0', current_date, '{}', '{"figures":[],"tables":[]}', ub);
  insert into content_items (id, slug, kind, created_by) values ('b1000000-0000-4000-b000-0000000000e1', 'org-b-fixture', 'lesson', ub);
  insert into content_versions (id, item_id, version, locale, title, summary, body, author_id, state)
    values ('b1000000-0000-4000-b000-0000000000e2', 'b1000000-0000-4000-b000-0000000000e1', 1, 'en', 'B', 'B', '{"sections":[]}', ub, 'published');
  insert into lesson_progress (user_id, org_id, item_id, version_id) values (ub, b, 'b1000000-0000-4000-b000-0000000000e1', 'b1000000-0000-4000-b000-0000000000e2');
  insert into lesson_feedback (user_id, org_id, item_id, version_id, useful) values (ub, b, 'b1000000-0000-4000-b000-0000000000e1', 'b1000000-0000-4000-b000-0000000000e2', true);
  insert into sme_scheduled_items (org_id, label, direction, amount_minor, start_date, created_by) values (b, 'B rent', 'out', 1000, current_date, ub);
  insert into sme_scenarios (id, org_id, name, created_by) values ('b1000000-0000-4000-b000-0000000000f1', b, 'B scenario', ub);
  insert into sme_forecast_settings (org_id, buffer_minor) values (b, 0);
  insert into sme_action_settings (org_id, rule_code) values (b, 'receivable_overdue') on conflict do nothing;
  insert into sme_action_evaluations (org_id) values (b) on conflict do nothing;
  insert into sme_product_events (org_id, user_id, event_name) values (b, ub, 'DashboardViewed');
  insert into sme_kpi_snapshots (org_id, period_key, kpi_version, input_digest, payload) values (b, '2026-11-01_2026-11-30', 'kpi-v1-proposed', repeat('b', 64), '{}') on conflict do nothing;
  insert into legal_rule_versions (id, topic_id, version, effective_from, applicability, summary_en, summary_ar, source_ids, author_id)
    values ('b1000000-0000-4000-b000-0000000000a1', (select id from legal_topics where code = 'jo.registration'), 99, '2026-01-01', '{"all":[]}',
            'B', 'B', array[(select id from legal_sources order by created_at limit 1)], ub);
  insert into sme_applicability_evaluations (org_id, topic_id, rule_version_id, engine_version, result, facts_digest)
    values (b, (select id from legal_topics where code = 'jo.registration'), 'b1000000-0000-4000-b000-0000000000a1', 'app-1.0.0', 'applies', repeat('b', 64));
  insert into sme_obligations (id, org_id, source, title_custom, due_date, due_basis, status, owner_confirmed_at, created_by)
    values ('b1000000-0000-4000-b000-0000000000a2', b, 'owner', 'B obligation', current_date + 3, 'owner_entered', 'scheduled', now(), ub);
  insert into sme_obligation_reminders (org_id, obligation_id, due_date, offset_days)
    values (b, 'b1000000-0000-4000-b000-0000000000a2', current_date + 3, 7);
  insert into ai_conversations (id, org_id, user_id, title) values ('b1000000-0000-4000-b000-0000000000a3', b, ub, 'B question');
  insert into ai_messages (org_id, conversation_id, role, content_redacted) values (b, 'b1000000-0000-4000-b000-0000000000a3', 'user', 'B question');
  insert into ai_answer_traces (org_id, user_id, conversation_id, intent, intent_confidence, model, latency_ms)
    values (b, ub, 'b1000000-0000-4000-b000-0000000000a3', 'financial_qa', 'high', 'mock', 1);
  insert into sme_forecast_runs (org_id, scenario_id, engine_version, as_of, input_digest, result, trigger)
    values (b, 'b1000000-0000-4000-b000-0000000000f1', '1.0.0', current_date, repeat('b', 64), '{}', 'request');
  insert into sme_data_requests (org_id, kind, scope, status, hold_reason, requested_by)
    values (b, 'deletion', 'personal', 'on_hold', 'retention_policy_pending', ub);
  insert into sme_documents (org_id, file_name, storage_path, sha256, mime_type, byte_size, uploaded_by)
    values (b, 'b-receipt.pdf', b || '/b1000000-0000-4000-b000-0000000000d1/b-receipt.pdf', repeat('b', 64), 'application/pdf', 100, ub);
end $$;

select is_empty(
  $$ select table_name from tests.rows_per_table('00000000-0000-4000-b000-00000000000b') where n = 0 $$,
  'fixtures put at least one Org B row in every tenant-scoped table'
);

-- ── 3. Isolation ─────────────────────────────────────────────────────────────

set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');

select is_empty(
  $$ select table_name || ' (' || n || ')' from tests.rows_per_table('00000000-0000-4000-b000-00000000000b') where n > 0 $$,
  'a member of Org A cannot read any Org B row in any table'
);

select ok(
  (select count(*) from crm_contacts where org_id = '00000000-0000-4000-a000-00000000000a') = 1,
  'positive control: the Org A owner reads their own contacts'
);

select tests.act_as('c0000000-0000-4000-c000-000000000001');

select is_empty(
  $$ select table_name || ' (' || n || ')' from tests.rows_per_table('00000000-0000-4000-b000-00000000000b') where n > 0 $$,
  'a signed-in user with no organization cannot read any Org B row'
);

reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select is_empty(
  $$ select table_name || ' (' || n || ')' from tests.rows_per_table('00000000-0000-4000-b000-00000000000b') where n > 0 $$,
  'the anonymous role cannot read any Org B row'
);

reset role;
select * from finish();
rollback;
