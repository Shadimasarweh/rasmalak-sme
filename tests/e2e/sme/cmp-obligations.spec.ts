/**
 * W3b-06 (F5.08, CMP-02, CMP-04): a reviewed rule that applies adds a checklist item on the rule's
 * own date, which the owner confirms; the owner adds items of their own. Reminders go out only for
 * confirmed dates from the rule or the owner, never for estimates. Marking an item done is the
 * owner's record: it confirms nothing with an authority and marks no filing done anywhere.
 * Uses a TEST_ fixture rule.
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

const CODE = 'test.obligations';
const URL_ = 'https://test.example.jo/obligations-e2e';
const ammanToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });

// The rule's annual date: the 15th of the month after next, so it is never within a week.
const today = ammanToday();
const ruleMonth = ((Number(today.slice(5, 7)) + 1) % 12) + 1;
const ruleYear = Number(today.slice(0, 4)) + (ruleMonth < Number(today.slice(5, 7)) ? 1 : 0);
const ruleDue = `${ruleYear}-${String(ruleMonth).padStart(2, '0')}-15`;

async function removeFixtures() {
  if (!KEY) return;
  await del(`sme_obligations?org_id=eq.${ORG_A}&title_custom=like.TEST_*`);
  await del(`crm_notifications?org_id=eq.${ORG_A}&type=eq.sme_obligation`);
  await del(`sme_actions?org_id=eq.${ORG_A}&dedupe_key=eq.compliance:${CODE}`);
  for (const { id } of await rest<Array<{ id: string }>>(`legal_topics?code=eq.${CODE}&select=id`)) {
    await del(`sme_obligations?topic_id=eq.${id}`);
    await del(`sme_applicability_evaluations?topic_id=eq.${id}`);
    await del(`legal_rule_versions?topic_id=eq.${id}`);
    await del(`legal_topics?id=eq.${id}`);
  }
  await del(`legal_sources?official_url=eq.${encodeURIComponent(URL_)}`);
}

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(async () => {
  if (!KEY) return;
  await removeFixtures();
  const [topic] = await rest<Array<{ id: string }>>('legal_topics', { method: 'POST', body: JSON.stringify({
    code: CODE, domain: 'other', title_en: 'TEST_ Annual return fixture', title_ar: 'TEST_ إقرار سنوي تجريبي', sort_order: 1,
  }) });
  const [source] = await rest<Array<{ id: string }>>('legal_sources', { method: 'POST', body: JSON.stringify({
    authority_en: 'TEST_ Authority', authority_ar: 'TEST_ جهة', title_en: 'TEST_ Official notice', title_ar: 'TEST_ إشعار رسمي',
    official_url: URL_, category: 'other', review_state: 'approved', reviewed_by: OWNER_B, reviewed_at: new Date().toISOString(),
  }) });
  await rest('legal_rule_versions', { method: 'POST', body: JSON.stringify({
    topic_id: topic.id, version: 1, state: 'published', effective_from: '2026-01-01', source_ids: [source.id], applicability: { all: [] },
    obligation_template: { title_en: 'TEST_ Annual return', title_ar: 'TEST_ الإقرار السنوي', priority: 'high', schedule: { kind: 'annual', month: ruleMonth, day: 15 } },
    summary_en: 'TEST_ Fixture rule with a dated item.', summary_ar: 'TEST_ قاعدة تجريبية ببند مؤرخ.',
    author_id: OWNER_B, reviewer_id: OWNER_A, reviewer_name: 'TEST_ Reviewer', approved_at: new Date().toISOString(),
    published_by: OWNER_A, published_at: new Date().toISOString(),
  }) });
});
test.afterAll(removeFixtures);
test.beforeEach(async ({ page }) => {
  await forceEnglish({ page });
  await signIn(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await page.waitForURL(/\/sme\/dashboard/, { timeout: 15_000 });
});

test('a rule’s dated item is confirmed, reminded and done without confirming anything with an authority', async ({ page, request }) => {
  test.skip(!KEY || !process.env.CRON_SECRET, 'Needs the local seed, the service key and CRON_SECRET');
  test.setTimeout(120_000);

  // From "What applies to me": the rule applies and its reviewer gave a dated item.
  await page.goto('/sme/compliance');
  const card = page.locator(`[data-testid="applicability-topic"][data-code="${CODE}"]`);
  await expect(card).toHaveAttribute('data-result', 'applies');
  await expect(card).toContainText('Checklist item: TEST_ Annual return');
  await card.getByRole('button', { name: 'Add to my checklist' }).click();
  await page.waitForURL(/\/sme\/compliance\/checklist#obligation-/);

  const item = page.locator('[data-testid="obligation"]', { hasText: 'TEST_ Annual return' });
  await expect(item).toHaveAttribute('data-status', 'needs_confirmation');
  await expect(item).toContainText(`Due ${longDate(ruleDue)}`);
  await expect(item).toContainText('Date from a reviewed rule');
  await expect(item).toContainText('Reminders start once you confirm the date');
  await expect(page.getByRole('heading', { name: 'TEST_ Authority' })).toBeVisible();

  await item.getByRole('button', { name: 'Confirm the date' }).click();
  await item.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(item).toHaveAttribute('data-status', 'scheduled');
  await expect(item).toContainText('Reminders: 7 days before and 1 day before');

  // The owner's own items: a date they set, and an estimate.
  const tomorrow = addDays(today, 1);
  for (const [title, basis] of [['TEST_ Renew the licence', 'Date you set'], ['TEST_ Estimated inspection', 'Estimate']] as const) {
    await page.getByRole('button', { name: 'Add your own item' }).click();
    const form = page.getByTestId('obligation-add');
    await form.getByLabel('What to do').fill(title);
    await form.getByLabel('Date (optional)').fill(tomorrow);
    await form.getByLabel('This date is').selectOption({ label: basis });
    await form.getByRole('button', { name: 'Add to checklist' }).click();
    await expect(page.locator('[data-testid="obligation"]', { hasText: title })).toBeVisible();
  }
  const estimate = page.locator('[data-testid="obligation"]', { hasText: 'TEST_ Estimated inspection' });
  await expect(estimate).toHaveAttribute('data-basis', 'estimated');
  await expect(estimate).toContainText('No reminders for an estimate');

  // Reminders: tomorrow's dated item, not the estimate, and not the rule's item weeks away.
  expect((await request.get('/api/cron/sme-daily', { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } })).ok()).toBe(true);
  const sent = await rest<Array<{ title: string }>>(`crm_notifications?org_id=eq.${ORG_A}&user_id=eq.${OWNER_A}&type=eq.sme_obligation&select=title`);
  expect(sent.map(n => n.title)).toEqual([expect.stringMatching(/^TEST_ Renew the licence: due tomorrow \(.+\)$/)]);

  // Done is the owner's record only.
  await item.getByRole('button', { name: 'Mark done' }).click();
  await item.getByLabel('Note (optional)').fill('TEST_ sent by our accountant');
  await item.getByRole('button', { name: 'Mark done' }).click();
  await page.getByRole('tab', { name: 'Done' }).click();
  const done = page.locator('[data-testid="obligation"]', { hasText: 'TEST_ Annual return' });
  await expect(done).toHaveAttribute('data-status', 'completed');
  await expect(done.getByTestId('obligation-done')).toContainText('Marked done by you. This does not confirm anything with the authority.');
  await expect(page.getByText(/filed|compliant/i)).toHaveCount(0);

  await page.goto('/sme/compliance');
  await expect(card).toHaveAttribute('data-result', 'applies');
  await expect(card).toContainText('Applies to you');

  // The calendar lists the dated items, the estimate labelled as one.
  await page.goto('/sme/compliance/calendar');
  await page.getByRole('tab', { name: 'List' }).click();
  const list = page.getByTestId('calendar-list');
  await expect(list).toContainText('TEST_ Renew the licence');
  await expect(list).toContainText('TEST_ Estimated inspection');
  await expect(list.locator('li', { hasText: 'TEST_ Estimated inspection' })).toContainText('Estimate');
  await expect(list.locator('li', { hasText: 'TEST_ Annual return' })).toContainText('Done by you');
});
