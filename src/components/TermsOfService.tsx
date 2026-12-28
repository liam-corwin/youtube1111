import React from 'react';

export function TermsOfService() {
  return (
    <div className="max-w-4xl mx-auto p-6 md:p-8 bg-white dark:bg-[#151921] rounded-xl border border-zinc-200 dark:border-zinc-800">
      <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 mb-6">Terms of Service</h1>
      <div className="max-w-none text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed space-y-6">
        <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">Last updated: {new Date().toLocaleDateString()}</p>

        <section>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-2">1. Acceptance of Terms</h2>
          <p>By accessing and using SoundDock, you accept and agree to be bound by the terms and provisions of this agreement.</p>
        </section>

        <section>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-2">2. Service Usage</h2>
          <p>SoundDock is designed for educational, research, and personal archiving workflows. You agree not to use the service for any unlawful purpose or in violation of applicable copyright laws.</p>
        </section>

        <section>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-2">3. Copyright and Content Ownership</h2>
          <p>SoundDock does not host or own third-party media content processed through the tool. All rights remain with their respective owners. You are responsible for ensuring you have permission to extract and convert any media you process.</p>
        </section>

        <section>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-2">4. Limitation of Liability</h2>
          <p>In no event shall SoundDock be liable for any direct, indirect, incidental, special, consequential, or exemplary damages resulting from your use of the service or third-party sources accessed through it.</p>
        </section>

        <section>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-2">5. Disclaimer of Warranties</h2>
          <p>The service is provided on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis without warranties of any kind, whether express or implied.</p>
        </section>
      </div>
    </div>
  );
}
