# Incident response

What to do when something goes wrong with Rasmalak SME in production: a business sees data that is not
its own, a secret leaks, the service is down, a message goes out that nobody approved, or the product
tells businesses something wrong.

This runbook is the engineering side. Two parts are not written here because they are human gates:

- **Who must be told, and by when, when personal data is involved.** Gate G3 (data map under Jordan's
  Personal Data Protection Law) sets the breach duties: who is notified, by when, and what the notice
  says. Until G3 is signed, every suspected personal-data incident goes to the security lead and counsel
  at once, and nothing is said to businesses or authorities without them.
- **Backup and restore targets.** Gate G8 confirms backups, a recovery point of 24 hours or less and a
  recovery time of 8 hours or less on the Supabase plan, with a tested restore. Until G8 is signed, those
  figures are the blueprint's proposed targets, not a promise.

Gate status lives in [`docs/gates/wave-1.md`](../gates/wave-1.md).

---

## 1. Roles

One person runs each incident. Name them in the incident log as soon as the incident is declared.

| Role | Who | Does |
| --- | --- | --- |
| Incident lead | Engineering lead, or whoever is on call | Declares the incident, sets the severity, decides, keeps the log |
| Security lead | Security lead | Joins every S1 and every incident that touches personal data or secrets |
| Counsel | Counsel named under G3 | Decides notifications to people and authorities |
| Product owner | Product owner | Speaks to pilot businesses; owns content and rule incidents with the reviewer (G2) |
| Reviewer | Jordan tax, legal and SSC reviewer (G2) | Decides corrections to published rules and regulated lessons |

The incident lead writes down names and contact routes for each role before the pilot starts.

## 2. Severity

| Level | Meaning | Examples | Start within |
| --- | --- | --- | --- |
| **S1** | Data exposed, money or messages wrong at scale, or the service down | One organization sees another's records; the service-role key is public; the app is down for everyone; a customer message was sent without approval | Immediately, any hour |
| **S2** | A feature is wrong or down for many businesses, with no exposure | Imports fail for every bank; the forecast is wrong after a release; the assistant gives ungrounded answers; a published rule or lesson is wrong | Same working day |
| **S3** | Limited or cosmetic | One business's import fails; a translation is missing; a slow page | Next working day |

When unsure, pick the higher level. Lowering it later costs nothing.

## 3. The first hour

1. **Declare.** Open the incident log (template in §7), name the incident lead, set the severity.
2. **Stop the harm** with the switch in §4 that fits. Containment comes before diagnosis.
3. **Keep the evidence.** Do not delete rows, logs or files. Note the time of every action.
4. **Find the scope.** Which organizations, which records, since when. Use §5.
5. **Tell the right people.** S1 and anything touching personal data: the security lead and counsel now.
   Businesses hear from the product owner only, after counsel agrees on what to say.

## 4. Switches

Each switch stops one kind of harm. All of them are reversible.

| Harm | Switch | How | Undo |
| --- | --- | --- | --- |
| A deploy broke something | Roll back | Vercel → project → Deployments → the last good one → *Promote to Production* (instant; no rebuild) | Promote the newer deployment again |
| The assistant or document reading misbehaves | Turn the model off | Delete the provider key (`GOOGLE_AI_API_KEY` or `OPENAI_API_KEY`, whichever `AI_PROVIDER` uses) in Vercel and redeploy. Every call through `src/ai/orchestrator.ts` then stops with `not_configured`, and the screens show their unavailable state | Restore the key and redeploy |
| Workers send or change things they should not | Stop every worker | Delete `CRON_SECRET` in Vercel and redeploy. Cron and outbox routes then refuse every call (`hasBearerSecret` returns false without a secret) | Set a new `CRON_SECRET` and redeploy |
| An outbound message is wrong | Hold the drafts | Email and WhatsApp always wait in the Outbox (`/sme/automation`) for a person. Reject the drafts there; stop the workers (above) if drafts were already approved | Approve again |
| A public API key leaked | Delete the key | An owner or admin deletes it in `/sme/settings/api`; the public API rejects it on the next call | Issue a new key |
| A staff account is misused or compromised | Revoke staff access | `node scripts/grant-staff.mjs <email> --revoke --env <file with the production service key>`. `is_staff()` checks `revoked_at`, so access ends on the next request. The script writes `staff.revoked` to the audit log | Grant the roles again |
| A user account is compromised | End the sessions | Supabase dashboard → Authentication → Users → the user → sign out / ban; the owner removes them from the team in `/sme/settings/team` | Unban; invite again |
| A Supabase key leaked | Rotate it | Supabase dashboard → Project settings → API → rotate the JWT secret or the key that leaked. Update `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` in Vercel and redeploy. Rotating the JWT secret signs every user out | — |
| A published lesson is wrong | Retire it | `/sme/staff/content` → the version → retire (`content_retire`). Learners stop seeing it at once | Publish a reviewed version |
| A published rule is wrong | Correct it | A rule in force cannot be retired (`rule_version_retire` refuses with `in_force`; the record of what businesses were told stays). The reviewer approves a corrected version and a rules admin publishes it effective today in `/sme/staff/rules`. Publishing re-checks every Jordanian business (`RulePublished`). A version published but not yet in force can be retired | — |
| The whole service must stop | Pause the project | Vercel → project → Settings → pause, or take the production domain off the deployment | Unpause |

