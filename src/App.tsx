/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect } from "react";
import { BatchProcessor } from "./components/BatchProcessor";
import { ensureDefaultUserAgents } from "./lib/userAgents";
import { ChannelExtractor } from "./components/ChannelExtractor";
import { TitleExtractor } from "./components/TitleExtractor";
import { HistoryView } from "./components/HistoryView";
import { PrivacyPolicy } from "./components/PrivacyPolicy";
import { TermsOfService } from "./components/TermsOfService";
import { ContactSupport } from "./components/ContactSupport";
import { SettingsPage } from "./components/SettingsPage";
import { Disc3, Settings, ListVideo, FileText, Clock } from "lucide-react";

import { Toaster } from "react-hot-toast";

export default function App() {
  const [activeTab, setActiveTab] = useState<'extractor' | 'titles' | 'batch' | 'history' | 'privacy' | 'terms' | 'contact' | 'settings'>('extractor');
  const [batchInput, setBatchInput] = useState("");

  useEffect(() => {
    ensureDefaultUserAgents();
  }, []);

  const handleSendToBatch = (urls: string[]) => {
    setBatchInput(prev => {
      const existing = prev.split('\n').map(l => l.trim()).filter(Boolean);
      const combined = Array.from(new Set([...existing, ...urls]));
      return combined.join('\n');
    });
    setActiveTab('batch');
  };

  return (
    <div className="flex flex-col min-h-screen w-full bg-slate-50 font-sans text-slate-900">
      <Toaster position="bottom-right" toastOptions={{ className: 'text-sm font-medium' }} />
      {/* Header Navigation */}
      <header className="flex flex-col sm:flex-row items-center justify-between px-6 sm:px-8 py-4 bg-white border-b border-slate-200 shrink-0 gap-4 sm:gap-0 mb-6 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-indigo-600 rounded-xl flex items-center justify-center shrink-0">
            <Disc3 className="w-6 h-6 text-white" />
          </div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            YouTube to MP3 <span className="text-indigo-600">Bulk Downloader</span>
          </h1>
        </div>
        <div className="flex items-center bg-slate-100 p-2 rounded-xl">
          <button onClick={() => setActiveTab('settings')} className="p-2 hover:bg-white rounded-lg transition-colors" title="Settings">
            <Settings className="w-6 h-6 text-slate-500" />
          </button>
        </div>
      </header>

      {/* Tab Navigation */}
      <div className="flex flex-wrap px-4 sm:px-8 bg-slate-50 shrink-0 gap-2 mb-6">
        <button 
          onClick={() => setActiveTab('extractor')}
          className={`px-4 sm:px-6 py-3 text-xs sm:text-sm font-bold uppercase tracking-wider flex items-center gap-2 transition-colors rounded-xl ${activeTab === 'extractor' ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100'}`}
        >
          <ListVideo className="w-4 h-4" />
          Channel Extractor
        </button>
        <button 
          onClick={() => setActiveTab('titles')}
          className={`px-4 sm:px-6 py-3 text-xs sm:text-sm font-bold uppercase tracking-wider flex items-center gap-2 transition-colors rounded-xl ${activeTab === 'titles' ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100'}`}
        >
          <FileText className="w-4 h-4" />
          Title Extractor
        </button>
        <button 
          onClick={() => setActiveTab('batch')}
          className={`px-4 sm:px-6 py-3 text-xs sm:text-sm font-bold uppercase tracking-wider flex items-center gap-2 transition-colors rounded-xl ${activeTab === 'batch' ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100'}`}
        >
          <Disc3 className="w-4 h-4" />
          Batch Downloader
        </button>
        <button 
          onClick={() => setActiveTab('history')}
          className={`px-4 sm:px-6 py-3 text-xs sm:text-sm font-bold uppercase tracking-wider flex items-center gap-2 transition-colors rounded-xl ${activeTab === 'history' ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100'}`}
        >
          <Clock className="w-4 h-4" />
          History
        </button>
      </div>

      {/* Main Content Layout */}
      <main className="flex-1 flex flex-col p-4 md:p-6 max-w-7xl mx-auto w-full bg-white border border-slate-200 rounded-2xl mb-8 shadow-sm">
        {activeTab === 'batch' && <BatchProcessor inputText={batchInput} setInputText={setBatchInput} onOpenSettings={() => setActiveTab('settings')} />}
        {activeTab === 'extractor' && <ChannelExtractor onSendToBatch={handleSendToBatch} />}
        {activeTab === 'titles' && <TitleExtractor onSendToBatch={handleSendToBatch} />}
        {activeTab === 'history' && <HistoryView />}
        {activeTab === 'privacy' && <PrivacyPolicy />}
        {activeTab === 'terms' && <TermsOfService />}
        {activeTab === 'contact' && <ContactSupport />}
        {activeTab === 'settings' && <SettingsPage />}
      </main>

      {/* Footer Status Bar & EEAT Signals */}
      <footer className="w-full mt-auto bg-slate-900 border-t border-slate-800 pt-8 pb-4">
        <div className="max-w-7xl mx-auto px-6 sm:px-8">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 mb-8 text-sm">
            <div>
              <h3 className="text-white font-semibold mb-3">About This Tool</h3>
              <p className="text-slate-400 leading-relaxed">
                The YouTube Channel Video Links Extractor is a professional-grade utility designed to safely and efficiently extract public video URLs in bulk. Built for researchers, archivists, and creators.
              </p>
            </div>
            <div>
              <h3 className="text-white font-semibold mb-3">Trust & Security</h3>
              <p className="text-slate-400 leading-relaxed mb-3">
                All extraction happens transparently without requiring Google account credentials. We respect user privacy and do not store downloaded videos on our servers.
              </p>
            </div>
            <div>
              <h3 className="text-white font-semibold mb-3">Legal & Resources</h3>
              <ul className="space-y-2 text-slate-400">
                <li><button onClick={() => setActiveTab('privacy')} className="hover:text-white transition-colors">Privacy Policy</button></li>
                <li><button onClick={() => setActiveTab('terms')} className="hover:text-white transition-colors">Terms of Service</button></li>
                <li><button onClick={() => setActiveTab('contact')} className="hover:text-white transition-colors">Contact Support</button></li>
              </ul>
            </div>
          </div>
          
          <div className="pt-6 border-t border-slate-800 text-xs text-slate-500 flex flex-col sm:flex-row justify-between items-center gap-4">
            <p>&copy; {new Date().getFullYear()} YouTube Tools. Not affiliated with Google LLC.</p>
            <p>v2.4.1 Stable Build</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
