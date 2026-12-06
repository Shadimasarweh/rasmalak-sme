-- W3b-09 (F3.05, AI-02): documents are uploaded to a private path, extracted only with consent,
-- and nothing is created from an unreviewed low-confidence extraction (blueprint §11.2). A bill or
-- invoice record is created as a draft; a transaction posts once, for the confirmed total.
begin;
create extension if not exists pgtap with schema extensions;

select plan(44);

create schema tests;
grant usage on schema tests to authenticated, service_role;
create function tests.act_as(p_user uuid) returns void language sql security definer as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on function tests.act_as(uuid) to authenticated;
create table tests.ids (k text primary key, v uuid);
grant all on tests.ids to authenticated, service_role;
create function tests.id(p text) returns uuid language sql stable as $$ select v from tests.ids where k = p $$;
grant execute on function tests.id(text) to authenticated, service_role;
create function tests.doc(p text) returns sme_documents language sql stable security definer as $$ select * from sme_documents where id = (select v from tests.ids where k = p) $$;
grant execute on function tests.doc(text) to authenticated, service_role;
create function tests.events(p_type text, p text) returns int language sql stable security definer as $$
  select count(*)::int from sme_outbox where event_type = p_type and payload ->> 'documentId' = (select v from tests.ids where k = p)::text $$;
grant execute on function tests.events(text, text) to authenticated;
-- What the worker records: every field, each with a value and a confidence.
create function tests.extraction(p_total_conf numeric, p_doc_conf text, p_total text default '116000') returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'kind', 'invoice', 'document_confidence', p_doc_conf, 'model', 'mock', 'version', 'sme-doc/1',
    'text', 'TEST_ Supplier LLC, invoice INV-7, total 116.000 JOD',
    'fields', jsonb_build_object(
      'issuer_name', jsonb_build_object('value', 'TEST_ Supplier LLC', 'confidence', 0.97),
      'document_number', jsonb_build_object('value', 'INV-7', 'confidence', 0.9),
      'issue_date', jsonb_build_object('value', '2026-11-20', 'confidence', 0.95),
      'due_date', jsonb_build_object('value', null, 'confidence', 0),
      'currency', jsonb_build_object('value', 'JOD', 'confidence', 0.99),
      'subtotal', jsonb_build_object('value', '100000', 'confidence', 0.9),
      'tax_amount', jsonb_build_object('value', '16000', 'confidence', 0.9),
      'total', jsonb_build_object('value', p_total, 'confidence', p_total_conf)));
$$;
grant execute on function tests.extraction(numeric, text, text) to service_role;

-- join.me becomes a viewer in Org A: a member with no SME permissions.
insert into org_members (org_id, user_id, role) values ('00000000-0000-4000-a000-00000000000a', 'e0000000-0000-4000-e000-000000000001', 'viewer');

-- ── The table and the bucket ────────────────────────────────
select ok(not has_table_privilege('authenticated', 'sme_documents', 'insert')
          and not has_table_privilege('authenticated', 'sme_documents', 'update')
          and not has_table_privilege('authenticated', 'sme_documents', 'delete'),
  'documents change only through the RPCs (R10)');
select is((select public::text || '/' || file_size_limit || '/' || array_to_string(allowed_mime_types, ',') from storage.buckets where id = 'sme-documents'),
  'false/10485760/image/jpeg,image/png,image/webp,application/pdf', 'the bucket is private, 10 MB, images and PDF only');
select ok(exists (select 1 from sme_data_export_tables() where table_name = 'sme_documents' and included and omit_columns = '{storage_path}'),
  'the owner''s export includes documents, without the storage path');

-- ── Upload ──────────────────────────────────────────────────
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
insert into tests.ids select 'acct', (sme_create_account('00000000-0000-4000-a000-00000000000a',
  '{"kind":"cash","name":"Doc cashbox","currency":"JOD"}', '{"amount_minor":"500000","value_date":"2026-10-01","is_estimate":false}', null, 'doc-acc') ->> 'account_id')::uuid;
with c as (insert into crm_companies (org_id, name, created_by) values ('00000000-0000-4000-a000-00000000000a', 'TEST_ Supplier LLC', 'a0000000-0000-4000-a000-000000000001') returning id)
insert into tests.ids select 'supplier', id from c;

create temp table up1 as select sme_document_create('00000000-0000-4000-a000-00000000000a',
  jsonb_build_object('file_name', 'فاتورة المورد.pdf', 'byte_size', 2048, 'sha256', repeat('1', 64), 'mime_type', 'application/pdf'), null, 'doc-up-1') as j;
