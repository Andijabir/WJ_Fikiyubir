import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { sanitizeIdentifier } from '@/lib/wjf/crypto';
import {
  deleteStorageFile,
  getState,
  saveState,
  saveStorageFile,
} from '@/lib/wjf/store';

export async function POST(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const contentType = req.headers.get('content-type') ?? '';
  const state = getState();

  if (contentType.includes('multipart/form-data')) {
    const form = await req.formData().catch(() => null);
    if (!form) {
      return NextResponse.json({ error: 'Invalid multipart form data' }, { status: 400 });
    }
    const file = form.get('file');
    const bucketName = sanitizeIdentifier(String(form.get('bucket') ?? 'public-assets'));
    const temporary = form.get('temporary') === 'true';

    if (!bucketName) {
      return NextResponse.json({ error: 'Invalid bucket name' }, { status: 400 });
    }
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'File is required' }, { status: 400 });
    }

    const bucket = state.buckets.find((b) => b.name === bucketName);
    if (!bucket) {
      return NextResponse.json({ error: `Bucket "${bucketName}" not found` }, { status: 404 });
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const safeKey = `${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    saveStorageFile(bucketName, safeKey, bytes);

    const obj = {
      id: `obj_${crypto.randomBytes(6).toString('hex')}`,
      bucket: bucketName,
      key: safeKey,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: bytes.byteLength,
      uploadedAt: new Date().toISOString(),
      temporary,
    };

    state.objects.unshift(obj);
    saveState(state);

    return NextResponse.json({
      ok: true,
      object: obj,
      publicUrl: `/api/v1/storage/files/${bucketName}/${safeKey}`,
    });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }

  if (body.action === 'create_bucket') {
    const name = sanitizeIdentifier(String(body.name ?? ''));
    if (!name) {
      return NextResponse.json({ error: 'Invalid bucket name' }, { status: 400 });
    }
    if (state.buckets.some((b) => b.name === name)) {
      return NextResponse.json({ error: 'Bucket already exists' }, { status: 409 });
    }
    state.buckets.push({
      name,
      publicRead: Boolean(body.publicRead ?? true),
      createdAt: new Date().toISOString(),
    });
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'toggle_bucket_public') {
    const bucket = state.buckets.find((b) => b.name === body.name);
    if (!bucket) return NextResponse.json({ error: 'Bucket not found' }, { status: 404 });
    bucket.publicRead = !bucket.publicRead;
    saveState(state);
    return NextResponse.json({ ok: true, publicRead: bucket.publicRead });
  }

  if (body.action === 'delete_object') {
    const obj = state.objects.find((o) => o.id === body.objectId);
    if (!obj) return NextResponse.json({ error: 'Object not found' }, { status: 404 });
    deleteStorageFile(obj.bucket, obj.key);
    state.objects = state.objects.filter((o) => o.id !== obj.id);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Unsupported storage action' }, { status: 400 });
}
