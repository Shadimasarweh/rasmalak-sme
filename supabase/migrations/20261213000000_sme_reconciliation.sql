-- ============================================================
-- RECONCILIATION (F1.03, blueprint §5 step 5, FIN-02): a match status for every transaction
-- ============================================================
-- Receipts are matched to invoices and payments to bills by the W3a-02/03 allocations. A
-- transaction that will never have an invoice or a bill (a cash sale, wages, a bank fee) is marked
-- "no invoice or bill needed" by a person, with a reason. Marks are append-only like the ledger:
-- undoing one appends a withdrawal. Own-account transfers, opening balances and reversed pairs
-- need no match. Comparing the ledger with a bank statement's closing balance is not part of F1.03.

create table sme_reconciliation_marks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete restrict,
  transaction_id uuid not null references sme_transactions(id),
  mark text not null check (mark in ('no_match_needed', 'withdrawn')),
  reason_code text check (reason_code in ('no_document', 'bank_charge', 'payroll', 'owner_or_loan', 'refund', 'other')),
  note text check (length(note) <= 500),
  withdraws uuid unique,
  idempotency_key text not null,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique (org_id, idempotency_key),
  unique (id, transaction_id),
  -- A withdrawal names a mark of the same transaction.
  foreign key (withdraws, transaction_id) references sme_reconciliation_marks (id, transaction_id),
  check ((mark = 'no_match_needed') = (reason_code is not null)),
  check ((mark = 'withdrawn') = (withdraws is not null)),
  check (reason_code is distinct from 'other' or note is not null),
  check (mark <> 'withdrawn' or note is not null)
);
create index sme_reconciliation_marks_tx_idx on sme_reconciliation_marks (transaction_id);

alter table sme_reconciliation_marks enable row level security;
create policy sme_reconciliation_marks_select on sme_reconciliation_marks for select to authenticated
  using (sme_has_perm(org_id, 'sme.ledger.read'));

create trigger sme_reconciliation_marks_immutable before update or delete on sme_reconciliation_marks
  for each row execute function sme_ledger_immutable();
create trigger sme_reconciliation_marks_no_truncate before truncate on sme_reconciliation_marks
  for each statement execute function sme_ledger_immutable();

-- ── Status ──────────────────────────────────────────────────
-- Matched wins over a mark: a mark covers only what no invoice or bill explains. A null matched
-- amount means the caller cannot read the register, so the status is unknown to them, not
-- "unmatched".

create or replace function sme_reconciliation_status(
  p_source_kind text, p_category_kind text, p_is_reversed boolean,
  p_amount_minor bigint, p_matched_minor bigint, p_marked boolean
)
returns text
language sql
immutable
as $$
  select case
    when p_source_kind in ('opening_balance', 'transfer', 'reversal') or p_is_reversed
         or p_category_kind in ('transfer', 'opening_balance') then 'not_applicable'
    when p_matched_minor is null then null
    when p_matched_minor >= abs(p_amount_minor) then 'matched'
    when p_marked then 'no_match_needed'
    when p_matched_minor > 0 then 'partly_matched'
    else 'unmatched'
  end;
$$;

-- Receipts match invoices (sme.receivables.read) and payments match bills (sme.payables.read).
create view sme_transaction_reconciliation with (security_invoker = true) as
select
  t.id as transaction_id, t.org_id, t.account_id, t.import_batch_id, t.value_date, t.currency, t.amount_minor,
  x.matched_minor,
  m.id as mark_id, m.reason_code as mark_reason_code, m.note as mark_note, m.created_by as marked_by, m.created_at as marked_at,
  sme_reconciliation_status(t.source_kind, c.kind, t.is_reversed, t.amount_minor, x.matched_minor, m.id is not null) as status
from sme_transactions_current t
left join sme_categories c on c.id = t.category_id
cross join lateral (
  select case
    when t.amount_minor > 0 and sme_has_perm(t.org_id, 'sme.receivables.read') then sme_transaction_allocated_minor(t.id)
    when t.amount_minor < 0 and sme_has_perm(t.org_id, 'sme.payables.read') then sme_transaction_allocated_minor(t.id)
  end as matched_minor
) x
left join lateral (
  select k.* from sme_reconciliation_marks k
  where k.transaction_id = t.id and k.mark = 'no_match_needed'
    and not exists (select 1 from sme_reconciliation_marks w where w.withdraws = k.id)
  order by k.created_at desc, k.id desc
  limit 1
) m on true;

