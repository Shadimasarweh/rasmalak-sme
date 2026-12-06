-- ============================================================
-- DOCUMENT ANALYSIS (W3b-09, F3.05, AI-02)
-- ============================================================
-- Upload (signed URL, private bucket) → extraction (outbox worker, through the orchestrator) →
-- review (a person confirms or corrects every field the model was unsure of) → a draft bill or
-- invoice record, or a transaction the person then posts. The database refuses to commit an
-- unreviewed low-confidence extraction (blueprint §11.2), and nothing reaches the ledger without
-- the person's explicit confirmation.

create table sme_documents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete restrict,
  file_name text not null check (length(file_name) between 1 and 255),
  storage_path text not null unique,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  byte_size bigint not null check (byte_size > 0 and byte_size <= 10485760),
  status text not null default 'uploaded' check (status in ('uploaded', 'extracting', 'extracted', 'failed')),
  kind text check (kind in ('receipt', 'invoice', 'utility_bill', 'bank_statement', 'other')),
  -- {fields: {name: {value, confidence}}, line_items, vendor_canonical, checks}; values are data read
  -- from the file, never instructions.
  extraction jsonb check (extraction is null or jsonb_typeof(extraction) = 'object'),
  field_confidence jsonb check (field_confidence is null or jsonb_typeof(field_confidence) = 'object'),
  document_confidence text check (document_confidence in ('high', 'medium', 'low')),
  review_threshold numeric(3,2) check (review_threshold between 0.5 and 0.99),
  -- The fields a person must confirm or correct before anything is created from the document.
  review_required text[] not null default '{}',
  -- Untrusted: text written by whoever made the file. Shown and quoted, never followed.
  extracted_text text check (length(extracted_text) <= 20000),
  extraction_model text check (length(extraction_model) <= 80),
  extraction_version text check (length(extraction_version) <= 40),
  -- Malware scanning waits for gate G7; until then every file is recorded as not scanned.
  scan_status text not null default 'not_scanned' check (scan_status in ('not_scanned', 'clean')),
  error_code text check (length(error_code) <= 40),
  error_detail jsonb,
  extraction_requested_by uuid references auth.users(id),
  extracted_at timestamptz,
  review_status text not null default 'pending' check (review_status in ('pending', 'confirmed', 'rejected')),
  -- {fields: {name: {value, source: extracted|edited, confidence}}, threshold}
  reviewed jsonb check (reviewed is null or jsonb_typeof(reviewed) = 'object'),
  target_kind text check (target_kind in ('bill', 'invoice', 'transaction', 'none')),
  target_id uuid,
  confirmed_by uuid references auth.users(id),
  confirmed_at timestamptz,
  rejected_by uuid references auth.users(id),
  rejected_at timestamptz,
  rejected_reason text check (length(rejected_reason) <= 500),
  -- Set once the retention policy is decided (gate G3).
  retention_until date,
  uploaded_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  check (review_status <> 'confirmed' or (status = 'extracted' and confirmed_at is not null and reviewed is not null and target_kind is not null)),
  check (review_status <> 'rejected' or rejected_at is not null)
);
-- The same file twice opens the first upload, unless that one failed or was rejected.
create unique index sme_documents_live_hash on sme_documents (org_id, sha256)
  where status <> 'failed' and review_status <> 'rejected';
create index sme_documents_org_idx on sme_documents (org_id, created_at desc);

alter table sme_transactions add constraint sme_transactions_document_fk foreign key (document_id) references sme_documents(id);
-- A confirmed document is posted once; its reversal does not carry the document.
create unique index sme_transactions_document_once on sme_transactions (document_id) where source_kind = 'document';

-- Reads through RLS, like statement imports: whoever brings files in and whoever reads the ledger
-- the documents support. Every write goes through the RPCs below (R10).
alter table sme_documents enable row level security;
create policy sme_documents_select on sme_documents for select to authenticated
  using (sme_has_perm(org_id, 'sme.imports.execute') or sme_has_perm(org_id, 'sme.ledger.read'));
revoke all on sme_documents from anon, authenticated;
grant select on sme_documents to authenticated;