insert into tests.ids select 'd1', (j ->> 'document_id')::uuid from up1;
select matches((select j ->> 'storage_path' from up1), '^00000000-0000-4000-a000-00000000000a/[0-9a-f-]{36}/[A-Za-z0-9._-]+\.pdf$',
  'the object path is organization/document/sanitized name, keeping the extension');
select is((select (j ->> 'existing') || '/' || (j ->> 'status') from up1), 'false/uploaded', 'a new document waits for its file');
select is((sme_document_create('00000000-0000-4000-a000-00000000000a',
  jsonb_build_object('file_name', 'again.pdf', 'byte_size', 2048, 'sha256', repeat('1', 64), 'mime_type', 'application/pdf'), null, 'doc-up-again') ->> 'document_id')::uuid,
  tests.id('d1'), 'the same file again opens the first upload');
select throws_ok($$ select sme_document_create('00000000-0000-4000-a000-00000000000a',
  jsonb_build_object('file_name', 'page.html', 'byte_size', 10, 'sha256', repeat('2', 64), 'mime_type', 'text/html'), null, 'doc-html') $$,
  'P0001', 'UNSUPPORTED_FILE_TYPE', 'only JPEG, PNG, WebP and PDF are accepted');
select throws_ok($$ select sme_document_create('00000000-0000-4000-a000-00000000000a',
  jsonb_build_object('file_name', 'receipt.pdf', 'byte_size', 10, 'sha256', repeat('2', 64), 'mime_type', 'image/png'), null, 'doc-mismatch') $$,
  'P0001', 'UNSUPPORTED_FILE_TYPE', 'the declared type must match the extension');
select throws_ok($$ select sme_document_create('00000000-0000-4000-a000-00000000000a',
  jsonb_build_object('file_name', 'big.jpg', 'byte_size', 10485761, 'sha256', repeat('2', 64), 'mime_type', 'image/jpeg'), null, 'doc-big') $$,
  'P0001', 'FILE_TOO_LARGE', 'nothing over 10 MB');

select lives_ok($$ insert into storage.objects (bucket_id, name) select 'sme-documents', storage_path from sme_documents where id = tests.id('d1') $$,
  'the uploader can put the file at its document path');
select throws_ok($$ insert into storage.objects (bucket_id, name) values ('sme-documents', '00000000-0000-4000-a000-00000000000a/other/x.pdf') $$,
  '42501', null, 'no other path in the organization folder is writable');

select tests.act_as('e0000000-0000-4000-e000-000000000001');
select throws_ok($$ select sme_document_create('00000000-0000-4000-a000-00000000000a',
  jsonb_build_object('file_name', 'v.pdf', 'byte_size', 10, 'sha256', repeat('3', 64), 'mime_type', 'application/pdf'), null, 'doc-viewer') $$,
  'P0001', 'ACCESS_DENIED', 'a member without the imports permission cannot upload');
select is((select count(*)::int from sme_documents), 0, 'nor see documents');

select tests.act_as('b0000000-0000-4000-b000-000000000001');
select is((select count(*)::int from sme_documents where org_id = '00000000-0000-4000-a000-00000000000a'), 0, 'Org B sees no Org A document');
select is((select count(*)::int from storage.objects where bucket_id = 'sme-documents' and name like '00000000-0000-4000-a000-00000000000a/%'), 0,
  'nor its files');

-- ── Extraction needs consent ────────────────────────────────
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select throws_ok(format($$ select sme_document_request_extraction('00000000-0000-4000-a000-00000000000a', %L, null, 'doc-ex-0') $$, tests.id('d1')),
  'P0001', 'ACCESS_DENIED', 'no extraction without consent to document processing');
select sme_record_consent('00000000-0000-4000-a000-00000000000a', 'document_processing', 'draft-2026-11', true, null);
insert into tests.ids select 'd2', (sme_document_create('00000000-0000-4000-a000-00000000000a',
  jsonb_build_object('file_name', 'missing.png', 'byte_size', 10, 'sha256', repeat('4', 64), 'mime_type', 'image/png'), null, 'doc-up-2') ->> 'document_id')::uuid;
select throws_ok(format($$ select sme_document_request_extraction('00000000-0000-4000-a000-00000000000a', %L, null, 'doc-ex-2') $$, tests.id('d2')),
  'P0001', 'VALIDATION_FAILED', 'nor before the file is uploaded');