-- ── Mark "no invoice or bill needed", and withdraw a mark ───

create or replace function sme_mark_no_match_needed(p_org uuid, p_tx uuid, p_mark jsonb, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_input jsonb := jsonb_build_object('transaction_id', p_tx, 'mark', p_mark);
  v_replay jsonb;
  v_reason_code text;
  v_note text;
  v_tx sme_transactions;
  v_category_kind text;
  v_matched bigint;
  v_marked boolean;
  v_status text;
  v_row sme_reconciliation_marks;
begin
  perform sme_require(p_org, 'sme.ledger.post');
  if jsonb_typeof(p_mark) is distinct from 'object' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_body"}'); end if;
  v_reason_code := p_mark ->> 'reason_code';
  if v_reason_code is null or v_reason_code not in ('no_document', 'bank_charge', 'payroll', 'owner_or_loan', 'refund', 'other') then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'reason_code', 'reason', 'invalid'));
  end if;
  v_note := sme_json_text(p_mark, 'note', 500, v_reason_code = 'other');
  v_replay := sme_idem_begin(p_org, p_idem, 'reconciliation.mark', v_input);
  if v_replay is not null then return v_replay; end if;

  -- The same row lock as sme_allocate_receipt and sme_allocate_payment, so a mark never races an allocation.
  select * into v_tx from sme_transactions where id = p_tx and org_id = p_org for update;
  if not found then perform sme_fail('NOT_FOUND', jsonb_build_object('entity', 'transaction')); end if;
  select c.kind into v_category_kind
    from sme_transactions_current t left join sme_categories c on c.id = t.category_id where t.id = p_tx;
  v_matched := sme_transaction_allocated_minor(p_tx);
  v_marked := exists (select 1 from sme_reconciliation_marks k where k.transaction_id = p_tx and k.mark = 'no_match_needed'
                        and not exists (select 1 from sme_reconciliation_marks w where w.withdraws = k.id));
  v_status := sme_reconciliation_status(v_tx.source_kind, v_category_kind,
    exists (select 1 from sme_transactions r where r.reversal_of = p_tx), v_tx.amount_minor, v_matched, v_marked);
  if v_status = 'not_applicable' then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'transaction_id', 'reason', 'not_applicable'));
  elsif v_status = 'matched' then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'transaction_id', 'reason', 'already_matched'));
  elsif v_status = 'no_match_needed' then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'transaction_id', 'reason', 'already_marked'));
  end if;

  insert into sme_reconciliation_marks (org_id, transaction_id, mark, reason_code, note, idempotency_key, created_by)
  values (p_org, p_tx, 'no_match_needed', v_reason_code, v_note, p_idem, auth.uid())
  returning * into v_row;
  perform sme_audit(p_org, 'ledger.transaction.no_match_marked', 'transaction', p_tx, null, to_jsonb(v_row),
    jsonb_build_object('mark_id', v_row.id, 'reason_code', v_reason_code, 'amount_minor', v_tx.amount_minor::text,
                       'matched_minor', v_matched::text), p_correlation_id, v_note);

  return sme_idem_finish(p_org, p_idem, 'reconciliation.mark', v_input,
    jsonb_build_object('mark_id', v_row.id, 'status', 'no_match_needed'));
end;
$$;

