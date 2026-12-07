import { describe, expect, it } from 'vitest';
import { safeNextPath } from './routes';

describe('safeNextPath', () => {
  it('accepts app paths', () => {
    expect(safeNextPath('/sme/money/receivables?status=overdue')).toBe('/sme/money/receivables?status=overdue');
  });

  it('maps links made before the rename', () => {
    expect(safeNextPath('/crm/invite/abc')).toBe('/sme/invite/abc');
  });

  it('refuses other sites and paths outside the app', () => {
    for (const raw of ['https://evil.example/sme/', '//evil.example/sme/', '/sme/\\evil', '/login', '/crm', '', null, undefined]) {
      expect(safeNextPath(raw)).toBeNull();
    }
  });
});