select is(sme_document_request_extraction('00000000-0000-4000-a000-00000000000a', tests.id('d1'), null, 'doc-ex-1') ->> 'status', 'extracting',
  'with consent and the file, extraction starts');
select is(tests.events('DocumentExtractionRequested', 'd1'), 1,
  'through the outbox worker');
select throws_ok(format($$ select sme_document_record_extraction('00000000-0000-4000-a000-00000000000a', %L, '{}', 0.85) $$, tests.id('d1')),
  '42501', null, 'only the worker records an extraction');

-- ── The worker records it; the database decides what needs review ──
reset role;
set local role service_role;
select ok(sme_document_extraction_start('00000000-0000-4000-a000-00000000000a', tests.id('d1')) ->> 'storage_path' like '00000000-0000-4000-a000-00000000000a/%',
  'the worker may read the file while consent stands');
select ok(sme_document_record_extraction('00000000-0000-4000-a000-00000000000a', tests.id('d1'), tests.extraction(0.6, 'medium'), 0.85),
  'the worker records the fields');
select is((tests.doc('d1')).review_required, array['total'], 'a field below the threshold must be confirmed');
select is(sme_document_record_extraction('00000000-0000-4000-a000-00000000000a', tests.id('d1'), tests.extraction(0.99, 'high'), 0.85), false,
  'an extraction is recorded once');

-- ── Review ──────────────────────────────────────────────────
reset role;
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select throws_ok(format($$ select sme_document_confirm('00000000-0000-4000-a000-00000000000a', %L, '{"fields":{},"confirmed":[],"target":{"kind":"none"}}', null, 'doc-c-0') $$, tests.id('d1')),
  'P0001', 'LOW_CONFIDENCE_UNREVIEWED', 'an unreviewed low-confidence field cannot be committed (§11.2)');
select is((tests.doc('d1')).review_status, 'pending', 'and nothing changed');

create temp table c1 as select sme_document_confirm('00000000-0000-4000-a000-00000000000a', tests.id('d1'), jsonb_build_object(
  'fields', jsonb_build_object('due_date', (current_date + 30)::text), 'confirmed', jsonb_build_array('total'),
  'target', jsonb_build_object('kind', 'bill', 'bill', jsonb_build_object(
    'supplier_company_id', tests.id('supplier'), 'supplier_reference', 'INV-7', 'issue_date', '2026-11-20', 'due_date', (current_date + 30)::text,
    'status', 'open', 'lines', jsonb_build_array(jsonb_build_object('description', 'TEST_ goods', 'quantity', '1', 'unit_price_minor', '100000', 'tax_rate_bp', 0))))),
  null, 'doc-c-1') as j;
select is((select status from sme_bills where id = (select (j ->> 'target_id')::uuid from c1)), 'draft',
  'once confirmed, a bill is created as a draft, whatever the request says');
select is((select (tests.doc('d1')).review_status || '/' || (tests.doc('d1')).target_kind), 'confirmed/bill', 'and the document is confirmed');
select is((tests.doc('d1')).reviewed -> 'fields' -> 'due_date' ->> 'source', 'edited', 'a value the person changed is recorded as theirs');
select is((select count(*)::int from sme_audit_events where action = 'document.confirmed' and subject_id = tests.id('d1')), 1, 'confirmation is audited (R12)');
select is(tests.events('DocumentReviewed', 'd1'), 1,
  'and emits DocumentReviewed');
select throws_ok(format($$ select sme_document_confirm('00000000-0000-4000-a000-00000000000a', %L, '{"fields":{},"confirmed":["total"],"target":{"kind":"none"}}', null, 'doc-c-again') $$, tests.id('d1')),
  'P0001', 'VALIDATION_FAILED', 'a reviewed document is not reviewed again');

-- A document the model was unsure of: every field it read needs the person.
reset role;
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
insert into storage.objects (bucket_id, name) values ('sme-documents', (tests.doc('d2')).storage_path);
select sme_document_request_extraction('00000000-0000-4000-a000-00000000000a', tests.id('d2'), null, 'doc-ex-2b');
reset role;
set local role service_role;
select sme_document_record_extraction('00000000-0000-4000-a000-00000000000a', tests.id('d2'), tests.extraction(0.99, 'low', '58000'), 0.85);
select is((tests.doc('d2')).review_required,
  array['issuer_name', 'document_number', 'issue_date', 'currency', 'subtotal', 'tax_amount', 'total'],
  'when the document is uncertain, every field read must be confirmed');