Never "fix" data by editing rows by hand. Posted ledger rows are append-only (R6): corrections are
reversals, made through the app or the `sme_*` RPCs, so they are audited.

## 5. Finding the scope

Every SME write is audited in the same transaction (R12), and every request carries a correlation id.

- **Correlation id.** Every SME API response has an `x-correlation-id` header; error reports from users
  should include it. The same id is stored on `sme_audit_events.correlation_id`.
- **Audit trail.** `sme_audit_events` (org, actor, action, subject, payload, time). Workers write
  `actor_id` null. Platform actions (staff, rule and content publication) have `org_id` null.
- **Events.** `sme_product_events` records views and opens (`EvidenceOpened`, `LegalSourceViewed`,
  `DocumentReviewed`, …) that show who looked at what.
- **Logs.** Vercel → project → Logs (function logs, filtered by path or correlation id). Supabase
  dashboard → Logs (API, Postgres, Auth).
- **Health.** `/sme/settings/health` per organization; the pilot dashboard (`/sme/staff/pilot`) shows
  import and document failures per 100 businesses, without naming any.

Query production with a read-only role and a written reason in the incident log. Copy out only what the
incident needs, and never paste business data into chat tools or tickets.

### Suspected cross-organization exposure

This is always S1.

1. Stop the path: roll back the deploy that introduced it, or pause the project if the path is unknown.
2. Find which rows were reachable: the table or RPC, which organizations' data, which users saw it
   (audit and product events, API logs).
3. Write a failing test before the fix: a pgTAP case in `supabase/tests/` or a Playwright case with the
   Org B fixture, so the hole cannot reopen.
4. The security lead and counsel decide on notification (G3).

## 6. Restore from backup

Use a restore only when data is lost or corrupted and cannot be corrected with reversals.

1. Stop writes first: pause the project (§4) so nothing new lands on top of the damage.
2. Pick the restore point just before the damage, from the audit trail and logs.
3. Restore to a **new** project from the Supabase dashboard (Database → Backups, or point-in-time
   recovery if the plan has it), not over production.
4. Compare the restored data with production for the affected organizations, and decide with the
   product owner what to bring back. Re-enter lost postings as new, audited postings; do not copy
   ledger rows across.
5. Record the actual recovery point and recovery time in the incident log. G8 needs one tested restore
   before the pilot; that test follows this section on a staging copy.

## 7. Incident log

Keep one log per incident in the team's incident folder (not in this repository: it may name
businesses).

```
Incident: <short title>
Severity: S1 / S2 / S3          Lead: <name>
Declared: <date, time, Asia/Amman>
Detected by: <alert, user report, staff check>

Timeline (Asia/Amman):
  <time>  <what was seen or done, by whom>

Scope: <organizations affected (count), records, time window>
Personal data involved: yes / no / unknown   → security lead and counsel told at <time>
Switches used: <from §4>, undone at <time>
Root cause:
Fix: <PR link>, with the test that would have caught it
Follow-ups: <owner, date>
Closed: <date, time>
```

## 8. After the incident

- Within five working days of closing an S1 or S2: a short review with the timeline, the cause, what
  worked, and follow-ups with owners. No blame.
- Every fix ships with a test that fails without it.
- Update this runbook when a switch was missing or a step was wrong.
