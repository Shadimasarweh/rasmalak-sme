import { requireUser } from '@/lib/serverAuth';
import { callRpc, correlationIdFrom, idempotencyKeyFrom, orgIdFrom, parseBody } from '@/sme/api/route';
import { toResponse } from '@/sme/api/errors';
import { exportBody } from '@/sme/privacy/api/schemas';
import { buildDataExport } from '@/sme/privacy/server/export';

// Larger organizations take a while to read table by table.
export const maxDuration = 60;

// F5.09: the owner's copy of all the organization's data, as a ZIP of CSV and JSON. Read under
// the owner's RLS, then recorded and audited (R12) before the file is returned.
export async function POST(request: Request): Promise<Response> {
  const correlationId = correlationIdFrom(request);
  try {
    const auth = await requireUser(request);
    if ('error' in auth) return auth.error;
    const org = orgIdFrom(request);
    const key = idempotencyKeyFrom(request);
    await parseBody(request, exportBody);

    const out = await buildDataExport(auth.client, org, auth.userId);
    await callRpc(auth.client, 'sme_record_data_export', {
      p_org: org, p_tables: out.counts, p_digest: out.digest, p_correlation_id: correlationId, p_idem: key,
    });

    // Streamed in chunks so a large export is not held to the buffered response size limit.
    const bytes = new Uint8Array(out.zip);
    const CHUNK = 256 * 1024;
    let offset = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) { controller.close(); return; }
        controller.enqueue(bytes.subarray(offset, offset + CHUNK));
        offset += CHUNK;
      },
    });
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-length': String(bytes.length),
        'content-disposition': `attachment; filename="${out.fileName}"`,
        'cache-control': 'no-store',
        'x-correlation-id': correlationId,
      },
    });
  } catch (err) {
    return toResponse(err, correlationId);
  }
}
