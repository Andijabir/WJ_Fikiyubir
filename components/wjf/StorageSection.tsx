'use client';

import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Check, Copy, FileText, FolderPlus, RefreshCw, Trash2, Upload } from 'lucide-react';
import type { OverviewData } from './types';

interface StorageSectionProps {
  data: OverviewData;
  origin: string;
  authToken: string;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
  onRefresh: () => Promise<void>;
}

export default function StorageSection({
  data,
  origin,
  authToken,
  onAdminAction,
  onRefresh,
}: StorageSectionProps) {
  const [selectedBucket, setSelectedBucket] = useState<string>(
    data.buckets[0]?.name ?? 'public-assets'
  );
  const [newBucketName, setNewBucketName] = useState('');
  const [newBucketPublic, setNewBucketPublic] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [temporaryUpload, setTemporaryUpload] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [refreshingStorage, setRefreshingStorage] = useState(false);

  async function handleRefreshStorage() {
    setRefreshingStorage(true);
    try {
      await onRefresh();
    } finally {
      setRefreshingStorage(false);
    }
  }

  const activeBucket =
    data.buckets.find((b) => b.name === selectedBucket) ?? data.buckets[0] ?? null;
  const bucketObjects = data.objects.filter((o) => o.bucket === activeBucket?.name);

  async function handleCreateBucket(e: FormEvent) {
    e.preventDefault();
    const ok = await onAdminAction('/api/admin/storage', {
      action: 'create_bucket',
      name: newBucketName,
      publicRead: newBucketPublic,
    });
    if (ok) {
      setSelectedBucket(newBucketName.trim());
      setNewBucketName('');
    }
  }

  async function handleFileSelect(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !activeBucket) return;
    setUploadError(null);
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('bucket', activeBucket.name);
      form.append('temporary', String(temporaryUpload));

      const res = await fetch('/api/admin/storage', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
        body: form,
      });
      const out = await res.json();
      if (!res.ok) {
        setUploadError(out.error || 'Upload failed');
        return;
      }
      await onRefresh();
    } catch {
      setUploadError('Network error during file upload');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  }

  function copyUrl(id: string, relativeUrl: string) {
    const full = `${origin || ''}${relativeUrl}`;
    navigator.clipboard?.writeText(full);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
      {/* Buckets Sidebar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Buckets ({data.buckets.length})
            </h2>
            <button
              type="button"
              aria-label="Refresh storage"
              disabled={refreshingStorage}
              onClick={() => void handleRefreshStorage()}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-teal-700 hover:text-teal-800 hover:bg-teal-50 rounded whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${refreshingStorage ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              Refresh
            </button>
          </div>
          <div className="space-y-1">
            {data.buckets.map((b) => (
              <button
                key={b.name}
                type="button"
                onClick={() => setSelectedBucket(b.name)}
                className={`w-full flex items-center justify-between px-3 py-2 text-xs rounded-md transition-colors ${
                  activeBucket?.name === b.name
                    ? 'bg-teal-50 text-teal-900 font-semibold'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="font-mono truncate">{b.name}</span>
                <span className="text-[11px] text-slate-500">
                  {b.publicRead ? 'Public' : 'Private'}
                </span>
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleCreateBucket} className="pt-4 border-t border-slate-200 space-y-2.5">
          <h3 className="text-xs font-semibold text-slate-800">Create Bucket</h3>
          <input
            type="text"
            required
            aria-label="New bucket name"
            value={newBucketName}
            onChange={(e) => setNewBucketName(e.target.value)}
            placeholder="user-avatars"
            className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
          />
          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={newBucketPublic}
              onChange={(e) => setNewBucketPublic(e.target.checked)}
              className="accent-teal-700"
            />
            Public read access (static sites)
          </label>
          <button
            type="submit"
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
          >
            <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
            Create Bucket
          </button>
        </form>
      </div>

      {/* Objects Gallery */}
      <div className="lg:col-span-3 space-y-5">
        {activeBucket && (
          <>
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-display text-base font-semibold text-slate-900 font-mono">
                      {activeBucket.name}
                    </h2>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`text-xs font-medium ${
                        activeBucket.publicRead ? 'text-green-700' : 'text-amber-700'
                      }`}
                    >
                      {activeBucket.publicRead ? 'Public Fetch Enabled' : 'Token Required'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono">
                    Fetch route: /api/v1/storage/files/{activeBucket.name}/&lt;key&gt;
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onAdminAction('/api/admin/storage', {
                        action: 'toggle_bucket_public',
                        name: activeBucket.name,
                      })
                    }
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                  >
                    Switch to {activeBucket.publicRead ? 'Private' : 'Public'}
                  </button>

                  <label className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md cursor-pointer whitespace-nowrap">
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    {uploading ? 'Uploading...' : 'Upload Image / File'}
                    <input
                      type="file"
                      onChange={handleFileSelect}
                      disabled={uploading}
                      className="sr-only"
                    />
                  </label>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={temporaryUpload}
                  onChange={(e) => setTemporaryUpload(e.target.checked)}
                  className="accent-teal-700"
                />
                Mark next upload as temporary (eligible for Data Retention purge cron)
              </label>

              {uploadError && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-md">
                  {uploadError}
                </div>
              )}
            </div>

            {bucketObjects.length === 0 ? (
              <div className="bg-white border border-dashed border-slate-300 rounded-lg p-10 text-center text-sm text-slate-500">
                No files uploaded to &ldquo;{activeBucket.name}&rdquo; yet. Upload an image above or send a multipart POST to <span className="font-mono">/api/v1/storage/upload</span>.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                {bucketObjects.map((obj) => {
                  const fileUrl = `/api/v1/storage/files/${obj.bucket}/${obj.key}`;
                  const isImage = obj.mimeType.startsWith('image/');
                  return (
                    <div
                      key={obj.id}
                      className="border border-slate-200 rounded-lg overflow-hidden flex flex-col bg-white"
                    >
                      <div className="h-36 bg-slate-100 flex items-center justify-center overflow-hidden border-b border-slate-200">
                        {isImage && activeBucket.publicRead ? (
                          <img
                            src={fileUrl}
                            alt={obj.key}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="flex flex-col items-center gap-1.5 text-slate-500">
                            <FileText className="w-7 h-7" aria-hidden="true" />
                            <span className="text-[11px] font-mono">{obj.mimeType}</span>
                          </div>
                        )}
                      </div>
                      <div className="p-3 flex-1 flex flex-col justify-between gap-3">
                        <div>
                          <div className="text-xs font-mono font-medium text-slate-900 truncate" title={obj.key}>
                            {obj.key}
                          </div>
                          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500 tabular-nums">
                            <span>{(obj.sizeBytes / 1024).toFixed(1)} KB</span>
                            <span aria-hidden="true">·</span>
                            <span>{obj.temporary ? 'Temporary' : 'Persistent'}</span>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => copyUrl(obj.id, fileUrl)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap"
                          >
                            {copiedId === obj.id ? (
                              <>
                                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                Copied URL
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                                Copy URL
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            aria-label={`Delete file ${obj.key}`}
                            onClick={() =>
                              onAdminAction('/api/admin/storage', {
                                action: 'delete_object',
                                objectId: obj.id,
                              })
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-500 hover:text-red-700 hover:bg-red-50 rounded whitespace-nowrap"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
