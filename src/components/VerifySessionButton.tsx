import React from 'react';
import { ExternalLink } from 'lucide-react';

export function VerifySessionButton() {
  return (
    <a
      href="https://www.youtube.com"
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-2 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-sm font-medium transition-colors"
    >
      <ExternalLink className="w-4 h-4" />
      Verify Browser Session
    </a>
  );
}