create or replace function sme_withdraw_no_match(p_org uuid, p_tx uuid, p_reason text, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_input jsonb := jsonb_build_object('transaction_id', p_tx, 'reason', p_reason);
  v_replay jsonb;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_live sme_reconciliation_marks;
  v_row sme_reconciliation_marks;
begin
  perform sme_require(p_org, 'sme.ledger.post');
  if v_reason = '' or length(v_reason) > 500 then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'reason', 'reason', case when v_reason = '' then 'required' else 'too_long' end));
  end if;
  v_replay := sme_idem_begin(p_org, p_idem, 'reconciliation.withdraw', v_input);
  if v_replay is not null then return v_replay; end if;

  perform 1 from sme_transactions where id = p_tx and org_id = p_org for update;
  if not found then perform sme_fail('NOT_FOUND', jsonb_build_object('entity', 'transaction')); end if;
  select * into v_live from sme_reconciliation_marks k
   where k.transaction_id = p_tx and k.org_id = p_org and k.mark = 'no_match_needed'
     and not exists (select 1 from sme_reconciliation_marks w where w.withdraws = k.id)
   order by k.created_at desc, k.id desc limit 1;
  if not found then perform sme_fail('NOT_FOUND', jsonb_build_object('entity', 'reconciliation_mark')); end if;

  insert into sme_reconciliation_marks (org_id, transaction_id, mark, note, withdraws, idempotency_key, created_by)
  values (p_org, p_tx, 'withdrawn', v_reason, v_live.id, p_idem, auth.uid())
  returning * into v_row;
  perform sme_audit(p_org, 'ledger.transaction.no_match_withdrawn', 'transaction', p_tx, to_jsonb(v_live), to_jsonb(v_row),
    jsonb_build_object('mark_id', v_row.id, 'withdrawn_mark_id', v_live.id), p_correlation_id, v_reason);

  return sme_idem_finish(p_org, p_idem, 'reconciliation.withdraw', v_input,
    jsonb_build_object('mark_id', v_row.id, 'withdrawn_mark_id', v_live.id));
end;
$$;

-- ── Reads (security invoker: RLS decides what the caller sees) ─

