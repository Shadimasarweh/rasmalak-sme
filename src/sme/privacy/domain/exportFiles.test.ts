import { describe, expect, it } from 'vitest';
import {
  buildManifest, cleanRow, columnsOf, digestInput, exportFileName, readme, rowCounts, rowsToCsv, tableFiles, type ExportTableSpec,
} from './exportFiles';

const spec: ExportTableSpec = { table: 'sme_transactions', group: 'money', org_column: 'org_id', parent: null, order_by: 'id', columns: ['id', 'amount_minor'] };

describe('rowsToCsv', () => {
  it('starts with a BOM and keeps every column seen in any row', () => {
    const csv = rowsToCsv([{ id: 1, a: 'x' }, { id: 2, b: 'y' }]);
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv.slice(1).split('\r\n')).toEqual(['id,a,b', '1,x,', '2,,y', '']);
  });
  it('quotes commas, quotes and new lines, writes nested values as JSON and nulls as empty', () => {
    const csv = rowsToCsv([{ t: 'a,"b"\nc', j: { k: [1, 2] }, n: null, ar: 'مبيعات' }]);
    expect(csv.slice(1).split('\r\n')[1]).toBe('"a,""b""\nc","{""k"":[1,2]}",,مبيعات');
  });
  it('an empty table is a header-less single line', () => {
    expect(rowsToCsv([])).toBe('﻿\r\n');
  });
});

describe('cleanRow', () => {
  it('keeps the register’s columns only, dropping the parent join', () => {
    expect(cleanRow({ id: 1, name: 'n', export_parent: { org_id: 'o' } }, ['id', 'name'])).toEqual({ id: 1, name: 'n' });
  });
});

describe('tableFiles and the manifest', () => {
  const rows = [{ id: 'a', amount_minor: 1500000 }, { id: 'b', amount_minor: -250 }];
  const { entry, files } = tableFiles(spec, rows);

  it('writes JSON and CSV under the table’s group', () => {
    expect(entry).toEqual({ table: 'sme_transactions', group: 'money', rows: 2, files: { json: 'data/money/sme_transactions.json', csv: 'data/money/sme_transactions.csv' } });
    expect(JSON.parse(files[0].content)).toEqual(rows);
    expect(files.map(f => f.path)).toEqual(['data/money/sme_transactions.json', 'data/money/sme_transactions.csv']);
  });

  it('lists counts and checksums, and what was left out', () => {
    const checksums = { 'data/money/sme_transactions.json': 'j'.repeat(64), 'data/money/sme_transactions.csv': 'c'.repeat(64) };
    const m = buildManifest({ organizationId: 'org', organizationName: 'Org', generatedAt: '2026-12-06T10:00:00.000Z', generatedBy: 'u',
      tables: [entry], excluded: [{ table: 'api_keys', reason: 'credentials' }], checksums });
    expect(m.tables[0]).toEqual({ table: 'sme_transactions', group: 'money', rows: 2,
      files: { json: { path: 'data/money/sme_transactions.json', sha256: 'j'.repeat(64) }, csv: { path: 'data/money/sme_transactions.csv', sha256: 'c'.repeat(64) } } });
    expect(m.excluded).toEqual([{ table: 'api_keys', reason: 'credentials' }]);
    expect(rowCounts([entry])).toEqual({ sme_transactions: 2 });
  });
});

describe('digestInput', () => {
  it('does not depend on the order files were added', () => {
    expect(digestInput({ b: '2', a: '1' })).toBe(digestInput({ a: '1', b: '2' }));
    expect(digestInput({ a: '1' })).toBe('1  a\n');
  });
});

describe('readme and file name', () => {
  it('names what is left out, in both languages', () => {
    const text = readme({ organizationName: 'Org A', generatedAt: '2026-12-06T10:00:00.000Z',
      excluded: [{ table: 'api_keys', reason: 'credentials' }, { table: 'sme_outbox', reason: 'internal' }] });
    expect(text).toContain('Org A');
    expect(text).toContain('credentials of connected services and API keys (api_keys)');
    expect(text).toContain('internal processing records (sme_outbox)');
    expect(text).toContain('1500000 means 1,500 JOD');
    expect(text).toContain('الدينار الأردني ألف فلس');
    expect(text).toContain('last four digits only');
  });
  it('dates the file', () => {
    expect(exportFileName('00000000-0000-4000-a000-00000000000a', '2026-12-06T10:00:00.000Z')).toBe('rasmalak-data-00000000-2026-12-06.zip');
  });
  it('columnsOf keeps first-seen order', () => {
    expect(columnsOf([{ b: 1, a: 1 }, { c: 1, a: 2 }])).toEqual(['b', 'a', 'c']);
  });
});
