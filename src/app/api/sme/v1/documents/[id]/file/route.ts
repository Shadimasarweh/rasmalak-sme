import { requireUser } from '@/lib/serverAuth';
import { correlationIdFrom, orgIdFrom, uuidParam } from '@/sme/api/route';
import { SmeError, fromDbError, toResponse } from '@/sme/api/errors';
import { sniffMime } from '@/sme/documents/domain/fields';

// AI-02 preview: the file, read under the caller's RLS, sent only when its bytes are the image or
// PDF it was declared to be. It is never served as HTML: the type is fixed, sniffing is off, and
// the browser is told to download rather than open it if it is ever loaded directly.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const correlationId = correlationIdFrom(request);
  try {
    const auth = await requireUser(request);
    if ('error' in auth) return auth.error;
    const org = orgIdFrom(request);
    const id = uuidParam((await params).id);
    const { data: doc, error } = await auth.client.from('sme_documents').select('storage_path, mime_type').eq('org_id', org).eq('id', id).maybeSingle();
    if (error) throw fromDbError(error);
    if (!doc) throw new SmeError('NOT_FOUND', { entity: 'document' });
    const download = await auth.client.storage.from('sme-documents').download(doc.storage_path);
    if (download.error || !download.data) throw new SmeError('NOT_FOUND', { entity: 'file' });
    const bytes = new Uint8Array(await download.data.arrayBuffer());
    if (sniffMime(bytes) !== doc.mime_type) throw new SmeError('UNSUPPORTED_FILE_TYPE', { reason: 'content_mismatch' });
    return new Response(bytes, {
      status: 200,
      headers: {
        'content-type': doc.mime_type,
        'content-length': String(bytes.byteLength),
        'content-disposition': 'attachment',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, no-store',
        'x-correlation-id': correlationId,
      },
    });
  } catch (err) {
    return toResponse(err, correlationId);
  }
}
