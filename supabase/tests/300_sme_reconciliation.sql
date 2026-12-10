-- F1.03 reconciliation: every transaction has a match status. Receipts match invoices and payments
-- match bills (partly or fully); what never has a document is marked "no invoice or bill needed"
-- with a reason, append-only and audited; transfers, opening balances and reversed pairs need no
-- match. Statuses are hidden, not "unmatched", from someone who cannot read the register.
begin;
create extension if not exists pgtap with schema extensions;

select plan(51);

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
create table tests.ids (k text primary key, v uuid);
grant all on tests.ids to authenticated;
create function tests.id(p text) returns uuid language sql stable as $$ select v from tests.ids where k = p $$;
grant execute on function tests.id(text) to authenticated;
create function tests.status(p uuid) returns text language sql stable as $$
  select status from sme_transaction_reconciliation where transaction_id = p $$;
grant execute on function tests.status(uuid) to authenticated;
create function tests.post(p_amount bigint, p_key text) returns uuid language sql as $$
  select (sme_post_transaction('00000000-0000-4000-a000-00000000000a',
    jsonb_build_object('account_id', tests.id('bank'), 'value_date', '2026-11-10', 'amount_minor', p_amount::text, 'description', 'Rec ' || p_key),
    null, p_key) ->> 'transaction_id')::uuid $$;
grant execute on function tests.post(bigint, text) to authenticated;

-- An adviser (reads the ledger and both registers, posts nothing) and a bookkeeper limited to the
-- ledger module (posts, but cannot read invoices or bills).
select tests.add_user('a1000000-0000-4000-a000-0000000000c1', 'rec.adviser@org-a.example.test');
select tests.add_user('a1000000-0000-4000-a000-0000000000c2', 'rec.ledger@org-a.example.test');
insert into org_members (org_id, user_id, role) values
  ('00000000-0000-4000-a000-00000000000a', 'a1000000-0000-4000-a000-0000000000c1', 'adviser'),
  ('00000000-0000-4000-a000-00000000000a', 'a1000000-0000-4000-a000-0000000000c2', 'bookkeeper');
update org_members set allowed_modules = array['ledger']
 where org_id = '00000000-0000-4000-a000-00000000000a' and user_id = 'a1000000-0000-4000-a000-0000000000c2';

set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
insert into tests.ids select 'bank', (sme_create_account('00000000-0000-4000-a000-00000000000a',
  '{"kind":"bank","name":"Reconciliation bank","currency":"JOD"}', '{"amount_minor":"1000000","value_date":"2026-10-01","is_estimate":false}', null, 'rec-acc') ->> 'account_id')::uuid;
insert into tests.ids select 'cash', (sme_create_account('00000000-0000-4000-a000-00000000000a',
  '{"kind":"cash","name":"Reconciliation cashbox","currency":"JOD"}', null, null, 'rec-cash') ->> 'account_id')::uuid;
insert into tests.ids select 'opening', id from sme_transactions where account_id = tests.id('bank') and source_kind = 'opening_balance';
with c as (insert into crm_companies (org_id, name, created_by) values ('00000000-0000-4000-a000-00000000000a', 'Rec Customer', 'a0000000-0000-4000-a000-000000000001') returning id)
insert into tests.ids select 'customer', id from c;
with c as (insert into crm_companies (org_id, name, created_by) values ('00000000-0000-4000-a000-00000000000a', 'Rec Supplier', 'a0000000-0000-4000-a000-000000000001') returning id)
insert into tests.ids select 'supplier', id from c;
insert into tests.ids select 'inv', (sme_create_invoice('00000000-0000-4000-a000-00000000000a', jsonb_build_object(
  'number', 'REC-1', 'customer_company_id', tests.id('customer'), 'issue_date', '2026-11-01', 'due_date', '2026-12-01', 'status', 'open',
  'lines', jsonb_build_array(jsonb_build_object('description', 'Work', 'quantity', '1', 'unit_price_minor', '800000', 'tax_rate_bp', 0))), null, 'rec-inv') ->> 'invoice_id')::uuid;
insert into tests.ids select 'bill', (sme_create_bill('00000000-0000-4000-a000-00000000000a', jsonb_build_object(
  'supplier_company_id', tests.id('supplier'), 'supplier_reference', 'REC-B1', 'issue_date', '2026-11-01', 'due_date', '2026-12-01', 'status', 'open',
  'lines', jsonb_build_array(jsonb_build_object('description', 'Stock', 'quantity', '1', 'unit_price_minor', '90000', 'tax_rate_bp', 0))), null, 'rec-bill') ->> 'bill_id')::uuid;

