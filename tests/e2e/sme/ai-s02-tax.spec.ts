/**
 * AI-S02 (W3b-07, blueprint §7, AI-01, AI-04): "What tax applies to me?" on the Ask screen, with
 * the mock provider (AI_PROVIDER=mock).
 * - Nothing published: the no-verified-answer reply, pointing to Compliance; no rate, no status.
 * - A reviewed rule in force whose facts are not answered: it asks for the missing facts.
 * - Answered: it answers from the reviewer's summary and cites the approved source.
 * Uses a TEST_ fixture rule on the income tax topic, not reviewed Jordanian content (R16).
 */
import { test, expect, type Page } from '@playwright/test';
import { forceEnglish, signIn } from '../helpers';

const ORG_A = '00000000-0000-4000-a000-00000000000a';
const OWNER_A = 'a0000000-0000-4000-a000-000000000001';
const OWNER_B = 'b0000000-0000-4000-b000-000000000001';
const REST = `${process.env.SUPABASE_URL}/rest/v1`;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const service = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=representation' };
const rest = async <T>(path: string, init?: RequestInit): Promise<T> => (await fetch(`${REST}/${path}`, { headers: service, ...init })).json() as Promise<T>;
const del = (path: string) => fetch(`${REST}/${path}`, { method: 'DELETE', headers: service });

const TOPIC = 'jo.income_tax';
const FACT = 'income_tax.registered';
const URL_ = 'https://test.example.jo/ai-s02';
const SUMMARY = 'TEST_ Fixture rule: a registered business files the TEST_ annual return.';
type FactRow = { org_id: string; fact_key: string; value: unknown; status: string; source: string };
let saved: FactRow[] = [];

