import 'server-only';
import { createIntl, createIntlCache } from 'react-intl';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { assistantAgent } from '@/ai/agents/assistantAgent';
import { composePrompt } from '@/ai/orchestrator/promptComposer';
import { selectEvidence } from '@/ai/context/contextSelector';
import { orchestrator } from '@/ai/orchestrator';
import { AssistantAnswerSchema } from '@/ai/schemas';
import { allPassed, validateOutput, violationsOf, type ValidationResult } from '@/ai/validation/pipeline';
import type { EvidenceItem } from '@/ai/context/sliceTypes';
import type { AIIntent, IntentClassification } from '@/ai/types';
import { INTL_LOCALE } from '@/sme/money';
import { callRpc } from '@/sme/api/route';
import { fromDbError } from '@/sme/api/errors';
import { todayInAmman } from '@/sme/ledger/domain/dates';
import enAssistant from '@/messages/en/assistant';
import arAssistant from '@/messages/ar/assistant';
import enSme from '@/messages/en/sme';
import arSme from '@/messages/ar/sme';
import { runTool, type ToolCall, type ToolContext, type ToolName } from '../tools';
import { checkEvidence } from '../domain/evidenceCheck';
import { checkRegulatory } from '../domain/regulatoryCheck';
import { extractHiring, isHiring, missingHiring, type HiringParams } from '../domain/extract';
import { classifyInConversation, FOLLOW_UP_RULE, hiringSaidEarlier, ownWords, type PastTurn } from '../domain/followUp';
import { redact, type RedactionLog } from '../domain/redact';
import type { ScenarioOverride } from '@/sme/forecast/domain/types';
import type { AssistantReply, Awaiting, NextAction, ReplyKind, TurnOutput } from '../api/schemas';

// The answer pipeline (playbook W3b-07 step 3, blueprint §7 steps 1–6): classify the user's own
// words, authorize, retrieve evidence with permissioned tools, check it is enough, generate one
// structured answer, and validate it before anyone sees it. Nothing is streamed, so validation
// always runs before text reaches the client (step 7). A failing answer gets one retry with its
// violations listed, then the bilingual fallback.
//
// It is a conversation: a follow-up carries on the topic before it, and greetings, thanks and
// unclear messages are answered by the model in context, with the fixed replies as the fallback.

export interface TurnInput {
  db: SupabaseClient; org: string; locale: 'ar' | 'en'; message: string; conversationId: string | null; correlationId: string; idem: string;
  /** A document the question is about (AI-02); its fields and text are the only evidence. */
  documentId?: string | null;
}

// Asked from a document's screen, every question is about that document, except the ones
// with fixed replies.
const OUTSIDE_DOCUMENT_SCOPE: AIIntent[] = ['greeting', 'gratitude', 'out_of_scope'];

/** How many earlier messages the model sees: enough to follow a conversation, bounded in tokens. */
const HISTORY_MESSAGES = 10;

interface ToolLog { tool: ToolName; denied: boolean; error: boolean; evidence_ids: string[] }
interface Generated { reply: AssistantReply; validation: ValidationResult[]; model: string }

const answerSchema = z.object({
  answer: z.string().trim().min(1).max(4000),
  period: z.string().max(60).nullable(),
  evidence_ids: z.array(z.string().max(80)).max(40),
  assumptions: z.array(z.string().max(400)).max(12),
  next_action: z.object({ kind: z.enum(['open_calculator', 'open_page', 'open_lesson', 'draft_reminder']), target: z.string().max(200), label: z.string().max(80) }).nullable(),
});

const TOPICS: Partial<Record<AIIntent, string[] | null>> = {
  tax_info: ['jo.income_tax', 'jo.sales_tax', 'jo.einvoicing'],
  business_setup: ['jo.registration', 'jo.licensing'],
  compliance_question: null,
};

const CALCULATORS: Array<[RegExp, string]> = [
  [/(تعادل|break[- ]?even)/i, 'break_even'],
  [/(موظف|توظيف|employee|hire)/i, 'employee_cost'],
  [/(ساعه|ساعة|hourly)/i, 'service_hourly_rate'],
  [/(تسعير|سعر|pric)/i, 'product_pricing'],
];

function texts(locale: 'ar' | 'en') {
  const intl = createIntl({ locale: INTL_LOCALE[locale], messages: { ...(locale === 'ar' ? arAssistant : enAssistant), ...prefixed(locale === 'ar' ? arSme : enSme, 'sme') } }, createIntlCache());
  return {
    t: (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values),
    list: (items: string[]) => new Intl.ListFormat(INTL_LOCALE[locale], { type: 'conjunction' }).format(items),
  };
}

