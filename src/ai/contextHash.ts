/**
 * Deterministic Evidence Hashing
 * ==============================
 * A SHA-256 fingerprint of the evidence an answer rested on, so a trace can show exactly what
 * data produced it, and the same evidence always gives the same hash. Ported from consumer main
 * @720f174, where it fingerprinted a personal financial context. Order and key order do not
 * matter; everything else does.
 */

import type { EvidenceItem } from './context/sliceTypes';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map(k => [k, canonical((value as Record<string, unknown>)[k])]));
  }
  return value;
}

async function sha256Hex(data: string): Promise<string> {
  const encoded = new TextEncoder().encode(data);
  const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function computeEvidenceHash(evidence: EvidenceItem[]): Promise<string> {
  const sorted = [...evidence].sort((a, b) => a.id.localeCompare(b.id));
  return sha256Hex(JSON.stringify(canonical(sorted)));
}
