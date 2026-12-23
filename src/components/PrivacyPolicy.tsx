import React from 'react';

export function PrivacyPolicy() {
  return (
    <div className="max-w-4xl mx-auto p-6 md:p-8 bg-white rounded-2xl shadow-sm border border-slate-200 mt-6 mb-12">
      <h1 className="text-3xl font-bold text-slate-800 mb-6">Privacy Policy</h1>
      <div className="prose prose-slate max-w-none text-slate-600 leading-relaxed space-y-6">
        <p>Last updated: {new Date().toLocaleDateString()}</p>
        
        <section>
          <h2 className="text-xl font-semibold text-slate-800 mb-3">1. Information We Collect</h2>
          <p>We do not require users to create an account or provide any personal information to use the YouTube Channel Video Links Extractor. We may temporarily process the YouTube URLs you provide for the purpose of extraction and downloading, but this data is not stored on our servers.</p>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-800 mb-3">2. How We Use Your Information</h2>
          <p>Any information processed during your session is used solely to provide the extraction and conversion services you requested. We do not track individual users across sessions or sell any data to third parties.</p>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-800 mb-3">3. Third-Party Services</h2>
          <p>Our tool interacts with public YouTube APIs to retrieve video metadata. We are not affiliated with Google LLC or YouTube. By using this tool, you must also comply with YouTube's Terms of Service and Privacy Policy.</p>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-800 mb-3">4. Local Storage</h2>
          <p>We may use your browser's local storage to save temporary preferences (such as your current batch queue) strictly to improve your user experience during your current session. You can clear this data at any time through your browser settings.</p>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-800 mb-3">5. Changes to This Policy</h2>
          <p>We reserve the right to update this Privacy Policy at any time. Any changes will be reflected on this page with an updated revision date.</p>
        </section>
      </div>
    </div>
  );
}
