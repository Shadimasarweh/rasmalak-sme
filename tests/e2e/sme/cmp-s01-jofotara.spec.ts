/**
 * CMP-S01 (W3b-05, CMP-01): a company registered for income tax but unsure of its JoFotara
 * status gets "needs your answers", the reviewer's checklist and sources, and is never shown as
 * meeting the rule. Answering the open question settles it, and the worker records the result and
 * raises an action. Uses a TEST_ fixture rule, not reviewed Jordanian content.
 */
import { test, expect } from '@playwright/test';
import { forceEnglish, signIn } from '../helpers';

const ORG_A = '00000000-0000-4000-a000-00000000000a';
const OWNER_A = 'a0000000-0000-4000-a000-000000000001';
const OWNER_B = 'b0000000-0000-4000-b000-000000000001';
const REST = `${process.env.SUPABASE_URL}/rest/v1`;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const service = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=representation' };
const rest = async <T>(path: string, init?: RequestInit): Promise<T> => (await fetch(`${REST}/${path}`, { headers: service, ...init })).json() as Promise<T>;
const del = (path: string) => fetch(`${REST}/${path}`, { method: 'DELETE', headers: service });

const CODE = 'test.cmp_s01';
const URL_ = 'https://test.example.jo/cmp-s01';
const FACTS = ['income_tax.registered', 'jofotara.status'];
type FactRow = { org_id: string; fact_key: string; value: unknown; status: string; source: string };
let saved: FactRow[] = [];

