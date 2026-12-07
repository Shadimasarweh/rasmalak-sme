/**
 * W3b-08 (F5.09): Data and privacy.
 * - The owner's export holds only their organization's data, as CSV and JSON with checksums, and
 *   is recorded and audited; a member who is not the owner cannot export.
 * - Withdrawing AI-processing consent stops the assistant on the next question.
 * - Deletion requests are tracked and held for the retention policy; nothing is deleted.
 * - The privacy notice is public once a reviewer publishes it, and a consent records its version.
 * The notice text is a TEST_ fixture, not reviewed content (R16).
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { test, expect, type Page } from '@playwright/test';
import { forceEnglish, signIn } from '../helpers';

const ORG_A = '00000000-0000-4000-a000-00000000000a';
const ORG_B = '00000000-0000-4000-b000-00000000000b';
const OWNER_A = 'a0000000-0000-4000-a000-000000000001';
const OWNER_B = 'b0000000-0000-4000-b000-000000000001';
const INVITEE = 'e0000000-0000-4000-e000-000000000001';
const REST = `${process.env.SUPABASE_URL}/rest/v1`;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const service = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=representation' };
const rest = async <T>(path: string, init?: RequestInit): Promise<T> => (await fetch(`${REST}/${path}`, { headers: service, ...init })).json() as Promise<T>;
const del = (path: string) => fetch(`${REST}/${path}`, { method: 'DELETE', headers: service });

/** Reads a ZIP through its central directory; stored or deflated entries. */
function unzip(buf: Buffer): Map<string, string> {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  const files = new Map<string, string>();
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0, n = buf.readUInt16LE(eocd + 10); i < n; i++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    files.set(name, (method === 8 ? inflateRawSync(data) : data).toString('utf8'));
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
}

async function tokenOf(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('rasmalak-auth')!).access_token as string);
}

async function cleanUp() {
  if (!KEY) return;
  await del(`sme_data_requests?org_id=eq.${ORG_A}`);
  await del(`org_members?org_id=eq.${ORG_A}&user_id=eq.${INVITEE}`);
  await del(`user_consents?user_id=eq.${OWNER_A}&org_id=eq.${ORG_A}&purpose=eq.ai_processing`);
  await del(`user_consents?user_id=eq.${OWNER_A}&purpose=eq.privacy_notice`);
  await del(`ai_answer_traces?org_id=eq.${ORG_A}`);
  await del(`ai_conversations?org_id=eq.${ORG_A}`);
  await del('sme_rate_limits?subject=like.assistant:*');
  for (const { id } of await rest<Array<{ id: string }>>('content_items?slug=eq.privacy-notice&select=id')) {
    await del(`content_versions?item_id=eq.${id}&title=like.TEST_*`);
  }
}

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(cleanUp);
test.afterAll(cleanUp);

async function asOwner(page: Page) {
  await forceEnglish({ page });
  await signIn(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await page.waitForURL(/\/sme\/dashboard/, { timeout: 15_000 });
}

test('the owner’s export holds only their organization’s data, and is audited', async ({ page }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  test.setTimeout(90_000);
  await asOwner(page);
  await page.goto('/sme/settings/business/data');
  await expect(page.getByRole('heading', { name: 'Data and privacy' })).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('privacy-export-button').click()]);
  expect(download.suggestedFilename()).toMatch(/^rasmalak-data-00000000-\d{4}-\d{2}-\d{2}\.zip$/);
  const files = unzip(await readFile((await download.path())!));
  const manifest = JSON.parse(files.get('manifest.json')!) as {
    organization_id: string; organization_name: string;
    tables: Array<{ table: string; rows: number; files: Record<'json' | 'csv', { path: string; sha256: string }> }>;
    excluded: Array<{ table: string; reason: string }>;
  };
  expect(manifest.organization_id).toBe(ORG_A);
  expect(files.get('README.txt')).toContain(manifest.organization_name);
  expect(manifest.excluded).toContainEqual({ table: 'service_connections', reason: 'credentials' });

  for (const t of manifest.tables) {
    const json = files.get(t.files.json.path)!;
    const rows = JSON.parse(json) as Array<Record<string, unknown>>;
    expect(rows.length, t.table).toBe(t.rows);
    for (const f of [t.files.json, t.files.csv]) {
      expect(createHash('sha256').update(files.get(f.path)!, 'utf8').digest('hex'), f.path).toBe(f.sha256);
    }
    for (const r of rows) {
      if ('org_id' in r) expect(r.org_id, t.table).toBe(ORG_A);
      if (t.table === 'organizations') expect(r.id).toBe(ORG_A);
    }
  }
  const everything = [...files.values()].join('\n');
  expect(everything).not.toContain(ORG_B);
  expect(everything).not.toContain('Org B Services');
  expect(everything).not.toContain('omar@org-b.example.test');
  for (const secret of ['access_token', 'refresh_token', 'key_hash', 'token_hash']) expect(everything).not.toContain(`"${secret}"`);

  const contacts = JSON.parse(files.get('data/sales/crm_contacts.json')!) as unknown[];
  expect(contacts.length).toBeGreaterThan(0);
  const [audit] = await rest<Array<{ payload: { tables: Record<string, number> } }>>(
    `sme_audit_events?org_id=eq.${ORG_A}&action=eq.data.exported&order=created_at.desc&limit=1&select=payload`);
  expect(audit.payload.tables.crm_contacts).toBe(contacts.length);
  await expect(page.getByTestId('privacy-export-item').first()).toBeVisible();
});

