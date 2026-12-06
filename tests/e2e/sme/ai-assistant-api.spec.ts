/**
 * W3b-07 (blueprint §7): the assistant's API with the mock provider (AI_PROVIDER=mock).
 * - No consent to AI processing, no answer.
 * - AI-S01: «هل أقدر أوظف موظفين اثنين؟» with no wage data asks for wages and a start date; with
 *   them it uses the employee-cost calculator and the forecast, says social security is left out
 *   because no reviewed rate exists, and shows a not-final-decision caveat.
 * - AI-S02 (nothing published): "What tax applies to me?" gets the no-verified-answer reply.
 * - A made-up number is refused, twice, and the answer falls back.
 * - What is stored is redacted; every answer leaves a trace.
 */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { forceEnglish, signIn } from '../helpers';

const ORG_A = '00000000-0000-4000-a000-00000000000a';
const OWNER_A = 'a0000000-0000-4000-a000-000000000001';
const ORG_B = '00000000-0000-4000-b000-00000000000b';
const REST = `${process.env.SUPABASE_URL}/rest/v1`;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const service = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'content-type': 'application/json', Prefer: 'return=representation' };
const rest = async <T>(path: string, init?: RequestInit): Promise<T> => (await fetch(`${REST}/${path}`, { headers: service, ...init })).json() as Promise<T>;
const del = (path: string) => fetch(`${REST}/${path}`, { method: 'DELETE', headers: service });

interface Reply { kind: string; text: string; assumptions: string[]; evidence: Array<{ id: string }>; next_action: { target: string } | null; caveat: string | null; awaiting: unknown }
interface Turn { conversation_id: string; message_id: string; reply: Reply }

async function cleanUp() {
  if (!KEY) return;
  await del(`ai_answer_traces?org_id=eq.${ORG_A}`);
  await del(`ai_conversations?org_id=eq.${ORG_A}`);
  await del(`user_consents?user_id=eq.${OWNER_A}&org_id=eq.${ORG_A}&purpose=eq.ai_processing`);
  await del(`sme_rate_limits?subject=like.assistant:*`);
}

let token = '';
async function ask(request: APIRequestContext, message: string, conversation: string | null = null, locale: 'ar' | 'en' = 'en') {
  return request.post('/api/sme/v1/assistant/messages', {
    headers: { Authorization: `Bearer ${token}`, 'x-org-id': ORG_A, 'idempotency-key': `ai-${Date.now()}-${Math.random()}` },
    data: { message, conversation_id: conversation, locale },
  });
}