-- Open invoices (for a receipt) or approved bills (for a payment) in the transaction's currency
-- with something still outstanding. Ranking is the caller's (src/sme/reconciliation/domain).
create or replace function sme_match_candidates(p_org uuid, p_tx uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_r sme_transaction_reconciliation;
  v_company uuid;
  v_contact uuid;
  v_left bigint;
  v_items jsonb := '[]'::jsonb;
  v_matches jsonb := '[]'::jsonb;
begin
  select * into v_r from sme_transaction_reconciliation where transaction_id = p_tx and org_id = p_org;
  if not found then perform sme_fail('NOT_FOUND', jsonb_build_object('entity', 'transaction')); end if;
  select counterparty_company_id, counterparty_contact_id into v_company, v_contact from sme_transactions_current where id = p_tx;
  v_left := greatest(abs(v_r.amount_minor) - coalesce(v_r.matched_minor, 0), 0);

  -- What the transaction is matched to now (net of reversed allocations).
  if v_r.matched_minor is not null and v_r.amount_minor > 0 then
    select coalesce(jsonb_agg(jsonb_build_object('kind', 'invoice', 'id', i.id, 'reference', i.number, 'matched_minor', s.total::text)
                              order by i.number), '[]')
      into v_matches
      from (select invoice_id, sum(amount_minor) as total from sme_invoice_allocations
             where transaction_id = p_tx group by invoice_id having sum(amount_minor) > 0) s
      join sme_invoices i on i.id = s.invoice_id;
  elsif v_r.matched_minor is not null then
    select coalesce(jsonb_agg(jsonb_build_object('kind', 'bill', 'id', b.id, 'reference', b.supplier_reference, 'matched_minor', s.total::text)
                              order by b.supplier_reference), '[]')
      into v_matches
      from (select bill_id, sum(amount_minor) as total from sme_bill_allocations
             where transaction_id = p_tx group by bill_id having sum(amount_minor) > 0) s
      join sme_bills b on b.id = s.bill_id;
  end if;

  if v_r.status in ('unmatched', 'partly_matched', 'no_match_needed') then
    if v_r.amount_minor > 0 then
      select coalesce(jsonb_agg(x.item order by x.due_date, x.reference), '[]') into v_items from (
        select b.due_date, b.number as reference, jsonb_build_object(
                 'id', b.invoice_id, 'kind', 'invoice', 'reference', b.number,
                 'company_id', b.customer_company_id, 'contact_id', b.customer_contact_id,
                 'party_name', coalesce(co.name, nullif(btrim(concat_ws(' ', ct.first_name, ct.last_name)), '')),
                 'issue_date', b.issue_date, 'due_date', b.due_date, 'total_minor', b.total_minor::text,
                 'outstanding_minor', b.outstanding_minor::text, 'derived_status', b.derived_status) as item
        from sme_invoice_balances b
        left join crm_companies co on co.id = b.customer_company_id
        left join crm_contacts ct on ct.id = b.customer_contact_id
        where b.org_id = p_org and b.currency = v_r.currency and b.status = 'open' and b.outstanding_minor > 0
        -- The likeliest matches (the ranking in src/sme/reconciliation/domain) survive the limit.
        order by b.outstanding_minor = v_left desc,
                 (b.customer_company_id = v_company or b.customer_contact_id = v_contact) is true desc,
                 b.due_date, b.number
        limit 200
      ) x;
    else
      select coalesce(jsonb_agg(x.item order by x.due_date, x.reference), '[]') into v_items from (
        select b.due_date, coalesce(b.supplier_reference, '') as reference, jsonb_build_object(
                 'id', b.bill_id, 'kind', 'bill', 'reference', b.supplier_reference,
                 'company_id', b.supplier_company_id, 'contact_id', b.supplier_contact_id,
                 'party_name', coalesce(co.name, nullif(btrim(concat_ws(' ', ct.first_name, ct.last_name)), '')),
                 'issue_date', b.issue_date, 'due_date', b.due_date, 'total_minor', b.total_minor::text,
                 'outstanding_minor', b.outstanding_minor::text, 'derived_status', b.derived_status) as item
        from sme_bill_balances b
        left join crm_companies co on co.id = b.supplier_company_id
        left join crm_contacts ct on ct.id = b.supplier_contact_id
        where b.org_id = p_org and b.currency = v_r.currency and b.status = 'open' and b.outstanding_minor > 0
        order by b.outstanding_minor = v_left desc,
                 (b.supplier_company_id = v_company or b.supplier_contact_id = v_contact) is true desc,
                 b.due_date, b.supplier_reference
        limit 200
      ) x;
    end if;
  end if;

  return jsonb_build_object(
    'transaction_id', p_tx, 'direction', case when v_r.amount_minor > 0 then 'in' else 'out' end,
    'currency', v_r.currency, 'value_date', v_r.value_date, 'status', v_r.status,
    'amount_minor', abs(v_r.amount_minor)::text, 'matched_minor', v_r.matched_minor::text,
    'unmatched_minor', case when v_r.matched_minor is null then null else greatest(abs(v_r.amount_minor) - v_r.matched_minor, 0)::text end,
    'counterparty_company_id', v_company, 'counterparty_contact_id', v_contact,
    'matches', v_matches, 'candidates', v_items);
end;
$$;

-- Counts by status, and what is still to match per currency and direction, for a filter
-- (account, import batch, value-date range).
create or replace function sme_reconciliation_summary(p_org uuid, p_filter jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_account uuid := sme_json_uuid(p_filter, 'account_id');
  v_batch uuid := sme_json_uuid(p_filter, 'import_batch_id');
  v_from date := sme_json_date(p_filter, 'from', false);
  v_to date := sme_json_date(p_filter, 'to', false);
begin
  return (
    with rec as (
      select r.status, r.currency, case when r.amount_minor > 0 then 'in' else 'out' end as direction,
             case when r.status in ('unmatched', 'partly_matched') then abs(r.amount_minor) - r.matched_minor else 0 end as open_minor
      from sme_transaction_reconciliation r
      where r.org_id = p_org
        and (v_account is null or r.account_id = v_account)
        and (v_batch is null or r.import_batch_id = v_batch)
        and (v_from is null or r.value_date >= v_from)
        and (v_to is null or r.value_date <= v_to)
    ), counts as (
      select jsonb_build_object(
               'total', count(*),
               'unmatched', count(*) filter (where status = 'unmatched'),
               'partly_matched', count(*) filter (where status = 'partly_matched'),
               'matched', count(*) filter (where status = 'matched'),
               'no_match_needed', count(*) filter (where status = 'no_match_needed'),
               'not_applicable', count(*) filter (where status = 'not_applicable'),
               'hidden', count(*) filter (where status is null)) as v
      from rec
    ), outstanding as (
      select coalesce(jsonb_agg(jsonb_build_object('currency', currency, 'direction', direction, 'count', n, 'open_minor', total::text)
                                order by currency, direction), '[]') as v
      from (select currency, direction, count(*) as n, sum(open_minor) as total
              from rec where status in ('unmatched', 'partly_matched')
             group by currency, direction) o
    )
    select jsonb_build_object('counts', counts.v, 'outstanding', outstanding.v, 'as_of', now())
    from counts, outstanding);
end;
$$;

-- ── Listing gains each row's match status and a filter on it ─

create or replace function sme_transactions_page(p_org uuid, p_filter jsonb, p_limit int default 50)
returns setof jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_account uuid := sme_json_uuid(p_filter, 'account_id');
  v_category uuid := sme_json_uuid(p_filter, 'category_id');
  v_batch uuid := sme_json_uuid(p_filter, 'import_batch_id');
  v_from date := sme_json_date(p_filter, 'from', false);
  v_to date := sme_json_date(p_filter, 'to', false);
  v_channel text := nullif(p_filter ->> 'channel', '');
  v_q text := sme_json_text(p_filter, 'q', 100);
  v_rec text := nullif(p_filter ->> 'reconciliation', '');
  v_after_date date := sme_json_date(p_filter -> 'after', 'value_date', false);
  v_after_created timestamptz := nullif(p_filter -> 'after' ->> 'created_at', '')::timestamptz;
  v_after_id uuid := sme_json_uuid(p_filter -> 'after', 'id');
  v_pattern text;
begin
  if v_rec is not null and v_rec not in ('outstanding', 'unmatched', 'partly_matched', 'matched', 'no_match_needed', 'not_applicable') then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'reconciliation', 'reason', 'invalid'));
  end if;
  if v_q is not null then
    v_pattern := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  return query
  select jsonb_build_object(
      'id', t.id, 'account_id', t.account_id, 'account_name', a.name, 'account_name_ar', a.name_ar,
      'value_date', t.value_date, 'amount_minor', t.amount_minor::text, 'currency', t.currency,
      'base_amount_minor', t.base_amount_minor::text, 'fx_rate', t.fx_rate::text, 'fx_rate_date', t.fx_rate_date, 'fx_source', t.fx_source,
      'description', t.description, 'external_ref', t.external_ref, 'source_kind', t.source_kind,
      'import_batch_id', t.import_batch_id, 'import_row_id', t.import_row_id, 'document_id', t.document_id,
      'import_file_name', b.file_name, 'import_row_number', ir.row_number,
      'transfer_group_id', t.transfer_group_id, 'reversal_of', t.reversal_of, 'reason', t.reason,
      'is_estimate', t.is_estimate, 'is_reversed', t.is_reversed, 'is_reversal', t.is_reversal,
      'reversal_id', (select r.id from sme_transactions r where r.reversal_of = t.id),
      'created_by', t.created_by, 'created_at', t.created_at,
      'classification', jsonb_build_object('id', t.classification_id, 'category_id', t.category_id,
        'category_code', c.code, 'category_name_en', c.name_en, 'category_name_ar', c.name_ar, 'category_kind', c.kind,
        'channel', coalesce(t.channel, 'unknown'), 'counterparty_company_id', t.counterparty_company_id,
        'counterparty_contact_id', t.counterparty_contact_id, 'note', t.classification_note,
        'classified_by', t.classified_by, 'classified_at', t.classified_at),
      'reconciliation', jsonb_build_object('status', rc.status, 'matched_minor', rc.matched_minor::text,
        'mark', case when rc.mark_id is null then null else jsonb_build_object('id', rc.mark_id, 'reason_code', rc.mark_reason_code,
          'note', rc.mark_note, 'marked_by', rc.marked_by, 'marked_at', rc.marked_at) end))
  from sme_transactions_current t
  join sme_accounts a on a.id = t.account_id
  join sme_transaction_reconciliation rc on rc.transaction_id = t.id
  left join sme_categories c on c.id = t.category_id
  left join sme_import_batches b on b.id = t.import_batch_id
  left join sme_import_rows ir on ir.id = t.import_row_id
  where t.org_id = p_org
    and (v_account is null or t.account_id = v_account)
    and (v_category is null or t.category_id = v_category)
    and (v_batch is null or t.import_batch_id = v_batch)
    and (v_from is null or t.value_date >= v_from)
    and (v_to is null or t.value_date <= v_to)
    and (v_channel is null or coalesce(t.channel, 'unknown') = v_channel)
    and (v_rec is null or rc.status = v_rec or (v_rec = 'outstanding' and rc.status in ('unmatched', 'partly_matched')))
    and (v_pattern is null or t.description ilike v_pattern or t.external_ref ilike v_pattern
         or sme_normalize_description(t.description) like '%' || sme_normalize_description(v_q) || '%')
    and (v_after_id is null or (t.value_date, t.created_at, t.id) < (v_after_date, v_after_created, v_after_id))
  order by t.value_date desc, t.created_at desc, t.id desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200) + 1;
