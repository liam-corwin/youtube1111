import React from 'react';

export function PrivacyPolicy() {
  return (
    <div className="max-w-4xl mx-auto p-6 md:p-8 bg-white dark:bg-[#151921] rounded-xl border border-zinc-200 dark:border-zinc-800">
      <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 mb-6">Privacy Policy</h1>
      <div className="max-w-none text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed space-y-6">
        <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">Last updated: {new Date().toLocaleDateString()}</p>

        <section>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-2">1. Information We Collect</h2>
          <p>We do not require users to create an account or provide personal information to use SoundDock. We temporarily process the media URLs you provide solely for audio extraction and MP3 conversion, and do not retain them on our servers.</p>
        </section>

        <section>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-2">2. How We Use Your Information</h2>
          <p>Any URLs or optional session preferences processed during your session are used exclusively to fulfill the extraction and conversion tasks you initiate. We do not track users across sessions or sell data to third parties.</p>
        </section>

        <section>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-2">3. Third-Party Services</h2>
          <p>SoundDock interacts with public media endpoints to retrieve metadata and audio streams. SoundDock is an independent utility and is not affiliated with Google LLC, YouTube, SoundCloud, or other third-party platforms.</p>
        </section>

        <section>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-2">4. Local Storage</h2>
          <p>Your browser&apos;s local storage holds temporary workspace preferences—such as your theme, batch queue, extraction history, and optional cookies or proxy settings—strictly on your device. You can clear this data at any time.</p>
        </section>

        <section>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-2">5. Changes to This Policy</h2>
          <p>We may update this Privacy Policy from time to time. Updates take effect when published on this page.</p>
        </section>
      </div>
    </div>
  );
}