async function setFacts(rows: Array<Omit<FactRow, 'org_id' | 'source'>>) {
  await fetch(`${REST}/sme_profile_facts?on_conflict=org_id,fact_key`, {
    method: 'POST', headers: { ...service, Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify(rows.map(r => ({ ...r, org_id: ORG_A, source: 'owner' }))),
  });
}

async function removeFixtures() {
  if (!KEY) return;
  await del(`sme_actions?org_id=eq.${ORG_A}&dedupe_key=eq.compliance:${CODE}`);
  for (const { id } of await rest<Array<{ id: string }>>(`legal_topics?code=eq.${CODE}&select=id`)) {
    await del(`sme_applicability_evaluations?topic_id=eq.${id}`);
    for (const v of await rest<Array<{ id: string }>>(`legal_rule_versions?topic_id=eq.${id}&select=id`)) {
      await del(`sme_outbox?event_type=eq.ApplicabilityEvaluated&payload->>ruleVersionId=eq.${v.id}`);
    }
    await del(`legal_rule_versions?topic_id=eq.${id}`);
    await del(`legal_topics?id=eq.${id}`);
  }
  await del(`legal_sources?official_url=eq.${encodeURIComponent(URL_)}`);
}

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(async () => {
  if (!KEY) return;
  await removeFixtures();
  // The onboarding test deletes Org A's profile, so profile versions, and with them the dedupe keys
  // of BusinessProfileUpdated, repeat within a run. Its leftover events would swallow ours.
  await del(`sme_outbox?org_id=eq.${ORG_A}&event_type=eq.BusinessProfileUpdated`);
  saved = await rest<FactRow[]>(`sme_profile_facts?org_id=eq.${ORG_A}&fact_key=in.(${FACTS.join(',')})&select=org_id,fact_key,value,status,source`);
  const [topic] = await rest<Array<{ id: string }>>('legal_topics', { method: 'POST', body: JSON.stringify({
    code: CODE, domain: 'einvoicing', title_en: 'TEST_ E-invoicing fixture', title_ar: 'TEST_ فوترة تجريبية', sort_order: 1,
  }) });
  const [source] = await rest<Array<{ id: string }>>('legal_sources', { method: 'POST', body: JSON.stringify({
    authority_en: 'TEST_ Authority', authority_ar: 'TEST_ جهة', title_en: 'TEST_ E-invoicing manual', title_ar: 'TEST_ دليل الفوترة',
    official_url: URL_, category: 'einvoicing', review_state: 'approved', reviewed_by: OWNER_B, reviewed_at: new Date().toISOString(),
  }) });
  await rest('legal_rule_versions', { method: 'POST', body: JSON.stringify({
    topic_id: topic.id, version: 1, state: 'published', effective_from: '2026-01-01', source_ids: [source.id],
    applicability: { all: [
      { fact: 'income_tax.registered', op: 'eq', value: true },
      { fact: 'jofotara.status', op: 'eq', value: 'registered_active' },
    ] },
    summary_en: 'TEST_ Fixture rule for the JoFotara scenario.', summary_ar: 'TEST_ قاعدة تجريبية لسيناريو جو فوترة.',
    interpretation_en: 'TEST_ Reviewer checklist, first step.\nTEST_ Reviewer checklist, second step.', interpretation_ar: 'TEST_ الخطوة الأولى.\nTEST_ الخطوة الثانية.',
    author_id: OWNER_B, reviewer_id: OWNER_A, reviewer_name: 'TEST_ Reviewer', approved_at: new Date().toISOString(),
    published_by: OWNER_A, published_at: new Date().toISOString(),
  }) });
  // Registered for income tax; JoFotara status "need to check".
  await setFacts([
    { fact_key: 'income_tax.registered', value: true, status: 'known' },
    { fact_key: 'jofotara.status', value: null, status: 'needs_confirmation' },
  ]);
});
test.afterAll(async () => {
  if (!KEY) return;
  await removeFixtures();
  await del(`sme_profile_facts?org_id=eq.${ORG_A}&fact_key=in.(${FACTS.join(',')})`);
  if (saved.length) await fetch(`${REST}/sme_profile_facts`, { method: 'POST', headers: service, body: JSON.stringify(saved) });
});
test.beforeEach(async ({ page }) => {
  await forceEnglish({ page });
  await signIn(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await page.waitForURL(/\/sme\/dashboard/, { timeout: 15_000 });
});

test('CMP-S01: unsure of JoFotara status means "needs your answers", never meeting the rule', async ({ page }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  test.setTimeout(90_000);

  await page.goto('/sme/compliance');
  const card = page.locator(`[data-testid="applicability-topic"][data-code="${CODE}"]`);
  await expect(card).toHaveAttribute('data-result', 'needs_confirmation');
  await expect(card).toContainText('Needs your answers');
  await expect(card).toContainText('Answer 1 question to find out.');
  await expect(card.locator('[data-fact="income_tax.registered"]')).toHaveAttribute('data-outcome', 'true');
  const open = card.locator('[data-fact="jofotara.status"]');
  await expect(open).toHaveAttribute('data-outcome', 'unknown');
  await expect(open).toContainText('Your answer: Need to check');
  // The reviewer's checklist and source, with dates.
  await expect(card).toContainText('TEST_ Reviewer checklist, first step.');
  await expect(card.getByRole('link', { name: 'TEST_ E-invoicing manual' })).toHaveAttribute('href', URL_);
  await expect(card).toContainText(/Reviewed on /);
  await expect(page.locator('[data-testid="applicability-topic"][data-result="applies"]')).toHaveCount(0);

  // Answering settles it, through the business profile.
  await open.getByRole('combobox').selectOption('registered_active');
  await open.getByRole('button', { name: 'Save answer' }).click();
  await expect(card).toHaveAttribute('data-result', 'applies');
  await expect(card).toContainText('Applies to you');
  const [fact] = await rest<Array<{ status: string; value: unknown }>>(`sme_profile_facts?org_id=eq.${ORG_A}&fact_key=eq.jofotara.status&select=status,value`);
  expect(fact).toEqual({ status: 'known', value: 'registered_active' });

  // The worker records the new result and raises one action for the topic.
  await expect.poll(async () => (await rest<Array<{ result: string }>>(
    `sme_applicability_evaluations?org_id=eq.${ORG_A}&superseded_at=is.null&select=result,legal_topics!inner(code)&legal_topics.code=eq.${CODE}`))[0]?.result,
  { timeout: 20_000 }).toBe('applies');
  await expect.poll(async () => (await rest<Array<{ title_key: string; status: string }>>(
    `sme_actions?org_id=eq.${ORG_A}&dedupe_key=eq.compliance:${CODE}&select=title_key,status`))[0],
  { timeout: 20_000 }).toEqual({ title_key: 'compliance.action.applies.title', status: 'open' });

  await page.goto('/sme/money/actions');
  await expect(page.getByText('TEST_ E-invoicing fixture: applies to your business')).toBeVisible();
});