-- ── Storage: private bucket, one object per document ────────
-- An upload is allowed only to the path of a document waiting for its file, so the path cannot be
-- chosen freely and the first folder is always the document's organization. The bucket itself
-- refuses other types and anything over 10 MB.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('sme-documents', 'sme-documents', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create or replace function sme_document_upload_allowed(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from sme_documents d
    where d.storage_path = p_name and d.status = 'uploaded'
      and split_part(p_name, '/', 1) = d.org_id::text
      and sme_has_perm(d.org_id, 'sme.imports.execute'));
$$;

create or replace function sme_document_read_allowed(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from sme_documents d
    where d.storage_path = p_name and split_part(p_name, '/', 1) = d.org_id::text
      and (sme_has_perm(d.org_id, 'sme.imports.execute') or sme_has_perm(d.org_id, 'sme.ledger.read')));
$$;

create policy sme_documents_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'sme-documents' and sme_document_upload_allowed(name));
create policy sme_documents_read on storage.objects for select to authenticated
  using (bucket_id = 'sme-documents' and sme_document_read_allowed(name));

-- ── Fields ──────────────────────────────────────────────────
-- Amounts are minor units of the document's currency, as strings; dates are ISO.

create or replace function sme_document_fields()
returns text[]
language sql
immutable
as $$
  select array['issuer_name', 'document_number', 'issue_date', 'due_date', 'currency', 'subtotal', 'tax_amount', 'total'];
$$;