-- ── A transaction posts once, for the confirmed total ───────
reset role;
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select throws_ok(format($$ select sme_post_transaction('00000000-0000-4000-a000-00000000000a', jsonb_build_object(
  'account_id', %L, 'value_date', '2026-11-20', 'amount_minor', '-58000', 'document_id', %L), null, 'doc-tx-early') $$, tests.id('acct'), tests.id('d2')),
  'P0001', 'LOW_CONFIDENCE_UNREVIEWED', 'an unconfirmed document cannot be posted');
select sme_document_confirm('00000000-0000-4000-a000-00000000000a', tests.id('d2'), jsonb_build_object(
  'fields', '{}'::jsonb, 'confirmed', to_jsonb((tests.doc('d2')).review_required), 'target', '{"kind":"transaction"}'::jsonb), null, 'doc-c-2');
select is((select count(*)::int from sme_transactions where document_id = tests.id('d2')), 0, 'confirming for a transaction posts nothing by itself');
select throws_ok(format($$ select sme_post_transaction('00000000-0000-4000-a000-00000000000a', jsonb_build_object(
  'account_id', %L, 'value_date', '2026-11-20', 'amount_minor', '-57000', 'document_id', %L), null, 'doc-tx-wrong') $$, tests.id('acct'), tests.id('d2')),
  'P0001', 'VALIDATION_FAILED', 'the amount must be the confirmed total');
insert into tests.ids select 'tx', (sme_post_transaction('00000000-0000-4000-a000-00000000000a', jsonb_build_object(
  'account_id', tests.id('acct'), 'value_date', '2026-11-20', 'amount_minor', '-58000', 'description', 'TEST_ receipt', 'document_id', tests.id('d2')), null, 'doc-tx') ->> 'transaction_id')::uuid;
select is((select source_kind || '/' || document_id from sme_transactions where id = tests.id('tx')), 'document/' || tests.id('d2'),
  'the person''s post carries the document');
select is((tests.doc('d2')).target_id, tests.id('tx'), 'and the document points to it');
select throws_ok(format($$ select sme_post_transaction('00000000-0000-4000-a000-00000000000a', jsonb_build_object(
  'account_id', %L, 'value_date', '2026-11-20', 'amount_minor', '-58000', 'document_id', %L), null, 'doc-tx-twice') $$, tests.id('acct'), tests.id('d2')),
  'P0001', 'VALIDATION_FAILED', 'a document posts once');

-- ── Rejection and withdrawn consent ─────────────────────────
insert into tests.ids select 'd3', (sme_document_create('00000000-0000-4000-a000-00000000000a',
  jsonb_build_object('file_name', 'blurry.webp', 'byte_size', 10, 'sha256', repeat('5', 64), 'mime_type', 'image/webp'), null, 'doc-up-3') ->> 'document_id')::uuid;
select is(sme_document_reject('00000000-0000-4000-a000-00000000000a', tests.id('d3'), 'Not ours', null, 'doc-rej') ->> 'review_status', 'rejected',
  'a document can be rejected');
select is((select reason from sme_audit_events where action = 'document.rejected' and subject_id = tests.id('d3')), 'Not ours', 'with its reason audited');

insert into tests.ids select 'd4', (sme_document_create('00000000-0000-4000-a000-00000000000a',
  jsonb_build_object('file_name', 'later.jpg', 'byte_size', 10, 'sha256', repeat('6', 64), 'mime_type', 'image/jpeg'), null, 'doc-up-4') ->> 'document_id')::uuid;
insert into storage.objects (bucket_id, name) values ('sme-documents', (tests.doc('d4')).storage_path);
select sme_document_request_extraction('00000000-0000-4000-a000-00000000000a', tests.id('d4'), null, 'doc-ex-4');
select sme_record_consent('00000000-0000-4000-a000-00000000000a', 'document_processing', 'draft-2026-11', false, null);
reset role;
set local role service_role;
select is(sme_document_extraction_start('00000000-0000-4000-a000-00000000000a', tests.id('d4')), null,
  'consent withdrawn after the request stops the extraction before the file leaves');
select is((select status || '/' || error_code from sme_documents where id = tests.id('d4')), 'failed/ACCESS_DENIED', 'and says why');
reset role;
set local role authenticated;
select tests.act_as('a0000000-0000-4000-a000-000000000001');
select throws_ok(format($$ select sme_document_request_extraction('00000000-0000-4000-a000-00000000000a', %L, null, 'doc-ex-4b') $$, tests.id('d4')),
  'P0001', 'ACCESS_DENIED', 'and the next request is refused');

reset role;
select * from finish();
rollback;
