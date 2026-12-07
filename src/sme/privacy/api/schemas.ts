import { z } from 'zod';

export const DELETION_SCOPES = ['personal', 'organization'] as const;
export type DeletionScope = (typeof DELETION_SCOPES)[number];

export const deletionRequestBody = z.object({
  scope: z.enum(DELETION_SCOPES),
  note: z.string().trim().max(1000).nullable().optional(),
}).strict();

export const exportBody = z.object({}).strict();

export interface DataRequest {
  id: string;
  kind: 'export' | 'deletion';
  scope: DeletionScope;
  status: 'completed' | 'on_hold' | 'withdrawn';
  hold_reason: 'retention_policy_pending' | null;
  note: string | null;
  details: { tables?: Record<string, number>; digest?: string };
  requested_by: string;
  closed_at: string | null;
  created_at: string;
}
