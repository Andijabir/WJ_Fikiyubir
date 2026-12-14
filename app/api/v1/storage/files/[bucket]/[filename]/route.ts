import { NextRequest, NextResponse } from 'next/server';
import { authenticateApiKey } from '@/lib/wjf/auth';
import { sanitizeIdentifier } from '@/lib/wjf/crypto';
import { checkRateLimit, getClientIp } from '@/lib/wjf/rate-limit';
import { getState, readStorageFile, recordAnalytics } from '@/lib/wjf/store';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ bucket: string; filename: string }> }
) {
  const rl = checkRateLimit(`v1:storage:${getClientIp(req)}`, 240, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Storage read rate limit exceeded' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  const start = Date.now();
  const { bucket: rawBucket, filename } = await context.params;
  const bucketName = sanitizeIdentifier(rawBucket);
  if (!bucketName) {
    return NextResponse.json({ error: 'Invalid bucket name' }, { status: 400 });
  }

  const state = getState();
  const bucket = state.buckets.find((b) => b.name === bucketName);
  if (!bucket) {
    return NextResponse.json({ error: 'Bucket not found' }, { status: 404 });
  }

  if (!bucket.publicRead) {
    const auth = authenticateApiKey(req, ['storage_rw']);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: 401 });
    }
  }

  const fileBytes = readStorageFile(bucketName, filename);
  if (!fileBytes) {
    return NextResponse.json({ error: 'Object not found' }, { status: 404 });
  }

  const meta = state.objects.find((o) => o.bucket === bucketName && o.key === filename);
  const contentType = meta?.mimeType || 'application/octet-stream';

  recordAnalytics({
    method: 'GET',
    path: `/api/v1/storage/files/${bucketName}/${filename}`,
    status: 200,
    latencyMs: Math.max(1, Date.now() - start),
    source: 'storage',
  });

  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Cache-Control': bucket.publicRead ? 'public, max-age=3600' : 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (contentType.includes('svg') || filename.toLowerCase().endsWith('.svg')) {
    headers['Content-Security-Policy'] = 'sandbox';
  }
  if (bucket.publicRead) {
    headers['Access-Control-Allow-Origin'] = '*';
  }

  return new NextResponse(new Uint8Array(fileBytes), {
    status: 200,
    headers,
  });
}
