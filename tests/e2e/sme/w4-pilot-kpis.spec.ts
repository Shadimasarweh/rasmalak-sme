/**
 * Wave 4 (blueprint §13): the pilot KPIs are for Rasmalak staff only. They show counts and
 * percentages, never a business's name or amounts, and hide any figure that fewer than five
 * businesses stand behind, which with the local seed is every figure. The figures themselves are
 * checked against hand-worked fixtures in pgTAP (supabase/tests/290_pilot_kpis.sql).
 */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { forceEnglish, signIn } from '../helpers';

const OWNER_A = 'a0000000-0000-4000-a000-000000000001';
const ORG_A = '00000000-0000-4000-a000-00000000000a';
const REST = `${process.env.SUPABASE_URL}/rest/v1`;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const service = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=minimal' };

const ammanToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const notStaff = () => fetch(`${REST}/platform_staff?user_id=eq.${OWNER_A}`, { method: 'DELETE', headers: service });
async function makeStaff() {
  await notStaff();
  const res = await fetch(`${REST}/platform_staff`, { method: 'POST', headers: service, body: JSON.stringify({ user_id: OWNER_A, roles: ['content_editor'] }) });
  expect(res.ok).toBe(true);
}

let token = '';
const kpis = (request: APIRequestContext, query: string) =>
  request.get(`/api/staff/v1/pilot${query}`, { headers: { Authorization: `Bearer ${token}` } });

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(async () => { if (KEY) await notStaff(); });
test.afterAll(async () => { if (KEY) await notStaff(); });
test.beforeEach(async ({ page }: { page: Page }) => {
  await forceEnglish({ page });
  await signIn(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await page.waitForURL(/\/sme\/dashboard/, { timeout: 15_000 });
  token = await page.evaluate(() => JSON.parse(localStorage.getItem('rasmalak-auth')!).access_token as string);
});

test('an owner who is not staff cannot see the pilot KPIs', async ({ page, request }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  const today = ammanToday();
  const refused = await kpis(request, `?from=${addDays(today, -27)}&to=${today}`);
  expect(refused.status()).toBe(403);
  expect((await refused.json() as { error: { code: string } }).error.code).toBe('ACCESS_DENIED');

  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Pilot KPIs' })).toHaveCount(0);
  await page.goto('/sme/staff/pilot');
  await expect(page.locator('[data-state="denied"]')).toHaveText('Only Rasmalak staff can see the pilot KPIs.');
  await expect(page.getByTestId('pilot-kpis')).toHaveCount(0);
});

test('staff see the eight KPIs with their basis, no business named, and small groups hidden', async ({ page, request }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  await makeStaff();
  const today = ammanToday();

  expect((await kpis(request, `?from=${today}`)).status()).toBe(422);
  const future = await kpis(request, `?from=${today}&to=${addDays(today, 1)}`);
  expect(future.status()).toBe(422);
  expect((await future.json() as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');

  const res = await kpis(request, `?from=${addDays(today, -27)}&to=${today}`);
  expect(res.status()).toBe(200);
  const raw = await res.text();
  expect(JSON.parse(raw).kpis.version).toBe('pilot-kpi-v1-proposed');
  // Counts and percentages only: no organization, no name, no amount field.
  for (const leak of [ORG_A, OWNER_A, 'Org A', 'Org B', '_minor', 'amount']) expect(raw).not.toContain(leak);

  await page.reload();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Pilot KPIs' }).click();
  await page.waitForURL(/\/sme\/staff\/pilot$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Pilot KPIs' })).toBeVisible();
  const board = page.getByTestId('pilot-kpis');
  await expect(board.locator('section[data-testid^="pilot-kpi-"]')).toHaveCount(8);
  for (const title of ['Activation', 'Data trust', 'Useful financial action', 'Forecast reliability', 'Grounded answers',
    'Weekly return for a reason', 'Compliance accuracy', 'Support burden']) {
    await expect(board.getByRole('heading', { level: 2, name: title })).toBeVisible();
  }
  await expect(page.getByTestId('pilot-basis')).toContainText('pilot-kpi-v1-proposed');

  // The seed has two Jordanian businesses, so every figure is hidden or has no data yet.
  await expect(page.getByRole('status').filter({ hasText: 'Some figures are hidden' })).toBeVisible();
  await expect(board.locator('[data-testid="pilot-figure"][data-status="measured"]')).toHaveCount(0);
  await expect(page.getByTestId('pilot-kpi-support').getByText('Hidden: fewer than 5 businesses').first()).toBeVisible();
  await expect(page.getByTestId('pilot-kpi-compliance').getByText('Needs expert review')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('Org A Trading');

  // How each figure is measured is one click away.
  await page.getByTestId('pilot-kpi-activation').getByText('How it is measured').click();
  await expect(page.getByTestId('pilot-kpi-activation')).toContainText('within its first 7 days');

  const longer = page.waitForResponse(r => r.url().includes(`/api/staff/v1/pilot?from=${addDays(today, -90)}&to=${today}`) && r.ok());
  await page.getByRole('button', { name: 'Last 13 weeks' }).click();
  await longer;
  await expect(page.getByRole('button', { name: 'Last 13 weeks' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('pilot-kpis')).toBeVisible();
});

test('the pilot KPIs read right to left in Arabic', async ({ page }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  await makeStaff();
  // Registered after forceEnglish, so it runs last on every load.
  await page.addInitScript(() => localStorage.setItem('rasmalak-storage', JSON.stringify({ state: { language: 'ar', theme: 'light' } })));
  await page.goto('/sme/staff/pilot');
  await expect(page.getByRole('heading', { level: 1, name: 'مؤشرات المرحلة التجريبية' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByTestId('pilot-kpis').getByRole('heading', { level: 2, name: 'التفعيل' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'آخر ٤ أسابيع' })).toHaveAttribute('aria-pressed', 'true');
});
