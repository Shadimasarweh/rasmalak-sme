/**
 * LRN-S01 (W3b-03, F2.10, LRN-03, LRN-04): with late receivables the dashboard recommends a
 * collections lesson; following it from the filtered receivables view into the lesson and its
 * calculator, and back, restores the original filters and changes no data. An alert links to its
 * lesson, and the lesson returns the reader to that alert.
 */
import { test, expect } from '@playwright/test';
import { forceEnglish, signIn } from '../helpers';

const ORG_A = '00000000-0000-4000-a000-00000000000a';
const OWNER_A = 'a0000000-0000-4000-a000-000000000001';
const REST = `${process.env.SUPABASE_URL}/rest/v1`;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const service = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=representation' };
const rest = async <T>(path: string, init?: RequestInit): Promise<T> => (await fetch(`${REST}/${path}`, { headers: service, ...init })).json() as Promise<T>;
const SLUG = 'test-lrn-s01-collections';
const TITLE = 'TEST_ Getting late invoices paid';

const ammanToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function removeLesson() {
  if (!KEY) return;
  for (const { id } of await rest<Array<{ id: string }>>(`content_items?slug=eq.${SLUG}&select=id`)) {
    await fetch(`${REST}/lesson_progress?item_id=eq.${id}`, { method: 'DELETE', headers: service });
    await fetch(`${REST}/content_versions?item_id=eq.${id}`, { method: 'DELETE', headers: service });
    await fetch(`${REST}/content_items?id=eq.${id}`, { method: 'DELETE', headers: service });
  }
}

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(async () => {
  if (!KEY) return;
  await removeLesson();
  // TEST_ fixture content, published directly: never seeded anywhere but the test database.
  const [item] = await rest<Array<{ id: string }>>('content_items', { method: 'POST', body: JSON.stringify({
    slug: SLUG, kind: 'lesson', level: 'beginner', topic_tags: ['cash'], competency_tags: ['collections'], tool_codes: ['working_capital'], created_by: OWNER_A,
  }) });
  await rest('content_versions', { method: 'POST', body: JSON.stringify({
    item_id: item.id, version: 1, locale: 'en', state: 'published', published_at: new Date().toISOString(), author_id: OWNER_A,
    title: TITLE, summary: 'TEST_ Follow up on overdue invoices before they become a cash problem.', est_minutes: 5,
    body: { sections: [{ id: 's1', title: 'Follow up early', blocks: [{ type: 'p', text: 'TEST_ Remind the customer on the due date.' }] }] },
  }) });
});
test.afterAll(removeLesson);
test.beforeEach(async ({ page }) => {
  await forceEnglish({ page });
  await signIn(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await page.waitForURL(/\/sme\/dashboard/, { timeout: 15_000 });
});

test('late receivables lead to a collections lesson and back, with nothing changed', async ({ page, request }) => {
  test.skip(!KEY || !process.env.CRON_SECRET, 'Needs the local seed, the service key and CRON_SECRET');
  test.setTimeout(120_000);
  const run = Date.now().toString(36);
  const startedAt = new Date().toISOString();
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('rasmalak-auth')!).access_token as string);
  const headers = (key: string) => ({ Authorization: `Bearer ${token}`, 'x-org-id': ORG_A, 'idempotency-key': `${key}-${run}` });

  const customer = `Slow Payer ${run}`;
  const [company] = await rest<Array<{ id: string }>>('crm_companies', { method: 'POST', body: JSON.stringify({ org_id: ORG_A, name: customer, created_by: OWNER_A }) });
  const today = ammanToday();
  const created = await request.post('/api/sme/v1/invoices', {
    headers: headers('inv'),
    data: {
      customer_company_id: company.id, issue_date: addDays(today, -45), due_date: addDays(today, -15), status: 'open',
      lines: [{ description: 'Catering', quantity: '1', unit_price_minor: '640000', tax_rate_bp: 0 }],
      expected: { subtotal_minor: '640000', tax_minor: '0', total_minor: '640000' },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const invoice = (await created.json()) as { invoice_id: string };
  const snapshot = async () => ({
    invoice: await rest<unknown[]>(`sme_invoices?id=eq.${invoice.invoice_id}&select=status,total_minor,status_changed_at`),
    balance: await rest<unknown[]>(`sme_invoice_balances?invoice_id=eq.${invoice.invoice_id}&select=allocated_minor,outstanding_minor,derived_status`),
  });

  try {
    expect((await request.get('/api/cron/sme-daily', { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } })).ok()).toBe(true);
    const before = await snapshot();
    const calcsBefore = await rest<unknown[]>(`sme_calculation_records?org_id=eq.${ORG_A}&select=id`);

    // The dashboard recommends the collections lesson, and says why.
    await page.goto('/sme/dashboard');
    const card = page.getByTestId('home-lesson');
    await expect(card.getByRole('link', { name: TITLE })).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText('Customers are paying you late');

    // From the receivables view, filtered to late invoices, to the lesson...
    await page.goto('/sme/money/receivables?status=overdue');
    await expect(page.getByRole('combobox', { name: 'Status' })).toHaveValue('overdue');
    await page.getByTestId('receivables-lesson-hint').getByRole('link').click();
    await expect(page).toHaveURL(/\/sme\/learn\/test-lrn-s01-collections\?from=view%3Areceivables&return=%2Fsme%2Fmoney%2Freceivables%3Fstatus%3Doverdue/);
    await expect(page.getByRole('heading', { name: TITLE })).toBeVisible({ timeout: 15_000 });

    // ...to its calculator, where nothing is filled in until the reader asks...
    await page.getByTestId('lesson-try-it').getByRole('link', { name: 'Working capital' }).click();
    await expect(page.getByTestId('calc-from-lesson')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Use my business figures' })).toBeVisible();
    await expect(page.getByLabel('Cash and bank balances')).toHaveValue('');

    // ...and back the same way, to the original filters.
    await page.getByRole('link', { name: 'Back to the lesson' }).click();
    await expect(page.getByRole('heading', { name: TITLE })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('link', { name: 'Back to where you were' }).click();
    await expect(page).toHaveURL(/\/sme\/money\/receivables\?status=overdue$/);
    await expect(page.getByRole('combobox', { name: 'Status' })).toHaveValue('overdue');

    // Nothing changed on the way.
    expect(await snapshot()).toEqual(before);
    expect(await rest<unknown[]>(`sme_calculation_records?org_id=eq.${ORG_A}&select=id`)).toHaveLength(calcsBefore.length);
    const events = await rest<Array<{ event_name: string; props: Record<string, unknown> }>>(
      `sme_product_events?org_id=eq.${ORG_A}&user_id=eq.${OWNER_A}&event_name=eq.LessonActionOpened&created_at=gte.${encodeURIComponent(startedAt)}&select=event_name,props`);
    expect(events).toContainEqual({ event_name: 'LessonActionOpened', props: { tool: 'working_capital', from_alert: false } });
  } finally {
    await request.post(`/api/sme/v1/invoices/${invoice.invoice_id}/status`, { headers: headers('void'), data: { to: 'void', reason: 'LRN-S01 cleanup' } });
  }
});

test('an alert links to its lesson, and the lesson returns to the alert', async ({ page, request }) => {
  test.skip(!KEY || !process.env.CRON_SECRET, 'Needs the local seed, the service key and CRON_SECRET');
  test.setTimeout(120_000);
  const run = Date.now().toString(36);
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('rasmalak-auth')!).access_token as string);
  const headers = (key: string) => ({ Authorization: `Bearer ${token}`, 'x-org-id': ORG_A, 'idempotency-key': `${key}-${run}` });

  const customer = `Alert Payer ${run}`;
  const [company] = await rest<Array<{ id: string }>>('crm_companies', { method: 'POST', body: JSON.stringify({ org_id: ORG_A, name: customer, created_by: OWNER_A }) });
  const today = ammanToday();
  const created = await request.post('/api/sme/v1/invoices', {
    headers: headers('inv'),
    data: {
      customer_company_id: company.id, issue_date: addDays(today, -40), due_date: addDays(today, -10), status: 'open',
      lines: [{ description: 'Pastry', quantity: '1', unit_price_minor: '210000', tax_rate_bp: 0 }],
      expected: { subtotal_minor: '210000', tax_minor: '0', total_minor: '210000' },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const invoice = (await created.json()) as { invoice_id: string };

  try {
    expect((await request.get('/api/cron/sme-daily', { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } })).ok()).toBe(true);
    await page.goto('/sme/money/actions');
    const alert = page.getByTestId('action-card').filter({ hasText: customer });
    await expect(alert).toBeVisible({ timeout: 30_000 });
    const alertId = (await alert.getAttribute('id'))!;

    await alert.getByRole('link', { name: 'Learn how' }).click();
    await expect(page.getByRole('heading', { name: TITLE })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Opened from an alert')).toBeVisible();

    await page.getByRole('link', { name: 'Back to where you were' }).click();
    await expect(page).toHaveURL(new RegExp(`/sme/money/actions#${alertId}$`));
    await expect(page.locator(`#${alertId}`)).toBeInViewport({ timeout: 15_000 });
  } finally {
    await request.post(`/api/sme/v1/invoices/${invoice.invoice_id}/status`, { headers: headers('void'), data: { to: 'void', reason: 'LRN-S01 cleanup' } });
  }
});