end;
$$;

-- ── The owner's export (F5.09) lists sme_reconciliation_marks ─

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
    ('sme_reconciliation_marks',        'money',        'org_id', null, 'id', '{}',         true,  null),
    ('sme_import_batches',              'money',        'org_id', null, 'id', '{storage_path}', true, null),
    ('sme_documents',                   'money',        'org_id', null, 'id', '{storage_path}', true, null),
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

-- ── Grants ──────────────────────────────────────────────────

revoke all on function sme_mark_no_match_needed(uuid, uuid, jsonb, uuid, text) from public, anon;
revoke all on function sme_withdraw_no_match(uuid, uuid, text, uuid, text) from public, anon;
revoke all on function sme_match_candidates(uuid, uuid) from public, anon;
revoke all on function sme_reconciliation_summary(uuid, jsonb) from public, anon;
grant execute on function sme_mark_no_match_needed(uuid, uuid, jsonb, uuid, text) to authenticated;
grant execute on function sme_withdraw_no_match(uuid, uuid, text, uuid, text) to authenticated;
grant execute on function sme_match_candidates(uuid, uuid) to authenticated;
grant execute on function sme_reconciliation_summary(uuid, jsonb) to authenticated;

-- ── Pilot data trust measures reconciliation (pilot-kpi-v2-proposed) ─
-- A record counts as reconciled at the period's end when what had been matched to invoices or
-- bills by then covers it, a "no invoice or bill needed" mark was live then, or its category then
-- was an own-account transfer. Data trust now needs all four: source, category, reconciliation
-- and a recent update (blueprint §13).

