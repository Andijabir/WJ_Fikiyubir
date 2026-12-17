'use client';

import { AlertTriangle, CreditCard } from 'lucide-react';

export default function PaymentGatewaySection() {
  return (
    <div className="space-y-6">
      <div
        role="status"
        className="bg-amber-50 border border-amber-300 rounded-lg p-5 flex items-start gap-3"
      >
        <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <h2 className="font-display text-base font-semibold text-amber-950">
            Payment Gateway Notice
          </h2>
          <p className="text-sm text-amber-900 font-medium">
            unfortunaly with the current app, Payment is non-applicable. we wish, but not right now.
          </p>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-5 flex items-start gap-3">
        <CreditCard className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Status: Unavailable in Current Release
          </h3>
          <p className="text-xs text-slate-600 leading-relaxed">
            No checkout provider, billing webhook, or payment processing is active in WJ_Fikiyubir right now.
          </p>
        </div>
      </div>
    </div>
  );
}