function prefixed(messages: Record<string, string>, prefix: string): Record<string, string> {
  return Object.fromEntries(Object.entries(messages).map(([k, v]) => [`${prefix}.${k}`, v]));
}

function reply(kind: ReplyKind, text: string, extra: Partial<AssistantReply> = {}): AssistantReply {
  return { kind, text, period: null, assumptions: [], evidence: [], next_action: null, caveat: null, awaiting: null, scenario: null, ...extra };
}

/** Only links inside the app: the model may suggest where to go, never send anyone elsewhere. */
function safeAction(a: NextAction | null): NextAction | null {
  return a && a.target.startsWith('/sme/') && !a.target.includes('//') ? a : null;
}

async function loadHistory(db: SupabaseClient, org: string, conversationId: string) {
  const { data, error } = await db.from('ai_messages').select('role, content_redacted, payload')
    .eq('org_id', org).eq('conversation_id', conversationId).order('created_at', { ascending: false }).limit(HISTORY_MESSAGES);
  if (error) throw fromDbError(error);
  const rows = (data ?? []).reverse();
  const lastAssistant = [...rows].reverse().find(r => r.role === 'assistant');
  const awaiting = (lastAssistant?.payload as { awaiting?: Awaiting | null } | null)?.awaiting ?? null;
  return { turns: rows.map((r): PastTurn => ({ role: r.role as 'user' | 'assistant', content: r.content_redacted })), awaiting };
}

/** An answer to the assistant's own question carries on the scenario it asked about; any other follow-up, the topic before it. */
function classify(message: string, history: { turns: PastTurn[]; awaiting: Awaiting | null }, today: string): IntentClassification {
  if (history.awaiting?.scenario === 'hiring') {
    const found = extractHiring(message, today);
    if (found.wage_minor || found.start_date || found.count) {
      return { intent: 'scenario_request', confidence: 'high', confidenceScore: 0.9, needsClarification: false, matchedRule: 'awaiting_hiring' };
    }
  }
  return classifyInConversation(message, history.turns);
}