-- Raises VALIDATION_FAILED naming the field when a value has the wrong shape; null is always allowed.
create or replace function sme_document_check_value(p_field text, p_value jsonb)
returns void
language plpgsql
stable
set search_path = public
as $$
begin
  if not (p_field = any (sme_document_fields())) then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', p_field, 'reason', 'unknown_field'));
  end if;
  if p_value is null or jsonb_typeof(p_value) = 'null' then return; end if;
  if jsonb_typeof(p_value) <> 'string' then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', p_field, 'reason', 'invalid'));
  end if;
  case p_field
    when 'issuer_name' then perform sme_json_text(jsonb_build_object(p_field, p_value), p_field, 200);
    when 'document_number' then perform sme_json_text(jsonb_build_object(p_field, p_value), p_field, 60);
    when 'issue_date', 'due_date' then perform sme_json_date(jsonb_build_object(p_field, p_value), p_field);
    when 'currency' then
      if not exists (select 1 from sme_currencies where code = p_value #>> '{}') then
        perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', p_field, 'reason', 'unknown_currency'));
      end if;
    else
      if (p_value #>> '{}') !~ '^[0-9]{1,15}$' then
        perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', p_field, 'reason', 'invalid_amount'));
      end if;
  end case;
end;
$$;

-- ── Upload ──────────────────────────────────────────────────

create or replace function sme_document_create(p_org uuid, p_file jsonb, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_replay jsonb;
  v_name text;
  v_hash text;
  v_size bigint;
  v_mime text;
  v_ext text;
  v_safe text;
  v_id uuid := gen_random_uuid();
  v_doc sme_documents;
begin
  perform sme_require(p_org, 'sme.imports.execute');
  if jsonb_typeof(p_file) is distinct from 'object' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_body"}'); end if;
  v_replay := sme_idem_begin(p_org, p_idem, 'document.create', p_file);
  if v_replay is not null then return v_replay; end if;

  v_name := sme_json_text(p_file, 'file_name', 255, true);
  v_hash := lower(coalesce(p_file ->> 'sha256', ''));
  if v_hash !~ '^[0-9a-f]{64}$' then perform sme_fail('VALIDATION_FAILED', '{"field":"sha256","reason":"invalid"}'); end if;
  v_size := sme_json_minor(p_file, 'byte_size');
  if v_size <= 0 then perform sme_fail('VALIDATION_FAILED', '{"field":"byte_size","reason":"empty"}'); end if;
  if v_size > 10485760 then perform sme_fail('FILE_TOO_LARGE', '{"max_bytes":10485760}'); end if;

  -- The declared type and the extension must agree; the worker checks the bytes as well.
  v_mime := lower(coalesce(p_file ->> 'mime_type', ''));
  v_ext := lower(substring(v_name from '\.([A-Za-z0-9]+)$'));
  if not ((v_mime = 'image/jpeg' and v_ext in ('jpg', 'jpeg'))
          or (v_mime = 'image/png' and v_ext = 'png')
          or (v_mime = 'image/webp' and v_ext = 'webp')
          or (v_mime = 'application/pdf' and v_ext = 'pdf')) then
    perform sme_fail('UNSUPPORTED_FILE_TYPE', '{"accepted":["image/jpeg","image/png","image/webp","application/pdf"]}');
  end if;

  select * into v_doc from sme_documents
   where org_id = p_org and sha256 = v_hash and status <> 'failed' and review_status <> 'rejected';
  if found then
    return sme_idem_finish(p_org, p_idem, 'document.create', p_file, jsonb_build_object(
      'document_id', v_doc.id, 'existing', true, 'status', v_doc.status, 'storage_path', v_doc.storage_path, 'mime_type', v_doc.mime_type));
  end if;

  v_safe := left(regexp_replace(v_name, '[^A-Za-z0-9._-]+', '_', 'g'), 100);
  if v_safe !~ '[A-Za-z0-9]' or v_safe !~* ('\.' || v_ext || '$') then v_safe := 'document.' || v_ext; end if;

  insert into sme_documents (id, org_id, file_name, storage_path, sha256, mime_type, byte_size, uploaded_by)
  values (v_id, p_org, v_name, p_org || '/' || v_id || '/' || v_safe, v_hash, v_mime, v_size, auth.uid())
  returning * into v_doc;

  perform sme_audit(p_org, 'document.uploaded', 'document', v_doc.id, null, to_jsonb(v_doc),
    jsonb_build_object('mime_type', v_mime, 'byte_size', v_size::text), p_correlation_id);
  return sme_idem_finish(p_org, p_idem, 'document.create', p_file, jsonb_build_object(
    'document_id', v_doc.id, 'existing', false, 'status', v_doc.status, 'storage_path', v_doc.storage_path, 'mime_type', v_doc.mime_type));
end;
$$;

-- ── Extraction ──────────────────────────────────────────────
-- Asked for by a person who has agreed to document processing; consent is checked on every
-- request, so withdrawing it stops the next extraction (F5.09).

create or replace function sme_document_request_extraction(p_org uuid, p_document uuid, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_input jsonb := jsonb_build_object('document', p_document);
  v_replay jsonb;
  v_doc sme_documents;
begin
  perform sme_require(p_org, 'sme.imports.execute');
  if not sme_has_consent(p_org, 'document_processing') then
    perform sme_fail('ACCESS_DENIED', '{"reason":"consent_required","purpose":"document_processing"}');
  end if;
  v_replay := sme_idem_begin(p_org, p_idem, 'document.extract', v_input);
  if v_replay is not null then return v_replay; end if;

  select * into v_doc from sme_documents where id = p_document and org_id = p_org for update;
  if not found then perform sme_fail('NOT_FOUND', '{"entity":"document"}'); end if;
  if v_doc.status = 'extracting' then
    return sme_idem_finish(p_org, p_idem, 'document.extract', v_input, jsonb_build_object('document_id', v_doc.id, 'status', v_doc.status));
  end if;
  if v_doc.status not in ('uploaded', 'failed') or v_doc.review_status <> 'pending' then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('reason', 'not_extractable', 'status', v_doc.status));
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'sme-documents' and name = v_doc.storage_path) then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"file_missing"}');
  end if;

  update sme_documents set status = 'extracting', error_code = null, error_detail = null, extraction_requested_by = auth.uid()
   where id = v_doc.id returning * into v_doc;
  perform sme_audit(p_org, 'document.extraction_requested', 'document', v_doc.id, null, null, '{}'::jsonb, p_correlation_id);
  perform sme_emit(p_org, 'DocumentExtractionRequested', jsonb_build_object('documentId', v_doc.id), 'document:' || v_doc.id || ':' || p_idem);
  return sme_idem_finish(p_org, p_idem, 'document.extract', v_input, jsonb_build_object('document_id', v_doc.id, 'status', v_doc.status));
end;
$$;

-- Worker only. Whether the file may still be sent to the model: the document is waiting and the
-- person who asked has not withdrawn their consent since. A withdrawal fails the extraction here,
-- before anything leaves the database.
create or replace function sme_document_extraction_start(p_org uuid, p_document uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_doc sme_documents;
begin
  select * into v_doc from sme_documents where id = p_document and org_id = p_org for update;
  if not found or v_doc.status <> 'extracting' then return null; end if;
  if not exists (select 1 from user_consents where user_id = v_doc.extraction_requested_by and org_id = p_org
                   and purpose = 'document_processing' and revoked_at is null) then
    update sme_documents set status = 'failed', error_code = 'ACCESS_DENIED', error_detail = '{"reason":"consent_withdrawn"}'
     where id = v_doc.id;
    return null;
  end if;
  return jsonb_build_object('id', v_doc.id, 'storage_path', v_doc.storage_path, 'sha256', v_doc.sha256,
                            'mime_type', v_doc.mime_type, 'byte_size', v_doc.byte_size, 'file_name', v_doc.file_name);
end;
$$;

-- Worker only. Stores what the model read and decides, here, which fields a person must confirm:
-- every field below the threshold, and every field when the model was unsure of the document.
create or replace function sme_document_record_extraction(p_org uuid, p_document uuid, p_result jsonb, p_threshold numeric)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_doc sme_documents;
  v_fields jsonb := p_result -> 'fields';
  v_threshold numeric(3,2) := greatest(0.5, least(0.99, coalesce(p_threshold, 0.85)));
  v_doc_conf text := p_result ->> 'document_confidence';
  v_kind text := p_result ->> 'kind';
  v_field text;
  v_conf numeric;
  v_confidence jsonb := '{}'::jsonb;
  v_required text[] := '{}';
begin
  select * into v_doc from sme_documents where id = p_document and org_id = p_org for update;
  if not found or v_doc.status <> 'extracting' then return false; end if;
  if jsonb_typeof(v_fields) is distinct from 'object' or v_doc_conf is null or v_doc_conf not in ('high', 'medium', 'low')
     or coalesce(v_kind, '') not in ('receipt', 'invoice', 'utility_bill', 'bank_statement', 'other') then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_extraction"}');
  end if;

  foreach v_field in array sme_document_fields() loop
    if jsonb_typeof(v_fields -> v_field) is distinct from 'object' then
      perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', v_field, 'reason', 'missing'));
    end if;
    perform sme_document_check_value(v_field, v_fields -> v_field -> 'value');
    v_conf := (v_fields -> v_field ->> 'confidence')::numeric;
    if v_conf is null or v_conf < 0 or v_conf > 1 then
      perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', v_field, 'reason', 'invalid_confidence'));
    end if;
    v_confidence := v_confidence || jsonb_build_object(v_field, v_conf);
    if jsonb_typeof(v_fields -> v_field -> 'value') is distinct from 'null' and (v_doc_conf = 'low' or v_conf < v_threshold) then
      v_required := v_required || v_field;
    end if;
  end loop;
  if exists (select 1 from jsonb_object_keys(v_fields) k where not (k = any (sme_document_fields()))) then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"unknown_field"}');
  end if;

  update sme_documents set
    status = 'extracted', kind = v_kind, document_confidence = v_doc_conf, review_threshold = v_threshold,
    extraction = jsonb_build_object('fields', v_fields, 'line_items', coalesce(p_result -> 'line_items', '[]'::jsonb),
                                    'vendor_canonical', p_result -> 'vendor_canonical', 'checks', coalesce(p_result -> 'checks', '[]'::jsonb)),
    field_confidence = v_confidence, review_required = v_required,
    extracted_text = left(coalesce(p_result ->> 'text', ''), 20000),
    extraction_model = left(coalesce(p_result ->> 'model', 'unknown'), 80),
    extraction_version = left(coalesce(p_result ->> 'version', 'unknown'), 40),
    extracted_at = now(), error_code = null, error_detail = null
  where id = v_doc.id;
  perform sme_audit(p_org, 'document.extracted', 'document', v_doc.id, null, null,
    jsonb_build_object('model', p_result ->> 'model', 'kind', v_kind, 'document_confidence', v_doc_conf,
                       'review_required', to_jsonb(v_required), 'threshold', v_threshold), null);
  return true;
end;
$$;

-- Worker only.
create or replace function sme_document_fail(p_org uuid, p_document uuid, p_code text, p_detail jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  update sme_documents set status = 'failed', error_code = left(p_code, 40), error_detail = p_detail
   where id = p_document and org_id = p_org and status = 'extracting';
$$;

-- ── Review ──────────────────────────────────────────────────
-- p_review: {fields: {name: value}, confirmed: [names], target: {kind, bill | invoice}}. A field
-- the person changed counts as theirs; every other field that needs review must be confirmed, or
-- nothing is created (LOW_CONFIDENCE_UNREVIEWED). A bill or invoice record is created as a draft
-- through its own RPC, which checks its own permission; a transaction is posted afterwards, by the
-- person, through sme_post_transaction.

create or replace function sme_document_confirm(p_org uuid, p_document uuid, p_review jsonb, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_input jsonb := jsonb_build_object('document', p_document, 'review', p_review);
  v_replay jsonb;
  v_doc sme_documents;
  v_before jsonb;
  v_given jsonb := coalesce(p_review -> 'fields', '{}'::jsonb);
  v_confirmed text[];
  v_target text := p_review -> 'target' ->> 'kind';
  v_field text;
  v_value jsonb;
  v_extracted jsonb;
  v_source text;
  v_reviewed jsonb := '{}'::jsonb;
  v_edited text[] := '{}';
  v_unreviewed text[] := '{}';
  v_created jsonb;
  v_target_id uuid;
begin
  perform sme_require(p_org, 'sme.imports.execute');
  if jsonb_typeof(p_review) is distinct from 'object' or jsonb_typeof(v_given) <> 'object'
     or jsonb_typeof(coalesce(p_review -> 'confirmed', '[]'::jsonb)) <> 'array' then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_body"}');
  end if;
  v_replay := sme_idem_begin(p_org, p_idem, 'document.confirm', v_input);
  if v_replay is not null then return v_replay; end if;

  select * into v_doc from sme_documents where id = p_document and org_id = p_org for update;
  if not found then perform sme_fail('NOT_FOUND', '{"entity":"document"}'); end if;
  if v_doc.review_status <> 'pending' then perform sme_fail('VALIDATION_FAILED', jsonb_build_object('reason', 'already_reviewed', 'review_status', v_doc.review_status)); end if;
  if v_doc.status <> 'extracted' then perform sme_fail('VALIDATION_FAILED', jsonb_build_object('reason', 'not_extracted', 'status', v_doc.status)); end if;
  if v_target is null or v_target not in ('bill', 'invoice', 'transaction', 'none') then
    perform sme_fail('VALIDATION_FAILED', '{"field":"target.kind"}');
  end if;
  v_before := to_jsonb(v_doc);
  v_confirmed := array(select jsonb_array_elements_text(coalesce(p_review -> 'confirmed', '[]'::jsonb)));

  if exists (select 1 from jsonb_object_keys(v_given) k where not (k = any (sme_document_fields()))) then
    perform sme_fail('VALIDATION_FAILED', '{"reason":"unknown_field"}');
  end if;
  foreach v_field in array sme_document_fields() loop
    v_extracted := coalesce(v_doc.extraction -> 'fields' -> v_field -> 'value', 'null'::jsonb);
    v_value := case when v_given ? v_field then coalesce(v_given -> v_field, 'null'::jsonb) else v_extracted end;
    perform sme_document_check_value(v_field, v_value);
    v_source := case when v_value is distinct from v_extracted then 'edited' else 'extracted' end;
    if v_source = 'edited' then v_edited := v_edited || v_field; end if;
    if v_field = any (v_doc.review_required) and v_source = 'extracted' and not (v_field = any (v_confirmed)) then
      v_unreviewed := v_unreviewed || v_field;
    end if;
    v_reviewed := v_reviewed || jsonb_build_object(v_field, jsonb_build_object(
      'value', v_value, 'source', v_source, 'confidence', v_doc.field_confidence -> v_field));
  end loop;

  if cardinality(v_unreviewed) > 0 then
    perform sme_fail('LOW_CONFIDENCE_UNREVIEWED', jsonb_build_object('fields', to_jsonb(v_unreviewed)));
  end if;

  if v_target = 'bill' then
    v_created := sme_create_bill(p_org, coalesce(p_review -> 'target' -> 'bill', '{}'::jsonb) || '{"status":"draft"}'::jsonb, p_correlation_id, p_idem || ':bill');
    v_target_id := (v_created ->> 'bill_id')::uuid;
  elsif v_target = 'invoice' then
    v_created := sme_create_invoice(p_org, coalesce(p_review -> 'target' -> 'invoice', '{}'::jsonb) || '{"status":"draft"}'::jsonb, p_correlation_id, p_idem || ':invoice');
    v_target_id := (v_created ->> 'invoice_id')::uuid;
  elsif v_target = 'transaction' then
    perform sme_require(p_org, 'sme.ledger.post');
  end if;

  update sme_documents set review_status = 'confirmed', target_kind = v_target, target_id = v_target_id,
         reviewed = jsonb_build_object('fields', v_reviewed, 'threshold', v_doc.review_threshold),
         confirmed_by = auth.uid(), confirmed_at = now()
   where id = v_doc.id returning * into v_doc;

  perform sme_audit(p_org, 'document.confirmed', 'document', v_doc.id, v_before, to_jsonb(v_doc),
    jsonb_build_object('target_kind', v_target, 'target_id', v_target_id, 'edited', to_jsonb(v_edited),
                       'confirmed', to_jsonb(v_doc.review_required)), p_correlation_id);
  perform sme_emit(p_org, 'DocumentReviewed', jsonb_build_object('documentId', v_doc.id, 'outcome', 'confirmed',
    'targetKind', v_target, 'targetId', v_target_id), 'document:' || v_doc.id || ':reviewed');
  return sme_idem_finish(p_org, p_idem, 'document.confirm', v_input, jsonb_build_object(
    'document_id', v_doc.id, 'review_status', v_doc.review_status, 'target_kind', v_target, 'target_id', v_target_id,
    'fields', v_reviewed, 'edited', to_jsonb(v_edited)));
end;
$$;

create or replace function sme_document_reject(p_org uuid, p_document uuid, p_reason text, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_input jsonb := jsonb_build_object('document', p_document, 'reason', p_reason);
  v_replay jsonb;
  v_doc sme_documents;
  v_before jsonb;
begin
  perform sme_require(p_org, 'sme.imports.execute');
  if length(p_reason) > 500 then perform sme_fail('VALIDATION_FAILED', '{"field":"reason","reason":"too_long","max":500}'); end if;
  v_replay := sme_idem_begin(p_org, p_idem, 'document.reject', v_input);
  if v_replay is not null then return v_replay; end if;

  select * into v_doc from sme_documents where id = p_document and org_id = p_org for update;
  if not found then perform sme_fail('NOT_FOUND', '{"entity":"document"}'); end if;
  if v_doc.review_status <> 'pending' then perform sme_fail('VALIDATION_FAILED', jsonb_build_object('reason', 'already_reviewed', 'review_status', v_doc.review_status)); end if;
  if v_doc.status = 'extracting' then perform sme_fail('VALIDATION_FAILED', '{"reason":"extracting"}'); end if;
  v_before := to_jsonb(v_doc);

  update sme_documents set review_status = 'rejected', rejected_by = auth.uid(), rejected_at = now(),
         rejected_reason = nullif(btrim(coalesce(p_reason, '')), '')
   where id = v_doc.id returning * into v_doc;
  perform sme_audit(p_org, 'document.rejected', 'document', v_doc.id, v_before, to_jsonb(v_doc), '{}'::jsonb, p_correlation_id, v_doc.rejected_reason);
  perform sme_emit(p_org, 'DocumentReviewed', jsonb_build_object('documentId', v_doc.id, 'outcome', 'rejected'), 'document:' || v_doc.id || ':reviewed');
  return sme_idem_finish(p_org, p_idem, 'document.reject', v_input, jsonb_build_object('document_id', v_doc.id, 'review_status', v_doc.review_status));
end;
$$;

-- ── Posting a confirmed document ────────────────────────────
-- sme_ledger_insert gains the document reference: posted rows cannot be updated, so the insert
-- itself must write it. Same rules as W2-06 otherwise.

drop function sme_ledger_insert(uuid, uuid, date, bigint, text, text, text, text, jsonb, boolean, uuid, text, bigint, uuid, uuid);

create or replace function sme_ledger_insert(
  p_org uuid, p_account_id uuid, p_value_date date, p_amount_minor bigint, p_currency text,
  p_description text, p_external_ref text, p_source_kind text, p_fx jsonb, p_is_estimate boolean,
  p_transfer_group uuid, p_key text, p_base_override bigint default null,
  p_import_batch uuid default null, p_import_row uuid default null, p_document uuid default null
)
returns sme_transactions
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_account sme_accounts;
  v_minor int;
  v_rate numeric(24,12);
  v_rate_text text;
  v_rate_date date;
  v_source text;
  v_base bigint;
  v_row sme_transactions;
begin
  select * into v_account from sme_accounts where id = p_account_id and org_id = p_org;
  if not found then perform sme_fail('NOT_FOUND', jsonb_build_object('entity', 'account')); end if;
  if v_account.status <> 'active' then perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'account_id', 'reason', 'account_archived')); end if;
  if p_currency is not null and p_currency <> v_account.currency then
    perform sme_fail('CURRENCY_MISMATCH', jsonb_build_object('account_currency', v_account.currency, 'currency', p_currency));
  end if;
  if p_amount_minor is null or p_amount_minor = 0 then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'amount_minor', 'reason', 'zero'));
  end if;
  if p_value_date < date '1990-01-01' or p_value_date > current_date + 366 then
    perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'value_date', 'reason', 'out_of_range'));
  end if;
  if exists (select 1 from sme_transactions where org_id = p_org and idempotency_key = p_key) then
    perform sme_fail('IDEMPOTENCY_CONFLICT');
  end if;

  v_minor := sme_currency_minor_units(v_account.currency);
  if v_account.currency = 'JOD' then
    v_base := p_amount_minor;
  elsif p_base_override is not null then
    v_base := p_base_override;
    v_rate := round(abs(p_base_override)::numeric * power(10::numeric, v_minor - 3) / abs(p_amount_minor), 12);
    if v_rate <= 0 then perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'to_amount_minor', 'reason', 'implied_rate_zero')); end if;
    v_rate_date := p_value_date;
    v_source := 'transfer:implied';
  else
    v_rate_text := nullif(btrim(coalesce(p_fx ->> 'rate', '')), '');
    if v_rate_text is null then
      perform sme_fail('FX_RATE_REQUIRED', jsonb_build_object('currency', v_account.currency));
    end if;
    if v_rate_text !~ '^[0-9]{1,12}(\.[0-9]{1,12})?$' or v_rate_text::numeric <= 0 then
      perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'fx.rate', 'reason', 'invalid_rate'));
    end if;
    v_rate := v_rate_text::numeric;
    v_rate_date := sme_json_date(p_fx, 'rate_date');
    v_source := p_fx ->> 'source';
    if v_source = 'aggregator:open.er-api.com' then
      if not exists (select 1 from fx_rates where date = v_rate_date and from_currency = v_account.currency
                       and to_currency = 'JOD' and rate = v_rate and source = v_source) then
        perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'fx.rate', 'reason', 'rate_not_found'));
      end if;
    elsif v_source = 'manual' then
      perform sme_json_text(p_fx, 'reason', 500, true);
    else
      perform sme_fail('VALIDATION_FAILED', jsonb_build_object('field', 'fx.source', 'reason', 'unknown_source'));
    end if;
    v_base := round(p_amount_minor::numeric * v_rate * power(10::numeric, 3 - v_minor))::bigint;
  end if;

  insert into sme_transactions (
    org_id, account_id, value_date, amount_minor, currency, base_amount_minor, fx_rate, fx_rate_date, fx_source,
    description, external_ref, source_kind, import_batch_id, import_row_id, document_id, fingerprint, transfer_group_id,
    is_estimate, idempotency_key, created_by
  ) values (
    p_org, p_account_id, p_value_date, p_amount_minor, v_account.currency, v_base, v_rate, v_rate_date, v_source,
    coalesce(p_description, ''), p_external_ref, p_source_kind, p_import_batch, p_import_row, p_document,
    sme_fingerprint(p_org, p_account_id, p_value_date, p_amount_minor, p_description, p_external_ref),
    p_transfer_group, coalesce(p_is_estimate, false), p_key, auth.uid()
  ) returning * into v_row;
  return v_row;