test('a member who is not the owner cannot export', async ({ browser, page }) => {
  test.skip(!KEY || !process.env.TEST_INVITEE_EMAIL, 'Needs the local seed and the service key');
  await rest('org_members', { method: 'POST', body: JSON.stringify({ org_id: ORG_A, user_id: INVITEE, role: 'viewer' }) });
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const member = await context.newPage();
  await forceEnglish({ page: member });
  await signIn(member, process.env.TEST_INVITEE_EMAIL!, process.env.TEST_INVITEE_PASSWORD!);
  await member.waitForURL(/\/sme\//, { timeout: 15_000 });
  await member.goto('/sme/settings/business/data');
  await expect(member.getByTestId('privacy-export')).toContainText('Only the organization’s owner can download all of its data.');
  await expect(member.getByTestId('privacy-export-button')).toHaveCount(0);

  const refused = await page.request.post('/api/sme/v1/data/export', {
    headers: { Authorization: `Bearer ${await tokenOf(member)}`, 'x-org-id': ORG_A, 'idempotency-key': `export-${Date.now()}` }, data: {},
  });
  expect(refused.status()).toBe(403);
  expect((await refused.json()).error.code).toBe('ACCESS_DENIED');
  await context.close();
});

test('withdrawing AI consent stops the assistant on the next question (Arabic)', async ({ page }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  test.setTimeout(60_000);
  await asOwner(page);
  await page.addInitScript(() => localStorage.setItem('rasmalak-storage', JSON.stringify({ state: { language: 'ar', theme: 'light' } })));
  await page.goto('/sme/settings/business/data');
  await expect(page.getByRole('heading', { name: 'البيانات والخصوصية' })).toBeVisible();

  const ai = page.getByTestId('consent-ai_processing');
  await expect(ai).toHaveAttribute('data-given', 'false');
  await ai.getByRole('button', { name: 'منح الموافقة' }).click();
  await expect(ai).toHaveAttribute('data-given', 'true');

  const token = await tokenOf(page);
  const ask = () => page.request.post('/api/sme/v1/assistant/messages', {
    headers: { Authorization: `Bearer ${token}`, 'x-org-id': ORG_A, 'idempotency-key': `ai-${Date.now()}-${Math.random()}` },
    data: { message: 'مرحبا', conversation_id: null, locale: 'ar' },
  });
  expect((await ask()).status()).toBe(200);

  await ai.getByRole('button', { name: 'سحب الموافقة' }).click();
  await expect(ai).toHaveAttribute('data-given', 'false');
  const refused = await ask();
  expect(refused.status()).toBe(403);
  expect((await refused.json()).error).toMatchObject({ code: 'ACCESS_DENIED', details: { reason: 'consent_required' } });
  const audit = await rest<Array<{ action: string }>>(`sme_audit_events?org_id=eq.${ORG_A}&action=like.consent.*&order=created_at.desc&limit=2&select=action`);
  expect(audit.map(a => a.action)).toEqual(['consent.revoked', 'consent.granted']);
});

test('deletion requests are tracked and held for the retention policy', async ({ page }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  await asOwner(page);
  await page.goto('/sme/settings/business/data');
  const card = page.getByTestId('privacy-deletion');
  await expect(card).toContainText('Nothing is deleted before then');

  await page.getByTestId('privacy-delete-personal').click();
  await card.getByRole('textbox').fill('TEST_ please remove my details');
  await page.getByTestId('privacy-delete-submit').click();
  const item = card.getByTestId('privacy-deletion-item').first();
  await expect(item).toHaveAttribute('data-status', 'on_hold');
  await expect(item).toContainText('On hold until the retention policy');
  await expect(page.getByTestId('privacy-delete-personal')).toHaveCount(0);

  await page.getByTestId('privacy-delete-organization').click();
  await page.getByTestId('privacy-delete-submit').click();
  await expect(card.getByTestId('privacy-deletion-item')).toHaveCount(2);

  const rows = await rest<Array<{ scope: string; status: string; hold_reason: string }>>(
    `sme_data_requests?org_id=eq.${ORG_A}&kind=eq.deletion&select=scope,status,hold_reason&order=created_at`);
  expect(rows).toEqual([
    { scope: 'personal', status: 'on_hold', hold_reason: 'retention_policy_pending' },
    { scope: 'organization', status: 'on_hold', hold_reason: 'retention_policy_pending' },
  ]);

  await card.getByTestId('privacy-deletion-item').filter({ hasText: 'My personal data' }).getByTestId('privacy-withdraw').click();
  await expect(card.getByTestId('privacy-deletion-item').filter({ hasText: 'My personal data' })).toHaveAttribute('data-status', 'withdrawn');
  const contacts = await rest<unknown[]>(`crm_contacts?org_id=eq.${ORG_A}&select=id`);
  expect(contacts.length).toBeGreaterThan(0);
});

test('the privacy notice is public once published, and accepting it records its version', async ({ browser, page }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  test.setTimeout(60_000);
  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const anon = await visitor.newPage();
  await forceEnglish({ page: anon });
  await anon.goto('/privacy');
  await expect(anon.getByTestId('privacy-public-pending')).toContainText('being prepared and reviewed');

  const [item] = await rest<Array<{ id: string }>>('content_items?slug=eq.privacy-notice&select=id');
  await rest('content_versions', { method: 'POST', body: JSON.stringify({
    item_id: item.id, version: 1, locale: 'en', title: 'TEST_ Privacy notice', summary: 'TEST_ How Rasmalak handles data.',
    body: { sections: [{ id: 's1', title: 'TEST_ Section', blocks: [{ type: 'p', text: 'TEST_ Fixture paragraph.' }] }] },
    author_id: OWNER_B, state: 'published', published_at: new Date().toISOString(), valid_from: '2026-12-01',
  }) });

  await anon.reload();
  const notice = anon.getByTestId('privacy-public-notice');
  await expect(notice).toContainText('TEST_ Fixture paragraph.');
  await expect(notice).toContainText('Version 1');
  await anon.addInitScript(() => localStorage.setItem('rasmalak-storage', JSON.stringify({ state: { language: 'ar', theme: 'light' } })));
  await anon.reload();
  await expect(anon.getByTestId('privacy-public-notice')).toContainText('غير متاح بالعربية بعد');
  await visitor.close();

  await asOwner(page);
  await page.goto('/sme/settings/business/data');
  const card = page.getByTestId('privacy-notice');
  await expect(card).toContainText('You have not accepted the privacy notice yet.');
  await card.getByRole('button', { name: 'Accept this version' }).click();
  await expect(page.getByTestId('privacy-notice-accepted')).toContainText('You accepted the privacy notice on');
  await expect(card.getByRole('button', { name: 'Accept this version' })).toHaveCount(0);
  const consents = await rest<Array<{ document_version: string }>>(
    `user_consents?user_id=eq.${OWNER_A}&purpose=eq.privacy_notice&revoked_at=is.null&select=document_version`);
  expect(consents).toEqual([{ document_version: 'privacy-notice/en/v1' }]);
});
