/**
 * W3b-09 (AI-02): the document screens, with the mock provider (AI_PROVIDER=mock). Test files
 * carry the reply the mock model gives as `TEST_EXTRACTION:<base64 JSON>` in a PDF comment.
 * - Upload asks for consent to read documents, then reads the file.
 * - A value read with low confidence must be ticked or corrected before anything is created
 *   (blueprint §11.2); confirmed, the document becomes a draft bill.
 * - A receipt is confirmed, then posted by the person to an account, for exactly its total.
 * - A question about the document is answered from its confirmed values.
 */
import { test, expect, type Page } from '@playwright/test';
import { forceEnglish, signIn } from '../helpers';

const ORG_A = '00000000-0000-4000-a000-00000000000a';
const OWNER_A = 'a0000000-0000-4000-a000-000000000001';
const REST = `${process.env.SUPABASE_URL}/rest/v1`;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const service = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=representation' };
const rest = async <T>(path: string, init?: RequestInit): Promise<T> => (await fetch(`${REST}/${path}`, { headers: service, ...init })).json() as Promise<T>;
const del = (path: string) => fetch(`${REST}/${path}`, { method: 'DELETE', headers: service });

const field = (value: string | null, confidence = 0.95) => ({ value, confidence });
const pdf = (reply: Record<string, unknown>, run: string) => Buffer.from(
  `%PDF-1.4\n% run ${run}\n% TEST_EXTRACTION:${Buffer.from(JSON.stringify(reply)).toString('base64')}\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`, 'latin1');
const reply = (over: Record<string, unknown>) => ({
  document_type: 'invoice', document_confidence: 'high',
  issuer_name: field('Al-Quds Packaging'), document_number: field('AQ-77'), issue_date: field('2026-11-20'), due_date: field('2026-12-20'),
  currency: field('JOD'), subtotal: field('100.000'), tax_amount: field('0.000'), total: field('100.000'),
  line_items: [{ description: 'Boxes', quantity: '1', unit_price: '100.000', amount: '100.000', confidence: 0.9 }],
  text: 'Al-Quds Packaging\nInvoice AQ-77\nTotal 100.000 JOD', ...over,
});

async function cleanUp() {
  if (!KEY) return;
  await del(`user_consents?user_id=eq.${OWNER_A}&org_id=eq.${ORG_A}&purpose=in.(document_processing,ai_processing)`);
  await del(`sme_rate_limits?subject=like.assistant:*`);
}