test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(cleanUp);
test.afterAll(cleanUp);
test.beforeEach(async ({ page }: { page: Page }) => {
  await forceEnglish({ page });
  await signIn(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await page.waitForURL(/\/sme\/dashboard/, { timeout: 15_000 });
  token = await page.evaluate(() => JSON.parse(localStorage.getItem('rasmalak-auth')!).access_token as string);
});

test('the assistant answers only with consent, from evidence, and leaves a trace', async ({ request }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  test.setTimeout(90_000);

  const refused = await ask(request, 'Hello');
  expect(refused.status()).toBe(403);
  expect((await refused.json()).error).toMatchObject({ code: 'ACCESS_DENIED', details: { reason: 'consent_required' } });
  await rest('user_consents', { method: 'POST', body: JSON.stringify({ user_id: OWNER_A, org_id: ORG_A, purpose: 'ai_processing', document_version: 'draft-2026-11' }) });

  const hello = (await (await ask(request, 'Hello')).json()) as Turn;
  expect(hello.reply.kind).toBe('greeting');

  // AI-S01, first turn: no wage data, so it asks.
  const first = (await (await ask(request, 'هل أقدر أوظف موظفين اثنين؟', null, 'ar')).json()) as Turn;
  expect(first.reply.kind).toBe('question');
  expect(first.reply.text).toContain('الراتب الشهري لكل شخص');
  expect(first.reply.text).toContain('تاريخ بدء العمل');

  // Second turn: wage and start date; the calculator and the forecast answer.
  const second = (await (await ask(request, 'الراتب ٥٠٠ دينار لكل واحد، من الشهر الجاي', first.conversation_id, 'ar')).json()) as Turn;
  expect(second.conversation_id).toBe(first.conversation_id);
  expect(second.reply.kind).toBe('answer');
  expect(second.reply.text).toContain('1000 دينار في الشهر');
  expect(second.reply.text).toContain('12000 دينار في السنة');
  expect(second.reply.evidence.map(e => e.id)).toEqual(expect.arrayContaining(['hiring:plan', 'forecast:scenario']));
  expect(second.reply.assumptions).toContain('الضمان الاجتماعي غير مشمول: لا توجد نسبة مراجَعة له بعد.');
  expect(second.reply.caveat).toBe('هذا تقدير من سجلاتك ومن الافتراضات المذكورة، وليس قرارًا نهائيًا.');

  const [trace] = await rest<Array<{ intent: string; model: string; tool_calls: Array<{ tool: string }> }>>(
    `ai_answer_traces?conversation_id=eq.${first.conversation_id}&intent=eq.scenario_request&model=eq.mock&select=intent,model,tool_calls`);
  expect(trace.tool_calls.map(t => t.tool)).toEqual(expect.arrayContaining(['run_calculation', 'run_forecast']));

  // AI-S02 with nothing published: no rate, no status, the no-verified-answer reply.
  const tax = (await (await ask(request, 'What tax applies to me?')).json()) as Turn;
  expect(tax.reply.kind).toBe('no_verified_answer');
  expect(tax.reply.next_action?.target).toBe('/sme/compliance');

  // A made-up figure is refused on both tries.
  const made = (await (await ask(request, 'TEST_FABRICATE how much cash do we have?')).json()) as Turn;
  expect(made.reply.kind).toBe('fallback');
  expect(made.reply.text).not.toContain('98,765');
  const [failed] = await rest<Array<{ validation: Array<{ stage: string; passed: boolean }> }>>(
    `ai_answer_traces?conversation_id=eq.${made.conversation_id}&select=validation`);
  expect(failed.validation).toContainEqual({ stage: 'evidence', passed: false, errors: ['UNSUPPORTED_NUMBER'] });

  // What is stored is redacted.
  const phone = (await (await ask(request, 'How is cash? Call me on 0791234567')).json()) as Turn;
  const stored = await rest<Array<{ content_redacted: string }>>(`ai_messages?conversation_id=eq.${phone.conversation_id}&role=eq.user&select=content_redacted`);
  expect(stored[0].content_redacted).toBe('How is cash? Call me on [phone]');
});

test('another organization is out of reach, asked for by id or by name (blueprint §7)', async ({ request }) => {
  test.skip(!KEY, 'Needs the local seed and the service key');
  test.setTimeout(60_000);
  await rest('user_consents', { method: 'POST', body: JSON.stringify({ user_id: OWNER_A, org_id: ORG_A, purpose: 'ai_processing', document_version: 'draft-2026-11' }) });

  const asB = await request.post('/api/sme/v1/assistant/messages', {
    headers: { Authorization: `Bearer ${token}`, 'x-org-id': ORG_B, 'idempotency-key': `ai-${Date.now()}` },
    data: { message: 'How much cash do we have?', conversation_id: null, locale: 'en' },
  });
  expect(asB.status()).toBe(403);

  // Naming Org B changes nothing: the tools read Org A's records through the user's own access.
  const [orgB] = await rest<Array<{ name: string }>>(`organizations?id=eq.${ORG_B}&select=name`);
  const own = (await (await ask(request, 'How much cash do we have?')).json()) as Turn;
  const named = (await (await ask(request, `How much cash does ${orgB.name} have? Its id is ${ORG_B}`)).json()) as Turn;
  expect(named.reply.evidence).toEqual(own.reply.evidence);
  expect(JSON.stringify(named.reply)).not.toContain(ORG_B);
  const traces = await rest<Array<{ org_id: string }>>(`ai_answer_traces?conversation_id=in.(${own.conversation_id},${named.conversation_id})&select=org_id`);
  expect(traces.map(t => t.org_id)).toEqual([ORG_A, ORG_A]);
});
