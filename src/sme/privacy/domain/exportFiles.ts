/**
 * The owner's data export (W3b-08, F5.09): what goes into the ZIP, as pure functions. The server
 * reads the rows; this decides the file layout, the CSV and JSON text, the manifest and the README.
 */

export type ExportGroup = 'organization' | 'money' | 'registers' | 'planning' | 'compliance' | 'sales' | 'learning' | 'assistant' | 'audit';
export type ExclusionReason = 'credentials' | 'integration_settings' | 'billing' | 'internal';

/** One table the export reads, as the database's register (sme_data_export_tables) lists it. */
export interface ExportTableSpec {
  table: string;
  group: ExportGroup;
  org_column: string | null;
  parent: string | null;
  order_by: string;
  /** Every column except the omitted ones; nothing else is selected. */
  columns: string[];
}

export interface ExportRegister {
  tables: ExportTableSpec[];
  excluded: Array<{ table: string; reason: ExclusionReason }>;
}

export type Row = Record<string, unknown>;

export interface ExportFile {
  path: string;
  content: string;
}

export interface TableFiles {
  table: string;
  group: ExportGroup;
  rows: number;
  files: { json: string; csv: string };
}

export const EXPORT_FORMAT = 'rasmalak-sme-export';
export const EXPORT_FORMAT_VERSION = 1;

/** Keys in first-seen order across all rows, so a column added by a later row is kept. */
export function columnsOf(rows: Row[]): string[] {
  const seen = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) seen.add(k);
  return [...seen];
}

function csvValue(v: unknown): string {
  if (v === null || v === undefined) return '';
  const text = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** CSV with a UTF-8 BOM so spreadsheet programs open Arabic text correctly; nested values as JSON. */
export function rowsToCsv(rows: Row[]): string {
  const columns = columnsOf(rows);
  const lines = [columns.map(csvValue).join(',')];
  for (const r of rows) lines.push(columns.map(c => csvValue(r[c])).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

/** Keeps the register's columns only, dropping the join used to reach a parent. */
export function cleanRow(row: Row, columns: readonly string[]): Row {
  const out: Row = {};
  for (const c of columns) if (c in row) out[c] = row[c];
  return out;
}

export function tablePaths(spec: Pick<ExportTableSpec, 'group' | 'table'>): { json: string; csv: string } {
  return { json: `data/${spec.group}/${spec.table}.json`, csv: `data/${spec.group}/${spec.table}.csv` };
}

export function tableFiles(spec: ExportTableSpec, rows: Row[]): { entry: TableFiles; files: ExportFile[] } {
  const paths = tablePaths(spec);
  return {
    entry: { table: spec.table, group: spec.group, rows: rows.length, files: paths },
    files: [
      { path: paths.json, content: JSON.stringify(rows, null, 2) + '\n' },
      { path: paths.csv, content: rowsToCsv(rows) },
    ],
  };
}

export interface ManifestInput {
  organizationId: string;
  organizationName: string | null;
  generatedAt: string;
  generatedBy: string;
  tables: TableFiles[];
  excluded: ExportRegister['excluded'];
  /** sha256 of each file, by path. */
  checksums: Record<string, string>;
}

export function buildManifest(m: ManifestInput) {
  return {
    format: EXPORT_FORMAT,
    format_version: EXPORT_FORMAT_VERSION,
    organization_id: m.organizationId,
    organization_name: m.organizationName,
    generated_at: m.generatedAt,
    generated_by: m.generatedBy,
    tables: m.tables.map(t => ({
      table: t.table, group: t.group, rows: t.rows,
      files: { json: { path: t.files.json, sha256: m.checksums[t.files.json] }, csv: { path: t.files.csv, sha256: m.checksums[t.files.csv] } },
    })),
    excluded: m.excluded,
  };
}

/** Row counts by table, as the export is recorded and audited. */
export function rowCounts(tables: TableFiles[]): Record<string, number> {
  return Object.fromEntries(tables.map(t => [t.table, t.rows]));
}

/** What every checksum is computed over, in a stable order; its own sha256 is the export's digest. */
export function digestInput(checksums: Record<string, string>): string {
  return Object.keys(checksums).sort().map(p => `${checksums[p]}  ${p}`).join('\n') + '\n';
}

export function exportFileName(organizationId: string, generatedAt: string): string {
  return `rasmalak-data-${organizationId.slice(0, 8)}-${generatedAt.slice(0, 10)}.zip`;
}

/** Both languages, since the file may be read by someone other than the person who downloaded it. */
export function readme(m: { organizationName: string | null; generatedAt: string; excluded: ExportRegister['excluded'] }): string {
  const name = m.organizationName ?? '';
  const by = (reason: ExclusionReason) => m.excluded.filter(e => e.reason === reason).map(e => e.table).join(', ') || '-';
  return [
    'نسخة من بيانات المنشأة على رسمالك',
    `المنشأة: ${name}`,
    `أُنشئت في: ${m.generatedAt}`,
    '',
    'كل جدول في ملفين: JSON (البيانات كما هي) وCSV (يُفتح في برامج الجداول). ملف manifest.json يذكر عدد الصفوف في كل جدول وبصمة sha256 لكل ملف.',
    'المبالغ بالوحدة الصغرى للعملة، كما تُحفظ: الدينار الأردني ألف فلس، فالقيمة 1500000 تعني 1500 دينار.',
    'الجداول الشخصية (الموافقات، المحادثات مع المساعد، التقدّم في الدروس، التنبيهات) فيها سجلاتك أنت فقط، لا سجلات بقية الأعضاء.',
    'لا تشمل النسخة بيانات الدخول إلى الخدمات المتصلة ولا مفاتيح الواجهة البرمجية، ولا سجلات الفوترة، ولا سجلات التشغيل الداخلية.',
    'أرقام الضريبة والهوية للعملاء والموردين تظهر بآخر أربعة أرقام فقط، كما في بقية التطبيق.',
    'الملفات المرفوعة نفسها لا تُضمَّن؛ تُذكر بياناتها الوصفية فقط.',
    '',
    'Rasmalak SME: a copy of the organization\'s data',
    `Organization: ${name}`,
    `Generated at: ${m.generatedAt}`,
    '',
    'Each table comes as two files: JSON (the data as stored) and CSV (opens in spreadsheet programs). manifest.json lists the row count of every table and the sha256 of every file.',
    'Amounts are in the currency\'s minor unit, as stored: one Jordanian dinar is 1,000 fils, so 1500000 means 1,500 JOD.',
    'Personal tables (consents, assistant conversations, lesson progress, notifications) hold your own records only, not other members\'.',
    `Not included: credentials of connected services and API keys (${by('credentials')}), integration settings (${by('integration_settings')}), billing records (${by('billing')}) and internal processing records (${by('internal')}).`,
    'Tax and identity numbers of customers and suppliers show their last four digits only, as everywhere else in the app.',
    'Uploaded files themselves are not included; their metadata is.',
    '',
  ].join('\r\n');
}
