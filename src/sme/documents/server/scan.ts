import 'server-only';

export type ScanResult = 'clean' | 'infected' | 'not_scanned';

/**
 * Where uploaded files will be scanned for malware once gate G7 chooses how (playbook §5, W3b-09
 * step 6). Until then nothing is scanned: every document is recorded as not_scanned, the file is
 * never rendered as HTML, and its type is checked from its bytes. G7 blocks production.
 */
export async function scanDocument(_bytes: Uint8Array): Promise<ScanResult> {
  return 'not_scanned';
}