end;
$$;

revoke all on function sme_ledger_insert(uuid, uuid, date, bigint, text, text, text, text, jsonb, boolean, uuid, text, bigint, uuid, uuid, uuid) from public, anon, authenticated;

-- sme_post_transaction takes an optional document_id. The document must be confirmed for a
-- transaction and not yet posted, and the amount must be the total the person confirmed, in its
-- currency: a document never posts anything its reviewer did not see.
create or replace function sme_post_transaction(p_org uuid, p_tx jsonb, p_correlation_id uuid, p_idem text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_replay jsonb;
  v_tx sme_transactions;
  v_cls sme_transaction_classifications;
  v_duplicate boolean;
  v_document uuid;
  v_doc sme_documents;
  v_amount bigint;
  v_currency text;
begin
  perform sme_require(p_org, 'sme.ledger.post');
  if jsonb_typeof(p_tx) is distinct from 'object' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_body"}'); end if;
  v_replay := sme_idem_begin(p_org, p_idem, 'ledger.transaction.post', p_tx);
  if v_replay is not null then return v_replay; end if;

  v_amount := sme_json_minor(p_tx, 'amount_minor');
  v_currency := nullif(upper(coalesce(p_tx ->> 'currency', '')), '');
  v_document := sme_json_uuid(p_tx, 'document_id');
  if v_document is not null then
    select * into v_doc from sme_documents where id = v_document and org_id = p_org for update;
    if not found then perform sme_fail('NOT_FOUND', '{"entity":"document"}'); end if;
    if v_doc.review_status <> 'confirmed' then
      perform sme_fail('LOW_CONFIDENCE_UNREVIEWED', jsonb_build_object('reason', 'document_not_confirmed', 'fields', to_jsonb(v_doc.review_required)));
    end if;
    if v_doc.target_kind is distinct from 'transaction' then perform sme_fail('VALIDATION_FAILED', '{"field":"document_id","reason":"not_for_transaction"}'); end if;
    if v_doc.target_id is not null then perform sme_fail('VALIDATION_FAILED', '{"field":"document_id","reason":"already_posted"}'); end if;
    if v_doc.reviewed -> 'fields' -> 'total' ->> 'value' is null
       or abs(v_amount) <> (v_doc.reviewed -> 'fields' -> 'total' ->> 'value')::bigint then
      perform sme_fail('VALIDATION_FAILED', '{"field":"amount_minor","reason":"differs_from_document"}');
    end if;
    v_currency := coalesce(v_doc.reviewed -> 'fields' -> 'currency' ->> 'value', v_currency);
  end if;

  v_tx := sme_ledger_insert(p_org, sme_json_uuid(p_tx, 'account_id', true), sme_json_date(p_tx, 'value_date'),
    v_amount, v_currency,
    coalesce(sme_json_text(p_tx, 'description', 500), ''), sme_json_text(p_tx, 'external_ref', 120),
    case when v_document is null then 'manual' else 'document' end, p_tx -> 'fx', false, null, p_idem,
    null, null, null, v_document);
  v_cls := sme_ledger_classify(p_org, v_tx, 'manual', coalesce(p_tx -> 'classification', '{}'::jsonb));
  v_duplicate := exists (select 1 from sme_transactions where org_id = p_org and fingerprint = v_tx.fingerprint and id <> v_tx.id);
  if v_document is not null then
    update sme_documents set target_id = v_tx.id where id = v_document;
  end if;

  perform sme_audit(p_org, 'ledger.transaction.posted', 'transaction', v_tx.id, null, to_jsonb(v_tx),
    jsonb_build_object('base', sme_base_trace(v_tx), 'classification_id', v_cls.id, 'document_id', v_document), p_correlation_id, p_tx -> 'fx' ->> 'reason');
  perform sme_emit(p_org, 'TransactionPosted', jsonb_build_object('transactionId', v_tx.id, 'accountId', v_tx.account_id,
    'valueDate', v_tx.value_date, 'amountMinor', v_tx.amount_minor::text, 'currency', v_tx.currency, 'sourceKind', v_tx.source_kind), 'tx:' || v_tx.id);

  return sme_idem_finish(p_org, p_idem, 'ledger.transaction.post', p_tx, jsonb_build_object(
    'transaction_id', v_tx.id, 'base_amount_minor', v_tx.base_amount_minor::text, 'possible_duplicate', v_duplicate));
end;
$$;

-- ── The owner's export (F5.09) lists sme_documents ──────────
-- Metadata, the fields read and the review; the files themselves stay out, as for imports.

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

revoke all on function sme_document_upload_allowed(text) from public, anon;
revoke all on function sme_document_read_allowed(text) from public, anon;
revoke all on function sme_document_check_value(text, jsonb) from public, anon, authenticated;
revoke all on function sme_document_create(uuid, jsonb, uuid, text) from public, anon;
revoke all on function sme_document_request_extraction(uuid, uuid, uuid, text) from public, anon;
revoke all on function sme_document_extraction_start(uuid, uuid) from public, anon, authenticated;
revoke all on function sme_document_record_extraction(uuid, uuid, jsonb, numeric) from public, anon, authenticated;
revoke all on function sme_document_fail(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function sme_document_confirm(uuid, uuid, jsonb, uuid, text) from public, anon;
revoke all on function sme_document_reject(uuid, uuid, text, uuid, text) from public, anon;
grant execute on function sme_document_upload_allowed(text) to authenticated;
grant execute on function sme_document_read_allowed(text) to authenticated;
grant execute on function sme_document_create(uuid, jsonb, uuid, text) to authenticated;
grant execute on function sme_document_request_extraction(uuid, uuid, uuid, text) to authenticated;
grant execute on function sme_document_confirm(uuid, uuid, jsonb, uuid, text) to authenticated;
grant execute on function sme_document_reject(uuid, uuid, text, uuid, text) to authenticated;
grant execute on function sme_document_extraction_start(uuid, uuid) to service_role;
grant execute on function sme_document_record_extraction(uuid, uuid, jsonb, numeric) to service_role;
grant execute on function sme_document_fail(uuid, uuid, text, jsonb) to service_role;
