/**
 * AI-S01 (W3b-07, blueprint §7, AI-01, AI-03, AI-04): «هل أقدر أوظف موظفين اثنين؟» on the Ask
 * screen in Arabic, with the mock provider (AI_PROVIDER=mock).
 * - The first question asks for AI-processing consent; allowing it sends the question.
 * - With no wage data the assistant asks for the wage and the start date.
 * - With them it shows the hiring scenario from the employee-cost calculator and the forecast,
 *   says social security is left out because no reviewed rate exists, shows the not-final-decision
 *   caveat and its sources, and the scenario can be saved to the cash forecast.
 * - The conversation is stored and opens again from its link.
 */
import { test, expect } from '@playwright/test';
import { forceEnglish, signIn } from '../helpers';

const ORG_A = '00000000-0000-4000-a000-00000000000a';
const OWNER_A = 'a0000000-0000-4000-a000-000000000001';
const REST = `${process.env.SUPABASE_URL}/rest/v1`;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const service = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=representation' };
const rest = async <T>(path: string, init?: RequestInit): Promise<T> => (await fetch(`${REST}/${path}`, { headers: service, ...init })).json() as Promise<T>;
const del = (path: string) => fetch(`${REST}/${path}`, { method: 'DELETE', headers: service });

async function cleanUp() {
  if (!KEY) return;
  await del(`ai_answer_traces?org_id=eq.${ORG_A}`);
  await del(`ai_conversations?org_id=eq.${ORG_A}`);
  await del(`user_consents?user_id=eq.${OWNER_A}&org_id=eq.${ORG_A}&purpose=eq.ai_processing`);
  await del('sme_rate_limits?subject=like.assistant:*');
  await del(`sme_scenarios?org_id=eq.${ORG_A}&name=like.${encodeURIComponent('توظيف*')}`);
}

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(cleanUp);
test.afterAll(cleanUp);
test.beforeEach(async ({ page }) => {
  await forceEnglish({ page });
  await signIn(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await page.waitForURL(/\/sme\/dashboard/, { timeout: 15_000 });
  await page.addInitScript(() => {
    localStorage.setItem('rasmalak-storage', JSON.stringify({ state: { language: 'ar', theme: 'light' } }));
  });
});

test('AI-S01: can I hire two employees, answered from the calculator and the forecast', async ({ page }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  test.setTimeout(90_000);

  await page.goto('/sme/ask');
  await expect(page.getByRole('heading', { name: 'اسأل راسمالك' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('ask-scope')).toBeVisible();

  // The suggestion is the scenario's question; consent comes first.
  await page.getByRole('button', { name: 'هل أقدر أوظف موظفين اثنين؟' }).click();
  const consent = page.getByTestId('ask-consent');
  await expect(consent).toBeVisible();
  await consent.getByRole('button', { name: 'اسمح وتابع' }).click();
  await expect(consent).toBeHidden();

  // No wage data: it asks.
  const first = page.getByTestId('ask-answer').first();
  await expect(first).toHaveAttribute('data-kind', 'question');
  await expect(first).toContainText('الراتب الشهري لكل شخص');
  await expect(first).toContainText('تاريخ بدء العمل');
  await expect(page).toHaveURL(/\/sme\/ask\?c=[0-9a-f-]{36}$/);

  // With the wage and the start date: the calculator and the forecast answer.
  await page.getByRole('textbox').fill('الراتب ٥٠٠ دينار لكل واحد، من الشهر الجاي');
  await page.getByRole('textbox').press('Enter');
  const answer = page.getByTestId('ask-answer').nth(1);
  await expect(answer).toHaveAttribute('data-kind', 'answer', { timeout: 20_000 });
  await expect(answer).toContainText('1000 دينار في الشهر');
  await expect(answer).toContainText('الضمان الاجتماعي غير مشمول: لا توجد نسبة مراجَعة له بعد.');
  await expect(answer.getByTestId('ask-caveat')).toHaveText('هذا تقدير من سجلاتك ومن الافتراضات المذكورة، وليس قرارًا نهائيًا.');

  const card = answer.getByTestId('scenario-card');
  await expect(card).toContainText('سيناريو توظيف');
  await expect(card.getByTestId('scenario-monthly')).toContainText('١٬٠٠٠');
  await expect(card.getByTestId('scenario-annual')).toContainText('١٢٬٠٠٠');
  await expect(card).toContainText('الضمان الاجتماعي غير مشمول');

  // Its sources: the hiring plan from the calculator and the forecast with the hires.
  await answer.getByTestId('ask-sources').click();
  const drawer = page.getByTestId('sources-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('[data-testid="source-item"][data-id="hiring:plan"]')).toBeVisible();
  await expect(drawer.locator('[data-testid="source-item"][data-id="forecast:scenario"]')).toBeVisible();
  await drawer.getByRole('button', { name: 'إغلاق' }).click();
  await expect(drawer).toBeHidden();

  // Saved as a forecast scenario, with the hires as one added item.
  await card.getByRole('button', { name: 'احفظ كسيناريو في توقّع النقد' }).click();
  await expect(card).toContainText('حُفظ كسيناريو.');
  const [saved] = await rest<Array<{ overrides: Array<{ type: string }> }>>(`sme_scenarios?org_id=eq.${ORG_A}&name=like.${encodeURIComponent('توظيف*')}&select=overrides`);
  expect(saved.overrides.map(o => o.type)).toEqual(['add_item']);

  // The stored conversation opens again from its link: what was asked and answered, redacted.
  await page.reload();
  await expect(page.getByTestId('ask-user')).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByTestId('ask-answer')).toHaveCount(2);
  await expect(page.getByTestId('ask-answer').nth(1)).toContainText('1000 دينار في الشهر');
  await expect(page.getByTestId('ask-answer').nth(1).getByTestId('ask-caveat')).toBeVisible();
  await expect(page.getByTestId('ask-answer').nth(1)).toContainText('اسأل مجددًا لرؤيتها');
});
