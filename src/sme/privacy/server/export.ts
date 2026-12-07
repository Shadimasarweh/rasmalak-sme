import 'server-only';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SmeError } from '@/sme/api/errors';
import { callRpc } from '@/sme/api/route';
import { ZipWriter } from '@/sme/reports/writers/xlsx/zip';
import {
  buildManifest, cleanRow, digestInput, exportFileName, readme, rowCounts, tableFiles,
  type ExportFile, type ExportRegister, type ExportTableSpec, type Row, type TableFiles,
} from '../domain/exportFiles';

// PostgREST returns at most max_rows (1000) per request; a shorter page is the last one.
const PAGE = 1000;
const PARENT_ALIAS = 'export_parent';

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Every row of one table for one organization, read as the owner: RLS still applies, and the
 * explicit organization filter keeps a member of several organizations to the one asked for.
 */
async function readTable(db: SupabaseClient, org: string, spec: ExportTableSpec): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const columns = spec.columns.join(',');
    let query = db.from(spec.table).select(spec.parent ? `${columns}, ${PARENT_ALIAS}:${spec.parent}!inner(org_id)` : columns);
    query = spec.parent ? query.eq(`${PARENT_ALIAS}.org_id`, org) : query.eq(spec.org_column ?? 'org_id', org);
    for (const column of spec.order_by.split(',')) query = query.order(column, { ascending: true });
    const { data, error } = await query.range(from, from + PAGE - 1);
    // A table the owner cannot read makes the export incomplete; refuse rather than send part of it.
    if (error) throw new SmeError('INTERNAL', { table: spec.table });
    const page = (data ?? []) as unknown as Row[];
    for (const r of page) rows.push(cleanRow(r, spec.columns));
    if (page.length < PAGE) return rows;
  }
}

export interface DataExport {
  zip: Buffer;
  fileName: string;
  counts: Record<string, number>;
  digest: string;
}

export async function buildDataExport(db: SupabaseClient, org: string, userId: string): Promise<DataExport> {
  // Refuses anyone but the owner before anything is read.
  const register = await callRpc<ExportRegister>(db, 'sme_data_export_manifest', { p_org: org });
  const generatedAt = new Date().toISOString();

  const entries: TableFiles[] = [];
  const files: ExportFile[] = [];
  let organizationName: string | null = null;
  for (const spec of register.tables) {
    const rows = await readTable(db, org, spec);
    if (spec.table === 'organizations') organizationName = (rows[0]?.name as string | undefined) ?? null;
    const { entry, files: tableOut } = tableFiles(spec, rows);
    entries.push(entry);
    files.push(...tableOut);
  }

  const checksums = Object.fromEntries(files.map(f => [f.path, sha256(f.content)]));
  const manifest = buildManifest({
    organizationId: org, organizationName, generatedAt, generatedBy: userId, tables: entries, excluded: register.excluded, checksums,
  });

  const zip = new ZipWriter();
  zip.add('README.txt', readme({ organizationName, generatedAt, excluded: register.excluded }));
  zip.add('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  for (const f of files) zip.add(f.path, f.content);

  return { zip: zip.build(), fileName: exportFileName(org, generatedAt), counts: rowCounts(entries), digest: sha256(digestInput(checksums)) };
}