-- ── Statuses follow the allocations ─────────────────────────
insert into tests.ids values ('r1', tests.post(300000, 'rec-r1')), ('r2', tests.post(500000, 'rec-r2')), ('p1', tests.post(-50000, 'rec-p1'));
select is(tests.status(tests.id('r1')), 'unmatched', 'a new receipt is unmatched');
insert into tests.ids select 'a1', (sme_allocate_receipt('00000000-0000-4000-a000-00000000000a', tests.id('inv'), tests.id('r1'), 300000, null, 'rec-al-1') ->> 'allocation_id')::uuid;
select is(tests.status(tests.id('r1')), 'matched', 'a receipt allocated in full is matched');
select lives_ok($$ select sme_allocate_receipt('00000000-0000-4000-a000-00000000000a', tests.id('inv'), tests.id('r2'), 200000, null, 'rec-al-2') $$,
  'part of another receipt goes to the same invoice');
select is(tests.status(tests.id('r2')), 'partly_matched', 'a receipt allocated in part is partly matched');
select is((select matched_minor from sme_transaction_reconciliation where transaction_id = tests.id('r2')), 200000::bigint, 'and shows what is matched');
select lives_ok($$ select sme_allocate_payment('00000000-0000-4000-a000-00000000000a', tests.id('bill'), tests.id('p1'), 50000, null, 'rec-al-3') $$,
  'a payment is allocated to a bill');
select is(tests.status(tests.id('p1')), 'matched', 'a payment allocated in full is matched');
select lives_ok($$ select sme_reverse_allocation('00000000-0000-4000-a000-00000000000a', tests.id('a1'), 'wrong invoice', null, 'rec-ral-1') $$,
  'the first allocation is reversed');
select is(tests.status(tests.id('r1')), 'unmatched', 'so the receipt is unmatched again');

-- ── Nothing to match ────────────────────────────────────────
select is(tests.status(tests.id('opening')), 'not_applicable', 'an opening balance needs no match');
select lives_ok($$ select sme_post_transfer('00000000-0000-4000-a000-00000000000a', tests.id('bank'), tests.id('cash'),
  '{"amount_minor":"10000","value_date":"2026-11-11"}', null, 'rec-tr') $$, 'cash moves to the cashbox');
select is((select array_agg(distinct status) from sme_transaction_reconciliation r join sme_transactions t on t.id = r.transaction_id
           where t.idempotency_key like 'rec-tr:%'), array['not_applicable'], 'an own-account transfer needs no match');
insert into tests.ids values ('r3', tests.post(7000, 'rec-r3'));
select lives_ok($$ select sme_reverse_transaction('00000000-0000-4000-a000-00000000000a', tests.id('r3'), 'typed twice', null, 'rec-rev') $$, 'a receipt is reversed');
select is((select array_agg(distinct status) from sme_transaction_reconciliation where transaction_id = tests.id('r3')
             or transaction_id = (select id from sme_transactions where reversal_of = tests.id('r3'))), array['not_applicable'],
  'and neither half of a reversed pair needs a match');

-- ── "No invoice or bill needed" ─────────────────────────────
insert into tests.ids values ('fee', tests.post(-2500, 'rec-fee'));
select throws_ok($$ select sme_mark_no_match_needed('00000000-0000-4000-a000-00000000000a', tests.id('fee'), '{"reason_code":"other"}', null, 'rec-m0') $$,
  'P0001', 'VALIDATION_FAILED', '"other" needs a note');
select throws_ok($$ select sme_mark_no_match_needed('00000000-0000-4000-a000-00000000000a', tests.id('fee'), '{"reason_code":"because"}', null, 'rec-m0') $$,
  'P0001', 'VALIDATION_FAILED', 'an unknown reason is refused');
insert into tests.ids select 'm1', (sme_mark_no_match_needed('00000000-0000-4000-a000-00000000000a', tests.id('fee'), '{"reason_code":"bank_charge"}', null, 'rec-m1') ->> 'mark_id')::uuid;
select is(tests.status(tests.id('fee')), 'no_match_needed', 'a bank fee is marked as needing no invoice or bill');
select is((sme_mark_no_match_needed('00000000-0000-4000-a000-00000000000a', tests.id('fee'), '{"reason_code":"bank_charge"}', null, 'rec-m1') ->> 'mark_id')::uuid,
  tests.id('m1'), 'replaying the same request returns the same mark');