async function setFact(status: string, value: unknown) {
  await fetch(`${REST}/sme_profile_facts?on_conflict=org_id,fact_key`, {
    method: 'POST', headers: { ...service, Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify([{ org_id: ORG_A, fact_key: FACT, status, value, source: 'owner' }]),
  });
}

async function removeRule() {
  for (const { id } of await rest<Array<{ id: string }>>(`legal_topics?code=eq.${TOPIC}&select=id`)) {
    await del(`sme_obligations?topic_id=eq.${id}`);
    await del(`sme_applicability_evaluations?topic_id=eq.${id}`);
    for (const v of await rest<Array<{ id: string }>>(`legal_rule_versions?topic_id=eq.${id}&select=id`)) {
      await del(`sme_outbox?event_type=eq.ApplicabilityEvaluated&payload->>ruleVersionId=eq.${v.id}`);
    }
    await del(`legal_rule_versions?topic_id=eq.${id}&summary_en=like.TEST_*`);
  }
  await del(`sme_actions?org_id=eq.${ORG_A}&dedupe_key=eq.compliance:${TOPIC}`);
  await del(`legal_sources?official_url=eq.${encodeURIComponent(URL_)}`);
}

async function cleanUp() {
  if (!KEY) return;
  await del(`ai_answer_traces?org_id=eq.${ORG_A}`);
  await del(`ai_conversations?org_id=eq.${ORG_A}`);
  await del('sme_rate_limits?subject=like.assistant:*');
  await removeRule();
}

async function ask(page: Page, question: string, index: number) {
  await page.getByRole('textbox').fill(question);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  const answer = page.getByTestId('ask-answer').nth(index);
  await expect(answer).toBeVisible({ timeout: 20_000 });
  return answer;
}

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(async () => {
  if (!KEY) return;
  await cleanUp();
  saved = await rest<FactRow[]>(`sme_profile_facts?org_id=eq.${ORG_A}&fact_key=eq.${FACT}&select=org_id,fact_key,value,status,source`);
  await rest('user_consents', { method: 'POST', body: JSON.stringify({ user_id: OWNER_A, org_id: ORG_A, purpose: 'ai_processing', document_version: 'draft-2026-11' }) });
});
test.afterAll(async () => {
  if (!KEY) return;
  await cleanUp();
  await del(`user_consents?user_id=eq.${OWNER_A}&org_id=eq.${ORG_A}&purpose=eq.ai_processing`);
  await del(`sme_profile_facts?org_id=eq.${ORG_A}&fact_key=eq.${FACT}`);
  if (saved.length) await fetch(`${REST}/sme_profile_facts`, { method: 'POST', headers: service, body: JSON.stringify(saved) });
});
test.beforeEach(async ({ page }) => {
  await forceEnglish({ page });
  await signIn(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await page.waitForURL(/\/sme\/dashboard/, { timeout: 15_000 });
});

test('AI-S02: what tax applies, only from reviewed rules', async ({ page }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  test.setTimeout(120_000);

  // Nothing published for tax: no answer from the model, a pointer to Compliance.
  await page.goto('/sme/ask');
  await page.getByRole('button', { name: 'What tax applies to me?' }).click();
  const none = page.getByTestId('ask-answer').first();
  await expect(none).toHaveAttribute('data-kind', 'no_verified_answer', { timeout: 20_000 });
  await expect(none).toContainText('No verified answer');
  await expect(none).toContainText('no reviewed rule covers it yet');
  await expect(none).not.toContainText('%');
  await expect(none.getByTestId('ask-next')).toHaveAttribute('href', '/sme/compliance');

  // A reviewed TEST_ rule comes into force; the business has not said whether it is registered.
  const [topic] = await rest<Array<{ id: string }>>(`legal_topics?code=eq.${TOPIC}&select=id`);
  const [source] = await rest<Array<{ id: string }>>('legal_sources', { method: 'POST', body: JSON.stringify({
    authority_en: 'TEST_ Authority', authority_ar: 'TEST_ جهة', title_en: 'TEST_ Income tax guide', title_ar: 'TEST_ دليل ضريبة الدخل',
    official_url: URL_, category: 'tax', review_state: 'approved', reviewed_by: OWNER_B, reviewed_at: new Date().toISOString(),
  }) });
  const [latest] = await rest<Array<{ version: number }>>(`legal_rule_versions?topic_id=eq.${topic.id}&select=version&order=version.desc&limit=1`);
  await rest('legal_rule_versions', { method: 'POST', body: JSON.stringify({
    topic_id: topic.id, version: (latest?.version ?? 0) + 1, state: 'published', effective_from: '2026-01-01', source_ids: [source.id],
    applicability: { all: [{ fact: FACT, op: 'eq', value: true }] },
    summary_en: SUMMARY, summary_ar: 'TEST_ قاعدة تجريبية: النشاط المسجّل يقدّم الإقرار السنوي التجريبي.',
    interpretation_en: 'TEST_ Reviewer note.', interpretation_ar: 'TEST_ ملاحظة المراجع.',
    author_id: OWNER_B, reviewer_id: OWNER_A, reviewer_name: 'TEST_ Reviewer', approved_at: new Date().toISOString(),
    published_by: OWNER_A, published_at: new Date().toISOString(),
  }) });
  await setFact('needs_confirmation', null);

  const question = await ask(page, 'What tax applies to me?', 1);
  await expect(question).toHaveAttribute('data-kind', 'question');
  await expect(question).toContainText('Is the business registered for income tax?');
  await expect(question).not.toContainText(SUMMARY);

  // Answered: the reviewer's summary, citing the approved source; no rate it was not given.
  await setFact('known', true);
  const answer = await ask(page, 'What tax applies to me?', 2);
  await expect(answer).toHaveAttribute('data-kind', 'answer');
  await expect(answer).toContainText(`According to the reviewed rule: ${SUMMARY}`);
  await expect(answer).not.toContainText('%');
  await answer.getByTestId('ask-sources').click();
  const drawer = page.getByTestId('sources-drawer');
  const item = drawer.locator(`[data-testid="source-item"][data-id="legal:${TOPIC}"]`);
  await expect(item).toBeVisible();
  await expect(item.getByRole('link')).toHaveAttribute('href', URL_);

  const traces = await rest<Array<{ intent: string; citations: unknown[]; validation: Array<{ stage: string; passed: boolean }> }>>(
    `ai_answer_traces?org_id=eq.${ORG_A}&intent=eq.tax_info&order=created_at.desc&limit=1&select=intent,citations,validation`);
  expect(JSON.stringify(traces[0].citations)).toContain(`legal:${TOPIC}`);
  expect(traces[0].validation).toContainEqual(expect.objectContaining({ stage: 'regulatory', passed: true }));
});
