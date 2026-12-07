import { z } from 'zod';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), 'invalid_date');

/** The period the pilot KPIs cover; the database checks it ends by today and spans at most a year. */
export const pilotQuery = z.object({ from: isoDate, to: isoDate }).strict();
