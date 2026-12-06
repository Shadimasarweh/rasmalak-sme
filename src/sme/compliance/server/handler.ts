import 'server-only';
import { serviceDb } from '@/lib/supabaseServer';
import type { OutboxEvent, SmeEventPayloads } from '@/sme/events/types';
import { todayInAmman } from '@/sme/ledger/domain/dates';
import { changedFacts, ruleFacts } from '../domain/plan';
import { concernsOrganization, recordApplicability } from './applicability';

async function isJordanian(org: string): Promise<boolean> {
  const { data, error } = await serviceDb().from('organizations').select('country').eq('id', org).maybeSingle();
  if (error) throw new Error(`organization lookup failed: ${error.message}`);
  return data?.country === 'JO';
}

/** W3b-05 step 3: an answer changed, so re-evaluate the rules that read it. */
export async function handleProfileChangedForApplicability(event: OutboxEvent): Promise<void> {
  const facts = changedFacts((event.payload as SmeEventPayloads['BusinessProfileUpdated']).changed ?? []);
  if (!facts.length || !(await isJordanian(event.orgId))) return;
  await recordApplicability(event.orgId, { facts });
}

/**
 * W3b-05 step 3: due on the version's effective date. Organizations the topic never concerned and
 * that answered nothing its condition reads are left alone, so a new rule does not message everyone.
 */
export async function handleRulePublished(event: OutboxEvent): Promise<void> {
  const { topicId } = event.payload as SmeEventPayloads['RulePublished'];
  if (!(await isJordanian(event.orgId))) return;
  const today = todayInAmman();
  const { data: rule, error } = await serviceDb().from('legal_rule_versions').select('id, topic_id, applicability')
    .eq('topic_id', topicId).eq('state', 'published').lte('effective_from', today).or(`effective_to.is.null,effective_to.gt.${today}`)
    .maybeSingle();
  if (error) throw new Error(`rule lookup failed: ${error.message}`);
  if (!rule) return;
  if (!(await concernsOrganization(event.orgId, topicId, ruleFacts({ topic_id: rule.topic_id, rule_version_id: rule.id, applicability: rule.applicability })))) return;
  await recordApplicability(event.orgId, { topicId });
}