-- The eight KPIs for a period of Jordan dates, for platform staff. Basis per KPI:
--   activation            businesses created in the period and at least 7 days old
--   data_trust            posted records (not opening balances, transfers or reversed pairs) as at the period's end;
--                         reconciled when matched, marked as needing no invoice or bill, or a transfer by category
--   useful_action         businesses active in the 30 days ending with the period
--   forecast_reliability  week-1, 4 and 13 checks whose date falls in the period and is at least 7 days past
--   ai_grounded           model answers to numeric and regulatory questions in the period
--   retention             each Sunday-to-Saturday week in the period
--   compliance_accuracy   needs expert review of a sample; only the size of the pool is counted
--   support_burden        businesses active in the period
create or replace function sme_pilot_kpis(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, sme_pilot
as $$
declare
  v_today date := (now() at time zone 'Asia/Amman')::date;
  v_start timestamptz;
  v_end timestamptz;
  v_active bigint;
  v_activation jsonb;
  v_trust jsonb;
  v_action jsonb;
  v_forecast jsonb;
  v_ai jsonb;
  v_retention jsonb;
  v_compliance jsonb;
  v_support jsonb;
begin
  if auth.uid() is null then
    raise exception using errcode = 'P0001', message = 'UNAUTHENTICATED';
  end if;
  if not is_staff(null) then
    perform sme_fail('ACCESS_DENIED', '{"staff":true}');
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to > v_today or p_to - p_from > 371 then
    perform sme_fail('VALIDATION_FAILED', '{"field":"period"}');
  end if;
  v_start := p_from::timestamp at time zone 'Asia/Amman';
  v_end := (p_to + 1)::timestamp at time zone 'Asia/Amman';

  select count(distinct org_id) into v_active from activity where created_at >= v_start and created_at < v_end;

  select share(count(*) filter (where matured and profile_by_day7 and data_by_day7), count(*) filter (where matured), count(*) filter (where matured))
         || jsonb_build_object(
              'profile', share(count(*) filter (where matured and profile_by_day7), count(*) filter (where matured), count(*) filter (where matured)),
              'first_data', share(count(*) filter (where matured and data_by_day7), count(*) filter (where matured), count(*) filter (where matured)),
              'too_recent', count(*) filter (where not matured))
    into v_activation
    from activation
   where created_at >= v_start and created_at < v_end;

  -- Records as they stood at the end of the period: classifications, reversals, allocations and
  -- marks made later do not count. An account is up to date when its latest entry or committed
  -- import is no more than 14 days before the period's end (data-quality grade B,
  -- dq-proposal-2026-11).
  with base as (
    select t.id, t.org_id, t.account_id, t.amount_minor, t.source_kind in ('import', 'document') as sourced,
           (select c.category_id from sme_transaction_classifications c
             where c.transaction_id = t.id and c.classified_at < v_end
             order by c.classified_at desc, c.id desc limit 1) as category_id
    from sme_transactions t
    join businesses b on b.org_id = t.org_id
    where t.created_at < v_end and t.source_kind not in ('opening_balance', 'transfer', 'reversal')
      and not exists (select 1 from sme_transactions r where r.reversal_of = t.id and r.created_at < v_end)
  ), tx as (
    select x.org_id, x.account_id, x.sourced, x.category_id is not null as categorized,
           (select k.kind from sme_categories k where k.id = x.category_id) in ('transfer', 'opening_balance')
           or coalesce((select sum(a.amount_minor) from sme_invoice_allocations a where a.transaction_id = x.id and a.created_at < v_end), 0)
            + coalesce((select sum(a.amount_minor) from sme_bill_allocations a where a.transaction_id = x.id and a.created_at < v_end), 0)
              >= abs(x.amount_minor)
           or exists (select 1 from sme_reconciliation_marks k
                       where k.transaction_id = x.id and k.mark = 'no_match_needed' and k.created_at < v_end
                         and not exists (select 1 from sme_reconciliation_marks w where w.withdraws = k.id and w.created_at < v_end))
             as reconciled
    from base x
  ), fresh as (
    select a.id as account_id,
           coalesce(greatest(
             (select max(t.value_date) from sme_transactions t where t.account_id = a.id and t.created_at < v_end),
             (select max((i.committed_at at time zone 'Asia/Amman')::date) from sme_import_batches i
               where i.account_id = a.id and i.status = 'committed' and i.committed_at < v_end)) >= p_to - 14, false) as recent
    from sme_accounts a
    join businesses b on b.org_id = a.org_id
  ), rec as (
    select tx.org_id, tx.sourced, tx.categorized, tx.reconciled, coalesce(fresh.recent, false) as recent
    from tx left join fresh using (account_id)
  )
  select share(count(*) filter (where sourced and categorized and reconciled and recent), count(*), count(distinct org_id))
         || jsonb_build_object(
              'source', share(count(*) filter (where sourced), count(*), count(distinct org_id)),
              'category', share(count(*) filter (where categorized), count(*), count(distinct org_id)),
              'reconciliation', share(count(*) filter (where reconciled), count(*), count(distinct org_id)),
              'recent', share(count(*) filter (where recent), count(*), count(distinct org_id)))
    into v_trust
    from rec;

  select share(count(*) filter (where acted), count(*), count(*))
    into v_action
    from (select org_id, bool_or(from_insight) as acted
            from activity
           where created_at >= ((p_to - 29)::timestamp at time zone 'Asia/Amman') and created_at < v_end
           group by org_id) x;

  -- Error relative to the larger of the two balances: 0 % when they agree, at most 100 %, and
  -- defined when the actual balance is near zero.
  select jsonb_agg(jsonb_build_object('weeks', h.w) || case
           when coalesce(x.orgs, 0) = 0 then jsonb_build_object('status', 'no_data')
           when x.orgs < min_businesses() then jsonb_build_object('status', 'too_few')
           else jsonb_build_object('status', 'measured', 'checks', x.checks, 'businesses', x.orgs,
                                   'median_error_percent', round((x.median_error * 100)::numeric, 1),
                                   'within_10_percent', round(x.within * 100.0 / x.checks, 1))
         end order by h.w)
    into v_forecast
    from unnest(array[1, 4, 13]) h(w)
    left join lateral (
      select count(*) as checks, count(distinct e.org_id) as orgs,
             percentile_cont(0.5) within group (order by e.error) as median_error,
             count(*) filter (where e.error <= 0.1) as within
        from (select f.org_id,
                     (case when greatest(abs(f.projected_minor), abs(f.actual_minor)) = 0 then 0
                           else abs(f.projected_minor - f.actual_minor) / greatest(abs(f.projected_minor), abs(f.actual_minor)) end)::float8 as error
                from forecast_checks f
               where f.horizon_weeks = h.w and f.horizon_end >= p_from and f.horizon_end <= least(p_to, v_today - 7)) e
    ) x on true;

  -- Grounded: every validation stage passed and the answer rests on evidence or a cited source.
  -- Canned replies (model 'none') answer nothing. The independent review of a sample waits for
  -- G3, which decides whether staff may read pilot answers.
  select jsonb_build_object(
           'all', share(count(*) filter (where grounded), count(*), count(distinct org_id)),
           'numeric', share(count(*) filter (where grounded and not regulatory), count(*) filter (where not regulatory),
                            count(distinct org_id) filter (where not regulatory)),
           'regulatory', share(count(*) filter (where grounded and regulatory), count(*) filter (where regulatory),
                               count(distinct org_id) filter (where regulatory)),
           'review', jsonb_build_object('status', 'review_needed'))
    into v_ai
    from (select t.org_id,
                 t.intent in ('tax_info', 'business_setup', 'compliance_question') as regulatory,
                 not exists (select 1 from jsonb_array_elements(t.validation) v where v ->> 'passed' = 'false')
                   and (cardinality(t.evidence_ids) > 0 or jsonb_array_length(t.citations) > 0) as grounded
            from ai_answer_traces t
            join businesses b on b.org_id = t.org_id
           where t.created_at >= v_start and t.created_at < v_end and t.model <> 'none'
             and t.intent in ('financial_qa', 'collections_advice', 'scenario_request', 'calculator_request', 'document_question',
                              'tax_info', 'business_setup', 'compliance_question')) x;

  -- A week's base is the businesses with an actionable reason in the four weeks before it;
  -- retained are those of them with one in the week itself.
  with weeks as (
    select s::date as week_start
      from generate_series((p_from + (7 - extract(dow from p_from)::int) % 7)::timestamp, (p_to - 6)::timestamp, interval '7 days') s
  ), acts as (
    select org_id, (created_at at time zone 'Asia/Amman')::date as d
      from activity
     where actionable and created_at >= ((p_from - 28)::timestamp at time zone 'Asia/Amman') and created_at < v_end
  ), pairs as (
    select w.week_start, o.org_id,
           exists (select 1 from acts a where a.org_id = o.org_id and a.d >= w.week_start and a.d < w.week_start + 7) as retained
      from weeks w
      join lateral (select distinct a.org_id from acts a where a.d >= w.week_start - 28 and a.d < w.week_start) o on true
  )
  select jsonb_build_object(
           'all', (select share(count(*) filter (where retained), count(*), count(distinct org_id)) from pairs),
           'weeks', coalesce((select jsonb_agg(jsonb_build_object('week_start', w.week_start)
                                               || share(coalesce(p.retained, 0), coalesce(p.base, 0), coalesce(p.base, 0)) order by w.week_start)
                                from weeks w
                                left join (select week_start, count(*) as base, count(*) filter (where retained) as retained
                                             from pairs group by week_start) p using (week_start)), '[]'::jsonb))
    into v_retention;

  select jsonb_build_object('status', 'review_needed', 'evaluations', count(*))
    into v_compliance
    from sme_applicability_evaluations e
    join businesses b on b.org_id = e.org_id
   where e.evaluated_at >= v_start and e.evaluated_at < v_end;

  -- Data issues still open when the period ended: the two data-quality actions.
  select jsonb_build_object(
           'import_failures', per_100((select count(*) from sme_import_batches i join businesses b on b.org_id = i.org_id
                                        where i.status = 'failed' and i.created_at >= v_start and i.created_at < v_end), v_active),
           'document_failures', per_100((select count(*) from sme_documents d join businesses b on b.org_id = d.org_id
                                          where d.status = 'failed' and d.created_at >= v_start and d.created_at < v_end), v_active),
           'open_data_issues', per_100((select count(*) from sme_actions a join businesses b on b.org_id = a.org_id
                                         where a.rule_code in ('stale_account_data', 'uncategorized_backlog') and a.created_at < v_end
                                           and (a.status in ('open', 'snoozed') or a.decided_at >= v_end)), v_active))
    into v_support;

  return jsonb_build_object(
    'version', 'pilot-kpi-v2-proposed',
    'from', p_from, 'to', p_to, 'as_of', now(),
    'min_businesses', min_businesses(),
    'businesses', (select count(*) from businesses where created_at < v_end),
    'active', v_active,
    'activation', v_activation,
    'data_trust', v_trust,
    'useful_action', v_action,
    'forecast_reliability', coalesce(v_forecast, '[]'::jsonb),
    'ai_grounded', v_ai,
    'retention', v_retention,
    'compliance_accuracy', v_compliance,
    'support_burden', v_support);
end;
$$;

revoke all on function sme_pilot_kpis(date, date) from public, anon;
grant execute on function sme_pilot_kpis(date, date) to authenticated;
