/**
 * CMP-S02 (W3b-04, F5.01, F5.15, CMP-03, CMP-05): a rules admin publishes a future-dated
 * amendment. The version in force stays in force until the amendment's date, both versions stay
 * readable with their source, reviewer and dates, and every SME organization is flagged for
 * re-evaluation on that date. Nothing is rewritten retroactively. Uses a TEST_ topic and source.
 */
import { test, expect } from '@playwright/test';
import { forceEnglish, signIn } from '../helpers';

const OWNER_A = 'a0000000-0000-4000-a000-000000000001';
const OWNER_B = 'b0000000-0000-4000-b000-000000000001';
const REST = `${process.env.SUPABASE_URL}/rest/v1`;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const service = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=representation' };
const rest = async <T>(path: string, init?: RequestInit): Promise<T> => (await fetch(`${REST}/${path}`, { headers: service, ...init })).json() as Promise<T>;
const del = (path: string) => fetch(`${REST}/${path}`, { method: 'DELETE', headers: service });

const CODE = 'test.cmp_s02';
const URL_ = 'https://test.example.jo/cmp-s02';
const ammanToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });

let amendmentId = '';
const amendmentFrom = addDays(ammanToday(), 30);

async function removeFixtures() {
  if (!KEY) return;
  for (const { id } of await rest<Array<{ id: string }>>(`legal_topics?code=eq.${CODE}&select=id`)) {
    for (const v of await rest<Array<{ id: string }>>(`legal_rule_versions?topic_id=eq.${id}&select=id`)) {
      await del(`sme_outbox?event_type=eq.RulePublished&payload->>ruleVersionId=eq.${v.id}`);
    }
    await del(`legal_rule_versions?topic_id=eq.${id}`);
    await del(`legal_topics?id=eq.${id}`);
  }
  await del(`legal_sources?official_url=eq.${encodeURIComponent(URL_)}`);
  await del(`platform_staff?user_id=eq.${OWNER_A}`);
}

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(async () => {
  if (!KEY) return;
  await removeFixtures();
  // TEST_ fixtures written directly: version 1 in force since January, an approved amendment
  // waiting for a rules admin, and the signed-in owner made a rules admin for this test only.
  const [topic] = await rest<Array<{ id: string }>>('legal_topics', { method: 'POST', body: JSON.stringify({
    code: CODE, domain: 'other', title_en: 'TEST_ Amended rule', title_ar: 'TEST_ قاعدة معدّلة', sort_order: 999,
  }) });
  const [source] = await rest<Array<{ id: string }>>('legal_sources', { method: 'POST', body: JSON.stringify({
    authority_en: 'TEST_ Authority', authority_ar: 'TEST_ جهة', title_en: 'TEST_ Official notice', title_ar: 'TEST_ إشعار رسمي',
    official_url: URL_, category: 'other', review_state: 'approved', reviewed_by: OWNER_B, reviewed_at: new Date().toISOString(),
  }) });
  const version = (n: number, from: string, state: string, summary: string) => ({
    topic_id: topic.id, version: n, state, effective_from: from, applicability: { all: [] }, source_ids: [source.id],
    summary_en: summary, summary_ar: `TEST_ ${summary}`, author_id: OWNER_B, reviewer_id: OWNER_A, reviewer_name: 'TEST_ Reviewer',
    approved_at: new Date().toISOString(), ...(state === 'published' ? { published_by: OWNER_A, published_at: new Date().toISOString() } : {}),
  });
  await rest('legal_rule_versions', { method: 'POST', body: JSON.stringify(version(1, '2026-01-01', 'published', 'TEST_ The original rule.')) });
  const [amendment] = await rest<Array<{ id: string }>>('legal_rule_versions', { method: 'POST', body: JSON.stringify(
    { ...version(2, amendmentFrom, 'approved', 'TEST_ The amended rule.'), change_note: 'TEST_ Amendment' }) });
  amendmentId = amendment.id;
  await rest('platform_staff', { method: 'POST', body: JSON.stringify({ user_id: OWNER_A, roles: ['rules_admin'] }) });
});
test.afterAll(removeFixtures);
test.beforeEach(async ({ page }) => {
  await forceEnglish({ page });
  await signIn(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await page.waitForURL(/\/sme\/dashboard/, { timeout: 15_000 });
});

test('CMP-S02: a future-dated amendment leaves the current version in force until its date', async ({ page }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');

  // Before: version 1 in force, with its source, reviewer and dates.
  await page.goto(`/sme/compliance/topics/${CODE}`);
  const current = page.getByTestId('topic-current');
  await expect(current).toHaveAttribute('data-version', '1');
  await expect(current).toContainText('TEST_ The original rule.');
  await expect(current).toContainText(`From ${longDate('2026-01-01')}`);
  await expect(current.getByRole('link', { name: 'TEST_ Official notice' })).toHaveAttribute('href', URL_);
  await expect(page.getByTestId('topic-reviewer')).toContainText('Reviewed by TEST_ Reviewer');
  await expect(page.getByTestId('topic-next')).toHaveCount(0);

  // The rules admin publishes the approved amendment.
  await page.goto(`/sme/staff/rules/versions/${amendmentId}`);
  await expect(page.getByText('Approved', { exact: true })).toBeVisible();
  await expect(page.getByTestId('rule-diff')).toContainText(`"effective_from": "${amendmentFrom}"`);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published', { exact: true })).toBeVisible();

  // After: version 1 is still in force and ends the day before the amendment; both are readable.
  await page.goto(`/sme/compliance/topics/${CODE}`);
  await expect(current).toHaveAttribute('data-version', '1');
  await expect(current).toContainText(`From ${longDate('2026-01-01')} to ${longDate(addDays(amendmentFrom, -1))}`);
  await expect(page.getByTestId('topic-next')).toContainText(`A new version takes effect on ${longDate(amendmentFrom)}`);
  const history = page.getByTestId('topic-history-version');
  await expect(history).toHaveCount(2);
  await expect(history.filter({ hasText: 'Scheduled' })).toContainText('TEST_ The amended rule.');
  await expect(history.filter({ hasText: 'Scheduled' })).toContainText('What changed: TEST_ Amendment');

  await page.goto('/sme/compliance/topics');
  await expect(page.locator(`[data-code="${CODE}"]`)).toContainText(`Changes on ${longDate(amendmentFrom)}`);

  // Every SME organization is flagged for re-evaluation on the amendment's date, not before.
  const flagged = await rest<Array<{ available_at: string }>>(
    `sme_outbox?event_type=eq.RulePublished&payload->>ruleVersionId=eq.${amendmentId}&select=available_at`);
  expect(flagged.length).toBeGreaterThan(0);
  for (const row of flagged) expect(new Date(row.available_at).getTime()).toBeGreaterThan(Date.now());

  // Publishing again is refused: published versions never change.
  await page.goto(`/sme/staff/rules/versions/${amendmentId}`);
  await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0);
});
