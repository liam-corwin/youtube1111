import React from 'react';
import { ExternalLink } from 'lucide-react';

export function VerifySessionButton() {
  return (
    <a
      href="https://www.youtube.com"
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-2 px-4 py-2 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 text-zinc-700 dark:text-zinc-200 rounded-lg text-xs font-semibold uppercase tracking-wider transition-colors"
    >
      <ExternalLink className="w-4 h-4 text-[#E04F26]" />
      Verify Browser Session
    </a>
  );
}