select throws_ok($$ select sme_mark_no_match_needed('00000000-0000-4000-a000-00000000000a', tests.id('fee'), '{"reason_code":"payroll"}', null, 'rec-m1') $$,
  'P0001', 'IDEMPOTENCY_CONFLICT', 'reusing the key for a different mark is refused');
select throws_ok($$ select sme_mark_no_match_needed('00000000-0000-4000-a000-00000000000a', tests.id('fee'), '{"reason_code":"bank_charge"}', null, 'rec-m2') $$,
  'P0001', 'VALIDATION_FAILED', 'a transaction is marked once');
select throws_ok($$ select sme_mark_no_match_needed('00000000-0000-4000-a000-00000000000a', tests.id('p1'), '{"reason_code":"no_document"}', null, 'rec-m3') $$,
  'P0001', 'VALIDATION_FAILED', 'a matched transaction cannot be marked');
select throws_ok($$ select sme_mark_no_match_needed('00000000-0000-4000-a000-00000000000a', tests.id('opening'), '{"reason_code":"no_document"}', null, 'rec-m4') $$,
  'P0001', 'VALIDATION_FAILED', 'nor can one that needs no match');
select lives_ok($$ select sme_mark_no_match_needed('00000000-0000-4000-a000-00000000000a', tests.id('r2'),
  '{"reason_code":"other","note":"Rest was a walk-in cash sale"}', null, 'rec-m5') $$, 'the rest of a partly matched receipt is marked');
select is(tests.status(tests.id('r2')), 'no_match_needed', 'so the receipt is accounted for');

select throws_ok($$ select sme_withdraw_no_match('00000000-0000-4000-a000-00000000000a', tests.id('fee'), '  ', null, 'rec-w0') $$,
  'P0001', 'VALIDATION_FAILED', 'withdrawing a mark needs a reason');
select lives_ok($$ select sme_withdraw_no_match('00000000-0000-4000-a000-00000000000a', tests.id('fee'), 'The bank refunded it', null, 'rec-w1') $$,
  'a mark is withdrawn');
select is(tests.status(tests.id('fee')), 'unmatched', 'and the fee is unmatched again');
select throws_ok($$ select sme_withdraw_no_match('00000000-0000-4000-a000-00000000000a', tests.id('fee'), 'again', null, 'rec-w2') $$,
  'P0001', 'NOT_FOUND', 'there is nothing left to withdraw');
select is((select count(*)::int from sme_reconciliation_marks where transaction_id = tests.id('fee')), 2, 'both the mark and its withdrawal stay on record');

-- ── Listing, summary and candidates ─────────────────────────
select is((select count(*)::int from sme_transactions_page('00000000-0000-4000-a000-00000000000a',
             jsonb_build_object('account_id', tests.id('bank'), 'reconciliation', 'outstanding'), 200)), 2,
  'the list filters to what still needs matching (the unmatched receipt and fee)');
select is((select x -> 'reconciliation' ->> 'status' from sme_transactions_page('00000000-0000-4000-a000-00000000000a',
             jsonb_build_object('account_id', tests.id('bank')), 200) x where x ->> 'id' = tests.id('r2')::text), 'no_match_needed',
  'each listed row carries its status');
select is((select x -> 'reconciliation' -> 'mark' ->> 'note' from sme_transactions_page('00000000-0000-4000-a000-00000000000a',
             jsonb_build_object('account_id', tests.id('bank')), 200) x where x ->> 'id' = tests.id('r2')::text), 'Rest was a walk-in cash sale',
  'and the mark that accounts for it');
select throws_ok($$ select sme_transactions_page('00000000-0000-4000-a000-00000000000a', '{"reconciliation":"sort_of"}', 10) $$,
  'P0001', 'VALIDATION_FAILED', 'an unknown status filter is refused');
select is(sme_reconciliation_summary('00000000-0000-4000-a000-00000000000a', jsonb_build_object('account_id', tests.id('bank'))) -> 'counts',
  '{"total": 8, "hidden": 0, "matched": 1, "unmatched": 2, "no_match_needed": 1, "not_applicable": 4, "partly_matched": 0}'::jsonb,
  'the summary counts each status');
select is(sme_reconciliation_summary('00000000-0000-4000-a000-00000000000a', jsonb_build_object('account_id', tests.id('bank'))) -> 'outstanding',
  '[{"count": 1, "currency": "JOD", "direction": "in", "open_minor": "300000"}, {"count": 1, "currency": "JOD", "direction": "out", "open_minor": "2500"}]'::jsonb,
  'and what is left to match, by direction');
