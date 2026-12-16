'use client';

import Image from 'next/image';
import { useState } from 'react';
import { ArrowRight, Check, Copy, KeyRound } from 'lucide-react';
import { copyTextSafely } from '@/lib/wjf/clipboard';
import type { ApiKeyScope } from '@/lib/wjf/types';
import { WJF_LICENSE_NAME } from '@/lib/wjf/license';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION } from '@/lib/wjf/version';

export interface IssuedTokenSecret {
  name: string;
  scope: ApiKeyScope;
  rawToken: string;
}

interface TokenOnboardingGateProps {
  adminEmail: string;
  token: IssuedTokenSecret;
  onDone: () => void;
}

export default function TokenOnboardingGate({
  adminEmail,
  token,
  onDone,
}: TokenOnboardingGateProps) {
  const [copied, setCopied] = useState(false);

  function handleCopy() {
    copyTextSafely(token.rawToken);
    setCopied(true);
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-between px-4 py-10 sm:px-6">
      <div className="max-w-2xl w-full mx-auto my-auto space-y-6">
        <div>
          <div className="flex items-center gap-2.5 text-slate-900 mb-2">
            <Image
              src="/assets/aistudio/Gemini_Generated_Image_98yyw198yyw198yy_3b83aad3.jpeg"
              alt="WJ_Fikiyubir logo"
              width={28}
              height={28}
              referrerPolicy="no-referrer"
              className="w-7 h-7 rounded border border-slate-200 object-cover shrink-0"
            />
            <span className="font-display text-lg font-bold tracking-tight">
              WJ_Fikiyubir
            </span>
            <span className="text-slate-400" aria-hidden="true">
              /
            </span>
            <span className="text-xs font-mono text-slate-500">
              Studio v{WJF_STUDIO_VERSION}
            </span>
            <span className="text-[10px] font-mono font-semibold tracking-wider uppercase text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded-sm">
              {WJF_RELEASE_STAGE}
            </span>
          </div>
          <h1 className="font-display text-2xl font-bold text-slate-900 tracking-tight text-balance">
            Copy Your New API Token Before Continuing
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
            Issued under <span className="font-medium text-slate-900">{adminEmail}</span>. Copy this
            secret now to unlock the WJF Console. Once you click Done, the raw token is permanently
            cleared and only its prefix remains visible.
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <KeyRound className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="font-display text-sm font-bold text-slate-900">
                  {token.name}
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Scope: <span className="font-mono font-medium text-slate-900">{token.scope}</span>
                </p>
              </div>
            </div>
            <span className="text-xs font-medium text-slate-600 shrink-0">
              {copied ? 'Copied' : 'Required'}
            </span>
          </div>

          <div className="bg-slate-900 text-slate-100 font-mono text-xs px-3.5 py-3 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <code data-testid="wjf-issued-api-token" className="break-all">
              {token.rawToken}
            </code>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-sans font-medium text-white bg-teal-700 hover:bg-teal-800 rounded shrink-0 whitespace-nowrap"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  Copy API Token
                </>
              )}
            </button>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2 text-xs">
            <Check
              className={`w-3.5 h-3.5 ${copied ? 'text-teal-700' : 'text-slate-300'}`}
              aria-hidden="true"
            />
            <span className={copied ? 'text-slate-900 font-medium' : 'text-slate-500'}>
              New API token copied
            </span>
          </div>

          <button
            type="button"
            disabled={!copied}
            onClick={onDone}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 disabled:text-slate-500 rounded-md transition-colors whitespace-nowrap"
          >
            Done — Return to WJF Console
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>

          {!copied && (
            <p className="text-xs text-slate-500 text-center">
              Copy the API token above to unlock Done and return to WJF. After Done, the secret
              cannot be displayed again.
            </p>
          )}
        </div>
      </div>

      <footer className="text-center text-xs text-slate-500 mt-8">
        WJ_Fikiyubir Studio v{WJF_STUDIO_VERSION} {WJF_RELEASE_STAGE} · Indefinite Beta · {WJF_LICENSE_NAME}
      </footer>
    </div>
  );
}
