import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateApiKey } from '@/lib/wjf/auth';
import { sanitizeIdentifier } from '@/lib/wjf/crypto';
import { checkRateLimit, getClientIp } from '@/lib/wjf/rate-limit';
import {
  getState,
  recordAnalytics,
  saveState,
  saveStorageFile,
} from '@/lib/wjf/store';

const BLOCKED_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.xhtml',
  '.js',
  '.mjs',
  '.cjs',
  '.php',
  '.sh',
  '.exe',
  '.bat',
  '.cmd',
  '.ps1',
  '.jsp',
  '.asp',
  '.aspx',
]);

const BLOCKED_MIMES = new Set([
  'text/html',
  'application/xhtml+xml',
  'application/javascript',
  'text/javascript',
  'application/x-sh',
  'application/x-msdownload',
]);

function sanitizeSvgBytes(buf: Buffer): Buffer {
  let svg = buf.toString('utf8');
  svg = svg.replace(/<script[\s\S]*?<\/script>/gi, '');
  svg = svg.replace(/<script[^>]*\/>/gi, '');
  svg = svg.replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '');
  svg = svg.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  svg = svg.replace(/(?:javascript|vbscript|data:text\/html)\s*:/gi, 'blocked:');
  return Buffer.from(svg, 'utf8');
}

export async function POST(req: NextRequest) {
  const start = Date.now();
  const rl = checkRateLimit(`v1:upload:${getClientIp(req)}`, 60, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Storage upload rate limit exceeded' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
    );
  }

  const auth = authenticateApiKey(req, ['public_anon', 'storage_rw']);
  if (!auth.ok) {
    recordAnalytics({
      method: 'POST',
      path: '/api/v1/storage/upload',
      status: 401,
      latencyMs: Date.now() - start,
      source: 'storage',
    });
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }

  const state = getState();
  const contentType = req.headers.get('content-type') ?? '';

  let bucketName = 'public-assets';
  let filename = `upload-${Date.now()}.bin`;
  let mimeType = 'application/octet-stream';
  let bytes: Buffer;
  let temporary = false;

  if (contentType.includes('multipart/form-data')) {
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Multipart field "file" is required' }, { status: 400 });
    }
    bucketName = sanitizeIdentifier(String(form.get('bucket') ?? 'public-assets')) ?? 'public-assets';
    filename = file.name || filename;
    mimeType = file.type || mimeType;
    temporary = form.get('temporary') === 'true';
    bytes = Buffer.from(await file.arrayBuffer());
  } else {
    const body = await req.json().catch(() => null);
    if (!body || !body.base64 || !body.filename) {
      return NextResponse.json(
        { error: 'Send multipart/form-data (file) or JSON { filename, base64, bucket? }' },
        { status: 400 }
      );
    }
    bucketName = sanitizeIdentifier(String(body.bucket ?? 'public-assets')) ?? 'public-assets';
    filename = String(body.filename);
    mimeType = String(body.mimeType ?? 'image/png');
    temporary = Boolean(body.temporary);
    const cleaned = String(body.base64).replace(/^data:[^;]+;base64,/, '');
    bytes = Buffer.from(cleaned, 'base64');
  }

  if (bytes.byteLength === 0 || bytes.byteLength > 20 * 1024 * 1024) {
    return NextResponse.json({ error: 'File size must be between 1 byte and 20 MB' }, { status: 400 });
  }

  const lowerName = filename.trim().toLowerCase();
  const extMatch = lowerName.match(/\.[a-z0-9]+$/);
  const normalizedMime = mimeType.split(';')[0].trim().toLowerCase();
  if ((extMatch && BLOCKED_EXTENSIONS.has(extMatch[0])) || BLOCKED_MIMES.has(normalizedMime)) {
    return NextResponse.json(
      { error: 'Upload blocked by security policy: HTML and executable/script files are not allowed.' },
      { status: 400 }
    );
  }

  if (lowerName.endsWith('.svg') || normalizedMime === 'image/svg+xml') {
    bytes = sanitizeSvgBytes(bytes);
    mimeType = 'image/svg+xml';
  }

  const bucket = state.buckets.find((b) => b.name === bucketName);
  if (!bucket) {
    return NextResponse.json({ error: `Bucket "${bucketName}" does not exist` }, { status: 404 });
  }

  const safeKey = `${Date.now()}-${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  saveStorageFile(bucketName, safeKey, bytes);

  const obj = {
    id: `obj_${crypto.randomBytes(6).toString('hex')}`,
    bucket: bucketName,
    key: safeKey,
    mimeType,
    sizeBytes: bytes.byteLength,
    uploadedAt: new Date().toISOString(),
    temporary,
  };
  state.objects.unshift(obj);
  saveState(state);

  const url = `/api/v1/storage/files/${bucketName}/${safeKey}`;
  recordAnalytics({
    method: 'POST',
    path: '/api/v1/storage/upload',
    status: 201,
    latencyMs: Math.max(1, Date.now() - start),
    source: 'storage',
  });

  return NextResponse.json(
    {
      ok: true,
      object: obj,
      url,
    },
    { status: 201 }
  );
}