async function upload(page: Page, name: string, bytes: Buffer) {
  await page.goto('/sme/money/documents');
  await page.getByLabel('File (JPEG, PNG, WebP or PDF)').setInputFiles({ name, mimeType: 'application/pdf', buffer: bytes });
  await page.getByRole('button', { name: 'Upload and read' }).click();
}

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeEach(async ({ page }) => {
  await cleanUp();
  await forceEnglish({ page });
  await signIn(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await page.waitForURL(/\/sme\/dashboard/, { timeout: 15_000 });
});
test.afterAll(cleanUp);

test('a low-confidence total must be checked before the document becomes a draft bill', async ({ page }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  test.setTimeout(90_000);
  const run = Date.now().toString(36);
  const supplier = `Al-Quds Packaging ${run}`;
  const [company] = await rest<Array<{ id: string }>>('crm_companies', { method: 'POST', body: JSON.stringify({ org_id: ORG_A, name: supplier, created_by: OWNER_A }) });

  await upload(page, `bill-${run}.pdf`, pdf(reply({ total: field('100.000', 0.6) }), run));
  const consent = page.getByRole('region', { name: 'Allow Rasmalak to read your documents?' });
  await expect(consent).toBeVisible();
  await consent.getByRole('button', { name: 'Allow and read' }).click();
  await page.waitForURL(/\/sme\/money\/documents\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  const review = page.getByTestId('document-review');
  await expect(review).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('One value needs your check before anything is saved.')).toBeVisible();

  const total = page.getByTestId('document-field-total');
  await expect(total).toHaveAttribute('data-needs-check', 'true');
  await expect(total.getByText('Read with 60% confidence')).toBeVisible();
  await expect(page.getByTestId('document-field-subtotal')).not.toHaveAttribute('data-needs-check', 'true');
  await expect(page.getByTestId('document-preview').locator('object[type="application/pdf"]')).toBeVisible();

  await page.getByLabel('Supplier', { exact: true }).selectOption({ label: supplier });
  await page.getByRole('button', { name: 'Confirm and create a draft bill' }).click();
  await expect(review.getByRole('alert')).toHaveText('Check these values against the document first: Total.');
  expect(await rest<unknown[]>(`sme_bills?org_id=eq.${ORG_A}&supplier_company_id=eq.${company.id}&select=id`)).toEqual([]);

  await total.getByLabel('I checked the Total against the document').check();
  await expect(page.getByText('One value needs your check before anything is saved.')).toBeHidden();
  await page.getByRole('button', { name: 'Confirm and create a draft bill' }).click();
  const confirmed = page.getByTestId('document-confirmed');
  await expect(confirmed).toContainText('A draft bill was created from these values.', { timeout: 15_000 });
  await expect(page.getByTestId('document-stage')).toHaveText('Confirmed');
  await confirmed.getByRole('link', { name: 'Open the draft bill' }).click();
  await page.waitForURL(/\/sme\/money\/payables\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId('register-outstanding-amount')).toHaveText('JOD 100.000');
});

test('a receipt is posted by the person for its total, and questions use its confirmed values', async ({ page, request }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  test.setTimeout(90_000);
  const run = Date.now().toString(36);
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('rasmalak-auth')!).access_token as string);
  const created = await request.post('/api/sme/v1/accounts', {
    headers: { Authorization: `Bearer ${token}`, 'x-org-id': ORG_A, 'idempotency-key': `doc-acc-${run}` },
    data: { account: { kind: 'cash', name: `Till ${run}`, currency: 'JOD' } },
  });
  expect(created.status()).toBe(201);
  const accountId = (await created.json()).account_id as string;

  await rest('user_consents', { method: 'POST', body: JSON.stringify({ user_id: OWNER_A, org_id: ORG_A, purpose: 'document_processing', document_version: 'draft-2026-11' }) });
  await upload(page, `receipt-${run}.pdf`, pdf(reply({ document_type: 'receipt', subtotal: field('12.500'), total: field('12.500'), line_items: [] }), run));
  await page.waitForURL(/\/sme\/money\/documents\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  await expect(page.getByTestId('document-review')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('radio', { name: /A payment already made/ })).toBeChecked();
  await page.getByRole('button', { name: 'Confirm the values' }).click();
  await expect(page.getByTestId('document-confirmed')).toContainText('Kept for a payment.');

  const post = page.getByTestId('document-post');
  await post.getByLabel('Account').selectOption({ label: `Till ${run} (JOD)` });
  await post.getByRole('button', { name: 'Record JOD 12.500' }).click();
  await expect(page.getByTestId('document-confirmed')).toContainText('The payment was recorded from these values.');
  const [tx] = await rest<Array<{ amount_minor: number; source_kind: string; document_id: string }>>(
    `sme_transactions?account_id=eq.${accountId}&select=amount_minor,source_kind,document_id`);
  expect(tx).toMatchObject({ amount_minor: -12500, source_kind: 'document' });

  // Asked from the document, with consent to the assistant given in place.
  const ask = page.getByTestId('document-ask');
  await ask.getByLabel('For example: what is the total on this document?').fill('What is the total on this document?');
  await ask.getByRole('button', { name: 'Ask' }).click();
  await ask.getByRole('alertdialog').getByRole('button', { name: /allow/i }).click();
  await expect(ask.getByTestId('document-ask-answer')).toContainText('The total on this document is 12.500 JOD.');
  await expect(ask.getByText('From the confirmed values')).toBeVisible();
});

test('the documents screen reads right to left in Arabic', async ({ page }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  // Registered after forceEnglish, so it runs last on every load.
  await page.addInitScript(() => localStorage.setItem('rasmalak-storage', JSON.stringify({ state: { language: 'ar', theme: 'light' } })));
  await page.goto('/sme/money/documents');
  await expect(page.getByRole('heading', { level: 1, name: 'قراءة مستند' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'ارفع مستندًا' })).toBeVisible();
});
