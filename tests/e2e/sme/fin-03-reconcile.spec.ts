/**
 * F1.03 (FIN-02): from the transactions page, a receipt is matched to its invoice record, and a
 * bank charge is marked as needing no invoice or bill, then the mark is withdrawn.
 */
import { test, expect } from '@playwright/test';
import { forceEnglish, signIn } from '../helpers';

const ORG_A = '00000000-0000-4000-a000-00000000000a';
const OWNER_A = 'a0000000-0000-4000-a000-000000000001';
const REST = `${process.env.SUPABASE_URL}/rest/v1`;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const service = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=representation' };

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeEach(async ({ page }) => {
  await forceEnglish({ page });
  await signIn(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await page.waitForURL(/\/sme\/dashboard/, { timeout: 15_000 });
});

test('F1.03: match a receipt to its invoice record and mark a bank charge', async ({ page, request }) => {
  test.skip(!KEY, 'Needs the local seed and service key');
  const run = Date.now().toString(36);
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('rasmalak-auth')!).access_token as string);
  const headers = (key?: string) => ({ Authorization: `Bearer ${token}`, 'x-org-id': ORG_A, ...(key ? { 'idempotency-key': `${key}-${run}` } : {}) });
  const api = (path: string, data: unknown, key: string) => request.post(`/api/sme/v1/${path}`, { headers: headers(key), data });

  const accountId = (await (await api('accounts', {
    account: { kind: 'bank', name: `F1.03 bank ${run}`, currency: 'JOD' },
    opening: { amount_minor: '500000', value_date: '2026-10-01', is_estimate: false },
  }, 'acc')).json()).account_id;
  const company = (await (await fetch(`${REST}/crm_companies`, {
    method: 'POST', headers: service, body: JSON.stringify({ org_id: ORG_A, name: `Reconcile Customer ${run}`, created_by: OWNER_A }),
  })).json())[0];
  const number = `REC-${run}`;
  const invoice = await api('invoices', {
    number, customer_company_id: company.id, issue_date: '2026-11-01', due_date: '2026-11-30', status: 'open',
    lines: [{ description: 'Design work', quantity: '1', unit_price_minor: '450000', tax_rate_bp: 0 }],
    expected: { subtotal_minor: '450000', tax_minor: '0', total_minor: '450000' },
  }, 'inv');
  expect(invoice.status()).toBe(201);
  const receipt = `Customer transfer ${run}`;
  const charge = `Bank fee ${run}`;
  const chargeId = (await (await api('transactions', { account_id: accountId, value_date: '2026-11-12', amount_minor: '-2500', description: charge }, 'c1')).json()).transaction_id;
  await api('transactions', { account_id: accountId, value_date: '2026-11-13', amount_minor: '450000', description: receipt }, 'r1');

  await page.goto(`/sme/money/transactions?account=${accountId}`);
  const summary = page.getByTestId('reconciliation-summary');
  await expect(summary).toContainText('1 receipt with JOD 450.000 not yet matched to an invoice record', { timeout: 15_000 });
  await expect(summary).toContainText('1 payment with JOD 2.500 not yet matched to a supplier bill');
  await expect(summary).toContainText('Covers 3 transactions');

  // The receipt: the invoice record with the same amount is offered, with that amount proposed.
  const receiptItem = page.getByTestId('transaction').filter({ hasText: receipt });
  await expect(receiptItem.getByTestId('reconciliation-status')).toHaveText('Not matched');
  await receiptItem.getByRole('button', { name: 'Matching' }).click();
  const candidate = receiptItem.getByTestId('match-candidate').filter({ hasText: number });
  await expect(candidate).toContainText('Same amount');
  await expect(candidate.getByLabel('Amount to match (JOD)')).toHaveValue('450.000');
  await candidate.getByRole('button', { name: 'Match', exact: true }).click();
  await expect(receiptItem.getByTestId('reconciliation-status')).toHaveText('Matched');
  await expect(receiptItem.getByTestId('match-panel')).toContainText(`Invoice record ${number}`);

  // The bank charge: no supplier bill will cover it.
  const chargeItem = page.getByTestId('transaction').filter({ hasText: charge });
  await chargeItem.getByRole('button', { name: 'Matching' }).click();
  const form = chargeItem.getByTestId('no-match-form');
  await form.getByLabel('Reason').selectOption({ label: 'Bank charge or fee' });
  await form.getByRole('button', { name: 'Mark as not needing one' }).click();
  await expect(chargeItem.getByTestId('reconciliation-status')).toHaveText('No invoice or bill needed');
  await expect(chargeItem.getByTestId('no-match-mark')).toContainText('Bank charge or fee');
  await expect(summary).toContainText('Every receipt and payment here is matched or marked as not needing an invoice or bill.');

  // Marking twice is refused; the mark is withdrawn with a reason and the charge is outstanding again.
  const again = await api(`transactions/${chargeId}/no-match`, { reason_code: 'other', note: 'again' }, 'm2');
  expect(again.status()).toBe(422);
  await chargeItem.getByLabel('Why withdraw the mark?').fill('The bank sent an invoice after all');
  await chargeItem.getByRole('button', { name: 'Withdraw the mark' }).click();
  await expect(chargeItem.getByTestId('reconciliation-status')).toHaveText('Not matched');

  // The "still to match" filter lists only the charge.
  await page.getByRole('button', { name: 'Show what still needs matching' }).click();
  await expect(page.getByTestId('transaction')).toHaveCount(1);
  await expect(page.getByTestId('transaction')).toContainText(charge);
});
