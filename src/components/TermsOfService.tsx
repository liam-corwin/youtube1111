import React from 'react';

export function TermsOfService() {
  return (
    <div className="max-w-4xl mx-auto p-6 md:p-8 bg-white rounded-2xl shadow-sm border border-slate-200 mt-6 mb-12">
      <h1 className="text-3xl font-bold text-slate-800 mb-6">Terms of Service</h1>
      <div className="prose prose-slate max-w-none text-slate-600 leading-relaxed space-y-6">
        <p>Last updated: {new Date().toLocaleDateString()}</p>
        
        <section>
          <h2 className="text-xl font-semibold text-slate-800 mb-3">1. Acceptance of Terms</h2>
          <p>By accessing and using the YouTube Channel Video Links Extractor, you accept and agree to be bound by the terms and provision of this agreement.</p>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-800 mb-3">2. Service Usage</h2>
          <p>This tool is designed for educational, research, and personal archiving purposes. You agree not to use the service for any illegal or unauthorized purpose. You must not, in the use of the service, violate any laws in your jurisdiction (including but not limited to copyright laws).</p>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-800 mb-3">3. Copyright and Content Ownership</h2>
          <p>We do not host or own any of the video content extracted via this tool. All content belongs to their respective owners. Users are solely responsible for ensuring they have the right to download and use the extracted materials. We strongly discourage the downloading of copyrighted material without permission from the copyright holder.</p>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-800 mb-3">4. Limitation of Liability</h2>
          <p>In no event shall we be liable for any direct, indirect, incidental, special, consequential or exemplary damages resulting from your use of the service or any third-party services accessed through our tool.</p>
        </section>

        <section>
          <h2 className="text-xl font-semibold text-slate-800 mb-3">5. Disclaimer of Warranties</h2>
          <p>The service is provided on an "as is" and "as available" basis. We make no warranties, expressed or implied, and hereby disclaim and negate all other warranties including, without limitation, implied warranties or conditions of merchantability, fitness for a particular purpose, or non-infringement of intellectual property or other violation of rights.</p>
        </section>
      </div>
    </div>
  );
}
