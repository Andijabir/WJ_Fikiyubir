'use client';

import Image from 'next/image';
import { useState } from 'react';
import { ArrowRight, Check, Copy, KeyRound, ShieldAlert } from 'lucide-react';
import { copyTextSafely } from '@/lib/wjf/clipboard';
import { WJF_LICENSE_NAME } from '@/lib/wjf/license';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION } from '@/lib/wjf/version';

interface OnboardingGateProps {
  adminEmail: string;
  starterApiKey: string | null;
  deletionSeed: string;
  onDone: () => void;
}

export default function OnboardingGate({
  adminEmail,
  starterApiKey,
  deletionSeed,
  onDone,
}: OnboardingGateProps) {
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedSeed, setCopiedSeed] = useState(false);

  const canProceed = (starterApiKey ? copiedKey : true) && copiedSeed;

  function handleCopyKey() {
    if (!starterApiKey) return;
    copyTextSafely(starterApiKey);
    setCopiedKey(true);
  }

  function handleCopySeed() {
    copyTextSafely(deletionSeed);
    setCopiedSeed(true);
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
            Copy Your Setup Credentials Before Entering
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
            Signed in as <span className="font-medium text-slate-900">{adminEmail}</span>. Copy both
            credentials below before continuing to the WJF Console. Once you click Done, neither
            secret will be shown again.
          </p>
        </div>

        <div className="space-y-4">
          {starterApiKey && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <KeyRound className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <h2 className="font-display text-sm font-bold text-slate-900">
                      1. Starter Public API Key
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Embed this key in your website or client app to authenticate requests to WJF.
                    </p>
                  </div>
                </div>
                <span className="text-xs font-medium text-slate-600 shrink-0">
                  {copiedKey ? 'Copied' : 'Required'}
                </span>
              </div>

              <div className="bg-slate-900 text-slate-100 font-mono text-xs px-3.5 py-3 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <code data-testid="wjf-onboarding-api-key" className="break-all">
                  {starterApiKey}
                </code>
                <button
                  type="button"
                  onClick={handleCopyKey}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-sans font-medium text-white bg-teal-700 hover:bg-teal-800 rounded shrink-0 whitespace-nowrap"
                >
                  {copiedKey ? (
                    <>
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      Copy Public Key
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          <div className="bg-white border border-amber-300 rounded-lg p-5 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <h2 className="font-display text-sm font-bold text-slate-900">
                    {starterApiKey ? '2. ' : ''}8-Word Deletion Seed
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Stored only as an irreversible hash. Required if you ever export/wipe or uninstall
                    this WJF instance.
                  </p>
                </div>
              </div>
              <span className="text-xs font-medium text-slate-600 shrink-0">
                {copiedSeed ? 'Copied' : 'Required'}
              </span>
            </div>

            <div className="bg-slate-900 text-slate-100 font-mono text-xs px-3.5 py-3 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <code data-testid="wjf-onboarding-deletion-seed" className="break-words">
                {deletionSeed}
              </code>
              <button
                type="button"
                onClick={handleCopySeed}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-sans font-medium text-white bg-amber-800 hover:bg-amber-900 rounded shrink-0 whitespace-nowrap"
              >
                {copiedSeed ? (
                  <>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    Copy Deletion Seed
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="text-xs text-slate-600 space-y-1">
            {starterApiKey && (
              <div className="flex items-center gap-2">
                <Check
                  className={`w-3.5 h-3.5 ${copiedKey ? 'text-teal-700' : 'text-slate-300'}`}
                  aria-hidden="true"
                />
                <span className={copiedKey ? 'text-slate-900 font-medium' : 'text-slate-500'}>
                  Starter Public API Key copied
                </span>
              </div>
            )}
            <div className="flex items-center gap-2">
              <Check
                className={`w-3.5 h-3.5 ${copiedSeed ? 'text-teal-700' : 'text-slate-300'}`}
                aria-hidden="true"
              />
              <span className={copiedSeed ? 'text-slate-900 font-medium' : 'text-slate-500'}>
                8-Word Deletion Seed copied
              </span>
            </div>
          </div>

          <button
            type="button"
            disabled={!canProceed}
            onClick={onDone}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 disabled:text-slate-500 rounded-md transition-colors whitespace-nowrap"
          >
            Done — Enter WJF Console
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>

          {!canProceed && (
            <p className="text-xs text-slate-500 text-center">
              Copy both credentials above to unlock Done and enter WJF. After Done, both secrets are
              permanently cleared from this view.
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
