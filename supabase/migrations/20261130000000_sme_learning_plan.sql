-- W3b-03 (F2.10, LRN-03, LRN-04): a lesson names the calculators behind "Try it in my business",
-- content editors can set a lesson's competency tags and calculators after creating it (the
-- recommendations match on both), and PathAssigned joins the product-event allowlist (Appendix).

alter table content_items add column tool_codes text[] not null default '{}'
  check (cardinality(tool_codes) <= 5
         and array_to_string(tool_codes, ',') ~ '^([a-z][a-z0-9_]{1,39}(,[a-z][a-z0-9_]{1,39})*)?$');

create or replace function content_create_item(p_item jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform content_require_staff(array['content_editor']);
  if jsonb_typeof(p_item) is distinct from 'object' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_body"}'); end if;
  begin
    insert into content_items (slug, kind, regulated, level, topic_tags, competency_tags, tool_codes, segments, legal_forms, created_by)
    values (
      sme_json_text(p_item, 'slug', 121, true),
      coalesce(p_item ->> 'kind', 'lesson'),
      coalesce((p_item ->> 'regulated')::boolean, false),
      nullif(p_item ->> 'level', ''),
      content_text_array(p_item, 'topic_tags'),
      content_text_array(p_item, 'competency_tags'),
      content_text_array(p_item, 'tool_codes'),
      content_text_array(p_item, 'segments'),
      content_text_array(p_item, 'legal_forms'),
      auth.uid())
    returning id into v_id;
  exception
    when unique_violation then perform sme_fail('VALIDATION_FAILED', '{"field":"slug","reason":"taken"}');
    when check_violation or invalid_text_representation then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_item"}');
  end;
  perform sme_audit(null, 'content.item_created', 'content_item', v_id, null, null, jsonb_build_object('slug', p_item ->> 'slug'), null);
  return v_id;
end;
$$;

-- Only the keys present change. Links are metadata, not lesson text, so they need no review cycle,
-- but every change is audited with the values before and after.
create or replace function content_update_item_links(p_item uuid, p_links jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before content_items;
  v_after content_items;
begin
  perform content_require_staff(array['content_editor']);
  if jsonb_typeof(p_links) is distinct from 'object' then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_body"}'); end if;
  select * into v_before from content_items where id = p_item for update;
  if not found then perform sme_fail('NOT_FOUND', '{"field":"item"}'); end if;
  begin
    update content_items set
      competency_tags = case when p_links ? 'competency_tags' then content_text_array(p_links, 'competency_tags') else competency_tags end,
      tool_codes = case when p_links ? 'tool_codes' then content_text_array(p_links, 'tool_codes') else tool_codes end
    where id = p_item
    returning * into v_after;
  exception
    when check_violation or invalid_text_representation then perform sme_fail('VALIDATION_FAILED', '{"reason":"invalid_links"}');
  end;
  perform sme_audit(null, 'content.item_links_updated', 'content_item', p_item,
    jsonb_build_object('competency_tags', v_before.competency_tags, 'tool_codes', v_before.tool_codes),
    jsonb_build_object('competency_tags', v_after.competency_tags, 'tool_codes', v_after.tool_codes),
    null, null);
end;
$$;

revoke all on function content_update_item_links(uuid, jsonb) from public, anon;
grant execute on function content_update_item_links(uuid, jsonb) to authenticated;

create or replace function sme_product_event_names()
returns text[]
language sql
immutable
as $$
  select array['DashboardViewed', 'TransactionPosted', 'ImportReviewed', 'InvoiceStatusChanged', 'BillStatusChanged',
               'ForecastRecalculated', 'ScenarioSaved', 'ReportExported', 'EvidenceOpened', 'CalculatorOpened',
               'CalculationRequested', 'CalculationCompleted', 'PlaybookSearched', 'LessonOpened', 'PathAssigned',
               'LessonCompleted', 'LessonActionOpened', 'AssistantQueryCreated', 'DocumentReviewed', 'LegalSourceViewed',
               'ApplicabilityEvaluated', 'ObligationConfirmed', 'ObligationCompleted', 'EventReminderRequested',
               'ListingViewed', 'ReferralRequested', 'BusinessProfileUpdated'];
$$;