export async function answerTurn(input: TurnInput): Promise<TurnOutput> {
  const started = performance.now();
  const today = todayInAmman();
  const T = texts(input.locale);

  // Step 2 before anything else: no tool or model runs for someone who may not ask.
  await callRpc(input.db, 'sme_assistant_begin', { p_org: input.org });

  const history = input.conversationId ? await loadHistory(input.db, input.org, input.conversationId) : { turns: [] as PastTurn[], awaiting: null };
  // Only the user's own words are classified: a document's text never chooses an intent or a tool.
  let classification = classify(input.message, history, today);
  if (input.documentId && !OUTSIDE_DOCUMENT_SCOPE.includes(classification.intent)) {
    classification = { intent: 'document_question', confidence: 'high', confidenceScore: 0.9, needsClarification: false, matchedRule: 'document_scope' };
  }
  const ctx: ToolContext = { db: input.db, org: input.org, today, locale: input.locale };
  const toolLog: ToolLog[] = [];
  const evidence: EvidenceItem[] = [];
  const run = async (call: ToolCall) => {
    const r = await runTool(ctx, call);
    toolLog.push({ tool: call.tool, denied: Boolean(r.denied), error: Boolean(r.error), evidence_ids: r.evidence.map(e => e.id) });
    evidence.push(...r.evidence);
    return r;
  };
  const { data: org } = await input.db.from('organizations').select('name').eq('id', input.org).maybeSingle();
  const scope = { organization: org?.name ?? '', period: today.slice(0, 7) };

  const generate = async (extraAssumptions: string[] = [], caveat: string | null = null): Promise<Generated> => {
    if (!evidence.length && toolLog.some(l => l.denied)) return { reply: reply('limitation', T.t('reply.tool_denied')), validation: [], model: 'none' };
    return generateAnswer({ T, message: input.message, evidence, history: history.turns, scope, locale: input.locale, extraAssumptions, caveat });
  };
  // A reply in the flow of the conversation, held to the same checks; the fixed reply when there is none.
  const converse = async (fixed: AssistantReply, answeredAs: ReplyKind, tier: 'primary' | 'flash'): Promise<Generated> => {
    const g = await generateAnswer({ T, message: input.message, evidence, history: history.turns, scope, locale: input.locale, extraAssumptions: [], caveat: null, tier });
    return g.reply.kind === 'answer' ? { ...g, reply: { ...g.reply, kind: answeredAs } } : { ...g, reply: fixed };
  };

  let outcome: Generated;
  const canned = (r: AssistantReply): Generated => ({ reply: r, validation: [], model: 'none' });
  const intent = classification.needsClarification ? 'unclear' : classification.intent;

  switch (intent) {
    case 'greeting': outcome = await converse(reply('greeting', T.t('reply.greeting')), 'greeting', 'flash'); break;
    case 'gratitude': outcome = await converse(reply('gratitude', T.t('reply.gratitude')), 'gratitude', 'flash'); break;
    case 'out_of_scope': outcome = canned(reply('out_of_scope', T.t('reply.out_of_scope'))); break;
    case 'unclear':
      // The words name no topic: with the month's summary the model can answer, or ask one question.
      await run({ tool: 'get_financial_summary' });
      outcome = await converse(reply('clarify', T.t('reply.clarify')), 'answer', 'primary');
      break;
    case 'document_question': {
      if (!input.documentId) {
        outcome = canned(reply('limitation', T.t('reply.document_open'), {
          next_action: { kind: 'open_page', target: '/sme/money/documents', label: T.t('action.open_documents') },
        }));
        break;
      }
      const toDocument: NextAction = { kind: 'open_page', target: `/sme/money/documents/${input.documentId}`, label: T.t('action.open_document') };
      const r = await run({ tool: 'get_document', args: { id: input.documentId } });
      if (!r.evidence.length) {
        outcome = canned(reply('limitation', T.t(r.denied ? 'reply.tool_denied' : 'reply.document_unavailable')));
        break;
      }
      outcome = await generate();
      // Whatever the file says, the only step offered is to open the document itself.
      if (outcome.reply.kind === 'answer') outcome.reply.next_action = toDocument;
      break;
    }

    case 'calculator_request': {
      const code = CALCULATORS.find(([p]) => p.test(input.message))?.[1];
      outcome = canned(reply('answer', T.t('reply.calculator'), {
        next_action: { kind: 'open_calculator', target: code ? `/sme/tools/${code}` : '/sme/tools', label: T.t('action.open_calculator') },
      }));
      break;
    }

    case 'learning_request': {
      const r = await run({ tool: 'search_lessons', args: { query: input.message } });
      const first = r.evidence[0];
      const toLesson: NextAction = first?.source_ref
        ? { kind: 'open_lesson', target: first.source_ref, label: first.label.slice(0, 80) }
        : { kind: 'open_page', target: '/sme/learn', label: T.t('action.open_learn') };
      // Explained in plain words, with the reviewed lesson as the next step.
      outcome = await converse(reply('learning', T.t(r.evidence.length ? 'reply.learning_found' : 'reply.learning_none'), { evidence: r.evidence, next_action: toLesson }), 'answer', 'primary');
      if (outcome.reply.kind === 'answer') outcome.reply.next_action = toLesson;
      break;
    }

    case 'tax_info':
    case 'compliance_question':
    case 'business_setup': {
      await run({ tool: 'search_legal_sources', args: { topics: TOPICS[intent] ?? undefined } });
      const legal = evidence.filter(e => e.kind === 'legal_source' && e.id !== 'legal:not_reviewed');
      const toCompliance: NextAction = { kind: 'open_page', target: '/sme/compliance', label: T.t('action.open_compliance') };
      if (!legal.length) {
        // Nothing reviewed is in force: never an answer from the model (R16).
        outcome = canned(reply('no_verified_answer', T.t('reply.no_verified_answer'), { evidence: evidence.filter(e => e.id === 'legal:not_reviewed'), next_action: toCompliance }));
        break;
      }
      const missing = [...new Set(legal.flatMap(e => (Array.isArray(e.values.missing_facts) ? e.values.missing_facts : []) as string[]))];
      if (missing.length) {
        const facts = missing.map(k => T.t(`sme.fact.${k}.label`));
        outcome = canned(reply('question', T.t('reply.needs_facts', { count: facts.length, facts: T.list(facts) }), { evidence: legal, next_action: toCompliance }));
        break;
      }
      await run({ tool: 'get_profile_facts' });
      outcome = await generate();
      break;
    }

    case 'scenario_request': {
      // "And if they start in March?" after a hiring answer is the same hire, with what was said before.
      const said = classification.matchedRule === FOLLOW_UP_RULE ? hiringSaidEarlier(history.turns, today) : null;
      if (isHiring(input.message) || history.awaiting?.scenario === 'hiring' || said) {
        const known: HiringParams = { ...(said ?? {}), ...(history.awaiting?.known ?? {}), ...stripUndefined(extractHiring(input.message, today)) };
        const missing = missingHiring(known);
        if (missing.length) {
          outcome = canned(reply('question', T.t('reply.ask_hiring', { count: known.count ?? 0, missing: T.list(missing.map(m => T.t(`reply.ask_hiring.${m}`))) }), {
            awaiting: { intent: 'scenario_request', scenario: 'hiring', known },
          }));
          break;
        }
        const hire = await hiringEvidence(run, known, T);
        if (hire.plan) evidence.unshift(hire.plan);
        outcome = await generate(hire.assumptions, T.t('reply.caveat'));
        if (hire.plan && outcome.reply.kind === 'answer') {
          outcome.reply.scenario = {
            plan: hire.plan.values,
            baseline: evidence.find(e => e.id === 'forecast:baseline')?.values ?? null,
            changed: evidence.find(e => e.id === 'forecast:scenario')?.values ?? null,
            overrides: hire.overrides,
          };
        }
        if (outcome.reply.kind === 'answer' && !outcome.reply.next_action) {
          outcome.reply.next_action = { kind: 'open_calculator', target: '/sme/tools/employee_cost', label: T.t('action.open_calculator') };
        }
        break;
      }
      await run({ tool: 'get_financial_summary' });
      await run({ tool: 'run_forecast' });
      outcome = await generate([], T.t('reply.caveat'));
      break;
    }

    case 'collections_advice':
      await run({ tool: 'list_receivables' });
      await run({ tool: 'search_lessons', args: { query: input.locale === 'ar' ? 'تحصيل' : 'collect' } });
      outcome = await generate();
      break;

    case 'financial_qa':
    default:
      await run({ tool: 'get_financial_summary' });
      await run({ tool: 'query_transactions', args: { months: 3 } });
      outcome = await generate();
  }

  return record(input, classification, outcome, toolLog, evidence, started);
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** AI-S01: the employee cost from the same calculator the screen uses, and the cash forecast with the hires. */
async function hiringEvidence(run: (c: ToolCall) => Promise<{ evidence: EvidenceItem[] }>, p: HiringParams, T: ReturnType<typeof texts>) {
  const count = p.count ?? 1;
  const base = { currency: 'JOD', gross_monthly_wage: p.wage_minor!, start_date: p.start_date! };
  let calc = (await run({ tool: 'run_calculation', args: { code: 'employee_cost', input: base } })).evidence[0];
  let sscIncluded = true;
  const codes = calc?.values.error_codes;
  if (Array.isArray(codes) && codes.includes('RULE_NOT_VERIFIED')) {
    // No reviewed social security rate: the cost is shown without it, and says so (R16).
    sscIncluded = false;
    calc = (await run({ tool: 'run_calculation', args: { code: 'employee_cost', input: { ...base, employer_ssc_rate_unverified: '0' }, id: 'calc:employee_cost_without_ssc' } })).evidence[0];
  }
  const each = typeof calc?.values.monthly_cost_minor === 'string' ? BigInt(calc.values.monthly_cost_minor) : null;
  const assumptions = sscIncluded ? [] : [T.t('reply.ssc_not_included')];
  if (each === null) return { assumptions, plan: null, overrides: [] };
  const all = each * BigInt(count);
  const overrides: ScenarioOverride[] = [{ type: 'add_item', label: 'New hires', direction: 'out', amount_minor: all.toString(), date: p.start_date!, recurrence: 'monthly' }];
  await run({ tool: 'run_forecast', args: { overrides } });
  const plan: EvidenceItem = {
    id: 'hiring:plan', kind: 'calculation', label: 'The hiring being considered', as_of: p.start_date ?? null, source_ref: '/sme/tools/employee_cost',
    values: { employees: count, gross_monthly_wage_minor: p.wage_minor!, start_date: p.start_date!, monthly_cost_each_minor: each.toString(),
      monthly_cost_all_minor: all.toString(), annual_cost_all_minor: (all * 12n).toString(), social_security_included: sscIncluded,
      social_security_reason: sscIncluded ? null : 'no_reviewed_rule' },
  };
  await run({ tool: 'get_financial_summary' });
  return { assumptions, plan, overrides };
}

async function generateAnswer(args: {
  T: ReturnType<typeof texts>; message: string; evidence: EvidenceItem[]; history: PastTurn[];
  scope: { organization: string; period: string }; locale: 'ar' | 'en'; extraAssumptions: string[]; caveat: string | null;
  tier?: 'primary' | 'flash';
}): Promise<Generated> {
  const { T } = args;
  const selection = selectEvidence(args.evidence, assistantAgent.maxContextTokens);
  const known = new Set(selection.evidence.map(e => e.id));
  const said = ownWords(args.message, args.history);
  let history = args.history.slice(-HISTORY_MESSAGES);
  let last: ValidationResult[] = [];
  let model = 'none';

  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = composePrompt(assistantAgent, { language: args.locale, evidence: selection.evidence, userMessage: args.message, conversationHistory: history, scope: args.scope });
    const r = await orchestrator.complete({ prompt, schema: { name: 'assistant_answer', schema: AssistantAnswerSchema }, tier: args.tier });
    if (!r.ok) {
      // A service that cannot be reached is said plainly, not dressed up as an answer that failed its checks.
      return { reply: reply('limitation', T.t(r.reason === 'not_configured' ? 'reply.not_configured' : 'reply.unavailable'), { evidence: selection.evidence }), validation: [], model };
    }
    model = r.model;
    let parsed: z.infer<typeof answerSchema> | null = null;
    try { parsed = answerSchema.parse(JSON.parse(r.text)); } catch { parsed = null; }
    last = parsed
      ? validateOutput(r.text, assistantAgent, [
          () => checkEvidence([parsed!.answer, parsed!.period ?? '', ...parsed!.assumptions].join('\n'), selection.evidence, said),
          () => checkRegulatory(parsed!.answer, parsed!.evidence_ids, selection.evidence),
          () => {
            const unknown = parsed!.evidence_ids.filter(id => !known.has(id));
            return { passed: unknown.length === 0, stage: 'citations', errors: unknown.map(id => ({ code: 'UNKNOWN_EVIDENCE_ID', message: `cites ${id}, which it was not given`, severity: 'error' as const })) };
          },
        ])
      : [{ passed: false, stage: 'schema', errors: [{ code: 'INVALID_ANSWER', message: 'The answer does not follow the answer schema', severity: 'error' }] }];

    if (parsed && allPassed(last)) {
      return {
        model,
        validation: last,
        reply: reply('answer', parsed.answer, {
          period: parsed.period,
          assumptions: [...parsed.assumptions, ...args.extraAssumptions],
          evidence: selection.evidence.filter(e => parsed!.evidence_ids.includes(e.id)),
          next_action: safeAction(parsed.next_action),
          caveat: args.caveat,
        }),
      };
    }
    history = [...history, { role: 'assistant', content: r.text }, {
      role: 'user',
      content: `Your previous answer broke these rules:\n${violationsOf(last).join('\n')}\nAnswer the same question again, following every rule.`,
    }];
  }

  // Twice wrong: say what is known and nothing more.
  const regulatory = last.some(v => v.stage === 'regulatory' && !v.passed);
  return {
    model,
    validation: last,
    reply: regulatory
      ? reply('no_verified_answer', T.t('reply.no_verified_answer'), { evidence: selection.evidence.filter(e => e.kind === 'legal_source'), next_action: { kind: 'open_page', target: '/sme/compliance', label: T.t('action.open_compliance') } })
      : reply('fallback', T.t('reply.fallback'), { evidence: selection.evidence }),
  };
}

