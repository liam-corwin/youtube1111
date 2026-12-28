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
import { Settings, Sun, Moon, AudioWaveform } from "lucide-react";
import { Toaster } from "react-hot-toast";

type AppTab = "extractor" | "titles" | "batch" | "history" | "privacy" | "terms" | "contact" | "settings";

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>("extractor");
  const [batchInput, setBatchInput] = useState("");
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem("sounddock_theme") === "dark";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    ensureDefaultUserAgents();
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add("dark");
      localStorage.setItem("sounddock_theme", "dark");
    } else {
      root.classList.remove("dark");
      localStorage.setItem("sounddock_theme", "light");
    }
  }, [isDark]);

  const handleSendToBatch = (urls: string[]) => {
    setBatchInput((prev) => {
      const existing = prev.split("\n").map((l) => l.trim()).filter(Boolean);
      const combined = Array.from(new Set([...existing, ...urls]));
      return combined.join("\n");
    });
    setActiveTab("batch");
  };

  const navItems: Array<{ id: AppTab; label: string }> = [
    { id: "extractor", label: "Channels" },
    { id: "titles", label: "Title Fetcher" },
    { id: "batch", label: "Batch Studio" },
    { id: "history", label: "History" },
  ];

  return (
    <div className="min-h-screen w-full flex flex-col bg-[#F6F6F4] dark:bg-[#0D1015] text-[#14181F] dark:text-[#EEF2F6]">
      <Toaster
        position="bottom-right"
        toastOptions={{
          className:
            "text-sm font-medium !bg-white dark:!bg-[#171B23] !text-[#14181F] dark:!text-[#EEF2F6] !border !border-zinc-200 dark:!border-zinc-800 !shadow-lg",
        }}
      />

      {/* Top Navigation Bar (3-zone single-row contract) */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#13171E]/95 backdrop-blur-sm border-b border-zinc-200/80 dark:border-zinc-800/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab("extractor")}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E04F26] rounded-md"
          >
            <span className="w-8 h-8 rounded-lg bg-[#14181F] dark:bg-[#E04F26] text-[#E04F26] dark:text-white flex items-center justify-center shrink-0">
              <AudioWaveform className="w-4 h-4" />
            </span>
            <span className="font-display text-lg font-bold tracking-tight text-[#14181F] dark:text-white">
              SoundDock
            </span>
          </button>

          {/* Zone 2: Primary Text Navigation Links */}
          <nav className="hidden md:flex items-center gap-7" aria-label="Primary workspace navigation">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative py-5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:text-[#E04F26] ${
                    active
                      ? "text-[#14181F] dark:text-white font-semibold"
                      : "text-zinc-500 dark:text-zinc-400 hover:text-[#14181F] dark:hover:text-white"
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 bg-[#E04F26]" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single Workspace Utility Action */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsDark((prev) => !prev)}
              className="p-2 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-[#14181F] dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
              title={isDark ? "Light mode" : "Dark mode"}
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("settings")}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 border ${
                activeTab === "settings"
                  ? "bg-[#E04F26] text-white border-[#E04F26]"
                  : "bg-white dark:bg-[#1B202A] text-[#14181F] dark:text-zinc-200 border-zinc-200 dark:border-zinc-700 hover:border-zinc-300 dark:hover:border-zinc-600"
              }`}
            >
              <Settings className="w-3.5 h-3.5" />
              Settings
            </button>
          </div>
        </div>

        {/* Mobile Secondary Navigation Strip */}
        <nav className="md:hidden flex items-center gap-1 px-4 pb-2.5 overflow-x-auto border-t border-zinc-100 dark:border-zinc-800/70 pt-2">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? "bg-[#E04F26] text-white"
                    : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Studio Workspace */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-8 py-6 sm:py-8">
        {activeTab === "batch" && (
          <BatchProcessor
            inputText={batchInput}
            setInputText={setBatchInput}
            onOpenSettings={() => setActiveTab("settings")}
          />
        )}
        {activeTab === "extractor" && <ChannelExtractor onSendToBatch={handleSendToBatch} />}
        {activeTab === "titles" && <TitleExtractor onSendToBatch={handleSendToBatch} />}
        {activeTab === "history" && <HistoryView />}
        {activeTab === "privacy" && <PrivacyPolicy />}
        {activeTab === "terms" && <TermsOfService />}
        {activeTab === "contact" && <ContactSupport />}
        {activeTab === "settings" && <SettingsPage />}
      </main>

      {/* Minimal Editorial Studio Footer */}
      <footer className="w-full mt-auto border-t border-zinc-200 dark:border-zinc-800/90 bg-white dark:bg-[#13171E]">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 py-8">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 pb-6 text-sm">
            <div>
              <h3 className="font-display font-semibold text-[#14181F] dark:text-white mb-2">SoundDock</h3>
              <p className="text-zinc-600 dark:text-zinc-400 leading-relaxed text-xs sm:text-sm">
                Batch channel link extractor and MP3 mastering desk for creators, researchers, and audio archivists.
              </p>
            </div>
            <div>
              <h3 className="font-display font-semibold text-[#14181F] dark:text-white mb-2">Zero Server Storage</h3>
              <p className="text-zinc-600 dark:text-zinc-400 leading-relaxed text-xs sm:text-sm">
                No account sign-in required. Streams convert cleanly on demand and browser settings stay local on your device.
              </p>
            </div>
            <div>
              <h3 className="font-display font-semibold text-[#14181F] dark:text-white mb-2">Resources</h3>
              <ul className="flex flex-wrap md:flex-col gap-x-5 gap-y-2 text-xs sm:text-sm text-zinc-600 dark:text-zinc-400">
                <li>
                  <button onClick={() => setActiveTab("privacy")} className="hover:text-[#E04F26] transition-colors">
                    Privacy Policy
                  </button>
                </li>
                <li>
                  <button onClick={() => setActiveTab("terms")} className="hover:text-[#E04F26] transition-colors">
                    Terms of Service
                  </button>
                </li>
                <li>
                  <button onClick={() => setActiveTab("contact")} className="hover:text-[#E04F26] transition-colors">
                    Contact Support
                  </button>
                </li>
              </ul>
            </div>
          </div>

          <div className="pt-5 border-t border-zinc-200/70 dark:border-zinc-800/80 text-xs text-zinc-500 dark:text-zinc-400 flex flex-col sm:flex-row justify-between items-center gap-2">
            <p>&copy; {new Date().getFullYear()} SoundDock. Not affiliated with Google LLC or YouTube.</p>
            <p>MP3 Audio Workspace</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