select ok(exists (select 1 from jsonb_array_elements(sme_match_candidates('00000000-0000-4000-a000-00000000000a', tests.id('r1')) -> 'candidates') c
                 where c ->> 'reference' = 'REC-1' and c ->> 'outstanding_minor' = '600000' and c ->> 'party_name' = 'Rec Customer'),
  'an unmatched receipt is offered the open invoice, with what it still owes');
select is(sme_match_candidates('00000000-0000-4000-a000-00000000000a', tests.id('r1')) ->> 'unmatched_minor', '300000', 'with the amount left to match');
select ok(exists (select 1 from jsonb_array_elements(sme_match_candidates('00000000-0000-4000-a000-00000000000a', tests.id('fee')) -> 'candidates') c
                 where c ->> 'reference' = 'REC-B1' and c ->> 'kind' = 'bill')
          and not exists (select 1 from jsonb_array_elements(sme_match_candidates('00000000-0000-4000-a000-00000000000a', tests.id('fee')) -> 'candidates') c
                 where c ->> 'kind' = 'invoice'),
  'an unmatched payment is offered bills, never invoices');
select is(jsonb_array_length(sme_match_candidates('00000000-0000-4000-a000-00000000000a', tests.id('p1')) -> 'candidates'), 0,
  'a matched payment is offered nothing');
select is(sme_match_candidates('00000000-0000-4000-a000-00000000000a', tests.id('p1')) -> 'matches',
  jsonb_build_array(jsonb_build_object('kind', 'bill', 'id', tests.id('bill'), 'reference', 'REC-B1', 'matched_minor', '50000')),
  'and says which bill it is matched to');
select is(jsonb_array_length(sme_match_candidates('00000000-0000-4000-a000-00000000000a', tests.id('r1')) -> 'matches'), 0,
  'a reversed allocation is no longer a match');

-- ── Who may do what ─────────────────────────────────────────
select tests.act_as('a1000000-0000-4000-a000-0000000000c1');
select is(tests.status(tests.id('r2')), 'no_match_needed', 'an adviser sees the statuses');
select throws_ok($$ select sme_mark_no_match_needed('00000000-0000-4000-a000-00000000000a', tests.id('fee'), '{"reason_code":"bank_charge"}', null, 'rec-adv') $$,
  'P0001', 'ACCESS_DENIED', 'but cannot mark');
select tests.act_as('a1000000-0000-4000-a000-0000000000c2');
select ok(tests.status(tests.id('r1')) is null and tests.status(tests.id('fee')) is null,
  'someone who cannot read invoices or bills sees no status for receipts and payments, not "unmatched"');
select is((sme_reconciliation_summary('00000000-0000-4000-a000-00000000000a', jsonb_build_object('account_id', tests.id('bank'))) -> 'counts' ->> 'hidden')::int, 4,
  'and the summary counts them as hidden');
select tests.act_as('b0000000-0000-4000-b000-000000000001');
select is((sme_reconciliation_summary('00000000-0000-4000-a000-00000000000a', '{}') -> 'counts' ->> 'total')::int, 0, 'Org B sees none of Org A''s statuses');
select throws_ok($$ select sme_mark_no_match_needed('00000000-0000-4000-a000-00000000000a', tests.id('fee'), '{"reason_code":"bank_charge"}', null, 'rec-b') $$,
  'P0001', 'ACCESS_DENIED', 'and cannot mark Org A''s transactions');
select throws_ok($$ insert into sme_reconciliation_marks (org_id, transaction_id, mark, reason_code, idempotency_key, created_by)
  values ('00000000-0000-4000-a000-00000000000a', tests.id('fee'), 'no_match_needed', 'bank_charge', 'rec-direct', 'a0000000-0000-4000-a000-000000000001') $$,
  '42501', null, 'marks are written only through the RPCs');

-- ── Append-only and audited ─────────────────────────────────
reset role;
select throws_ok($$ update sme_reconciliation_marks set note = 'changed' where id = tests.id('m1') $$, 'P0001', 'LEDGER_IMMUTABLE', 'a mark cannot be changed');
select throws_ok($$ delete from sme_reconciliation_marks where id = tests.id('m1') $$, 'P0001', 'LEDGER_IMMUTABLE', 'or deleted');
select is((select array_agg(action order by id) from sme_audit_events where subject_id = tests.id('fee') and action like 'ledger.transaction.no_match_%'),
  array['ledger.transaction.no_match_marked', 'ledger.transaction.no_match_withdrawn'], 'marking and withdrawing are audited');

select * from finish();
rollback;