async function record(input: TurnInput, classification: IntentClassification, outcome: Generated, tools: ToolLog[], evidence: EvidenceItem[], started: number): Promise<TurnOutput> {
  const log: RedactionLog = {};
  const masked = (text: string) => {
    const r = redact(text);
    for (const [k, n] of Object.entries(r.log)) log[k as keyof RedactionLog] = (log[k as keyof RedactionLog] ?? 0) + (n ?? 0);
    return r.text;
  };
  const r = outcome.reply;
  const turn = {
    user_text: masked(input.message),
    assistant_text: masked(r.text),
    assistant_payload: {
      kind: r.kind, period: r.period, assumptions: r.assumptions.map(masked), next_action: r.next_action,
      evidence_ids: r.evidence.map(e => e.id), caveat: r.caveat !== null, awaiting: r.awaiting,
    },
    trace: {
      intent: classification.intent,
      intent_confidence: classification.confidence,
      tool_calls: tools,
      evidence_ids: evidence.map(e => e.id),
      citations: r.evidence.map(e => ({ id: e.id, kind: e.kind, source_ref: e.source_ref })),
      validation: outcome.validation.map(v => ({ stage: v.stage, passed: v.passed, errors: v.errors.map(e => e.code) })),
      model: outcome.model,
      latency_ms: Math.round(performance.now() - started),
      redaction_log: log,
    },
  };
  const saved = await callRpc<{ conversation_id: string; message_id: string }>(input.db, 'sme_assistant_record', {
    p_org: input.org, p_conversation: input.conversationId, p_turn: turn, p_correlation_id: input.correlationId, p_idem: input.idem,
  });
  return { conversation_id: saved.conversation_id, message_id: saved.message_id, reply: r };
}
