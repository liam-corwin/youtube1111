import React, { useState, useEffect, useRef } from 'react';
import { Key, ShieldCheck, X, Upload, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { VerifySessionButton } from './VerifySessionButton';
import { ProxySettings } from './ProxySettings';
import { Proxy } from '../types';
import { USER_AGENT_PRESETS, USER_AGENTS, ensureDefaultUserAgents } from '../lib/userAgents';
import { safeLocalStorageGet, safeLocalStorageSet } from '../lib/utils';

export function SettingsPage() {
  const [cookies, setCookies] = useState("");
  const [selectedUAs, setSelectedUAs] = useState<string[]>([]);
  const [customUA, setCustomUA] = useState("");
  const [proxies, setProxies] = useState<Proxy[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const savedCookies = safeLocalStorageGet("yt_cookies");
    const initialUAs = ensureDefaultUserAgents();
    const savedProxiesJSON = safeLocalStorageGet("yt_proxies");

    let initialProxies: Proxy[] = [];
    if (savedProxiesJSON) {
      try {
        const parsed = JSON.parse(savedProxiesJSON);
        if (Array.isArray(parsed)) initialProxies = parsed;
      } catch {}
    }
    
    setCookies(savedCookies);
    setSelectedUAs(initialUAs);
    setProxies(initialProxies);
    setIsLoaded(true);
  }, []);

  useEffect(() => {
    if (!isLoaded) return;
    safeLocalStorageSet("yt_proxies", JSON.stringify(proxies));
  }, [proxies, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    safeLocalStorageSet("yt_user_agents", JSON.stringify(selectedUAs));
    if (selectedUAs.length > 0) {
      safeLocalStorageSet("yt_user_agent", selectedUAs[0]);
    }
  }, [selectedUAs, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    safeLocalStorageSet("yt_cookies", cookies.trim());
  }, [cookies, isLoaded]);

  const countYoutubeCookies = (raw: string): number => {
    const trimmed = raw.trim();
    if (!trimmed) return 0;
    if (trimmed.includes('\t') || trimmed.includes('# Netscape') || trimmed.includes('\n')) {
      return trimmed
        .split(/\r?\n/)
        .filter((line) => {
          const l = line.trim();
          if (!l || (l.startsWith('#') && !l.startsWith('#HttpOnly_'))) return false;
          const parts = (l.startsWith('#HttpOnly_') ? l.slice('#HttpOnly_'.length) : l).split('\t');
          return parts.length >= 7 && (parts[0].toLowerCase().includes('youtube.com') || parts[0].toLowerCase().includes('google.com'));
        }).length;
    }
    return trimmed.split(';').map((s) => s.trim()).filter((s) => s.includes('=')).length;
  };

  const handleCookieFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 256 * 1024) {
      toast.error("Cookie file exceeds the 256 KB limit.");
      e.target.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result.trim() : '';
      if (!text) {
        toast.error("The selected file is empty.");
        return;
      }
      setCookies(text);
      const count = countYoutubeCookies(text);
      if (count > 0) {
        toast.success(`Loaded ${count} YouTube cookie${count === 1 ? '' : 's'} from ${file.name}.`);
      } else {
        toast.success(`Loaded ${file.name}. Make sure it contains YouTube cookies.`);
      }
    };
    reader.onerror = () => {
      toast.error("Could not read the selected file.");
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleSave = () => {
    const trimmedCookies = cookies.trim();
    if (new Blob([trimmedCookies]).size > 256 * 1024) {
      toast.error("Cookies exceed the 256 KB maximum limit.");
      return;
    }
    const ok1 = safeLocalStorageSet("yt_cookies", trimmedCookies);
    const ok2 = safeLocalStorageSet("yt_user_agents", JSON.stringify(selectedUAs));
    const ok3 = safeLocalStorageSet("yt_proxies", JSON.stringify(proxies));
    if (selectedUAs.length > 0) {
      safeLocalStorageSet("yt_user_agent", selectedUAs[0]);
    }
    if (!ok1 || !ok2 || !ok3) {
      toast.error("Browser storage quota exceeded; some settings could not be saved.");
      return;
    }
    toast.success("Settings saved successfully.");
  };

  const toggleUA = (value: string) => {
    if (selectedUAs.includes(value)) {
      setSelectedUAs(selectedUAs.filter(ua => ua !== value));
    } else {
      setSelectedUAs([...selectedUAs, value]);
    }
  };

  const addCustomUA = () => {
    if (customUA.trim() && !selectedUAs.includes(customUA.trim())) {
      setSelectedUAs([...selectedUAs, customUA.trim()]);
      setCustomUA("");
    }
  };

  return (
    <div className="max-w-3xl mx-auto p-6 md:p-8 bg-white dark:bg-[#151921] rounded-xl border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg flex items-center justify-center">
          <ShieldCheck className="w-5 h-5 text-[#E04F26]" />
        </div>
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">Studio Settings</h1>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">Session headers, browser cookies, and proxy rotation</p>
        </div>
      </div>

      <div className="space-y-8">
        <section>
          <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-2 flex items-center gap-2">
            <Key className="w-4 h-4 text-[#E04F26]" />
            Session Verification &amp; Rotation
          </h2>
          <p className="text-zinc-600 dark:text-zinc-400 mb-4 text-sm leading-relaxed">
            YouTube frequently throttles requests from cloud hosts.
            <strong className="text-zinc-900 dark:text-zinc-200"> Selecting multiple User-Agents</strong> lets SoundDock rotate browser profiles automatically without requiring cookies.
          </p>

          <div className="mb-6">
            <VerifySessionButton />
          </div>

          <div className="grid gap-6">
            <div>
              <div className="flex items-center justify-between mb-3">
                <label className="block text-sm font-medium text-zinc-800 dark:text-zinc-200">User-Agent Rotation</label>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedUAs(USER_AGENTS);
                    safeLocalStorageSet("yt_user_agents", JSON.stringify(USER_AGENTS));
                    safeLocalStorageSet("yt_user_agent", USER_AGENTS[0]);
                    toast.success(`Auto-selected all ${USER_AGENTS.length} User-Agents.`);
                  }}
                  className="text-[11px] font-semibold uppercase tracking-wider text-[#E04F26] hover:text-[#C83F1A]"
                >
                  Auto-Select All
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mb-4">
                {USER_AGENT_PRESETS.map(preset => (
                  <label
                    key={preset.name}
                    className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                      selectedUAs.includes(preset.value)
                        ? 'bg-[#E04F26]/[0.06] dark:bg-[#E04F26]/[0.1] border-[#E04F26]/40'
                        : 'bg-[#F6F6F4] dark:bg-[#0D1015] border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selectedUAs.includes(preset.value)}
                      onChange={() => toggleUA(preset.value)}
                      className="w-4 h-4 accent-[#E04F26] rounded border-zinc-300 dark:border-zinc-700"
                    />
                    <div className="flex flex-col min-w-0">
                      <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">{preset.name}</span>
                      <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate max-w-full">{preset.value}</span>
                    </div>
                  </label>
                ))}
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={customUA}
                  onChange={(e) => setCustomUA(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addCustomUA();
                    }
                  }}
                  aria-label="Custom User-Agent string"
                  placeholder="Paste a custom User-Agent..."
                  className="flex-1 min-w-0 px-4 py-2 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26] text-sm font-mono text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500"
                />
                <button
                  type="button"
                  onClick={addCustomUA}
                  className="px-4 py-2 bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-xs font-semibold uppercase tracking-wider rounded-lg hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors whitespace-nowrap shrink-0"
                >
                  Add Custom
                </button>
              </div>

              {selectedUAs.length > 0 && (
                <div className="mt-4 pt-3 border-t border-zinc-200 dark:border-zinc-800">
                  <p className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400 uppercase mb-2 tracking-wider tabular-nums">
                    Active Rotation Pool ({selectedUAs.length})
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedUAs.map(ua => (
                      <div key={ua} className="flex items-center gap-2 bg-[#F6F6F4] dark:bg-[#0D1015] px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] font-mono text-zinc-600 dark:text-zinc-300 truncate max-w-[160px]">{ua}</span>
                        <button
                          type="button"
                          onClick={() => toggleUA(ua)}
                          className="text-zinc-400 hover:text-red-500"
                          aria-label="Remove user-agent"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                <label className="block text-sm font-medium text-zinc-800 dark:text-zinc-200">Cookies (Auto-saved)</label>
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".txt,text/plain"
                    onChange={handleCookieFileUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-700 rounded-lg text-xs font-semibold hover:border-[#E04F26]/50 hover:text-[#E04F26] transition-colors"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Upload cookies.txt
                  </button>
                  {cookies.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        setCookies("");
                        toast.success("Cookies cleared.");
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-50 dark:bg-red-950/30 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/50 rounded-lg text-xs font-semibold hover:bg-red-100 dark:hover:bg-red-950/50 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-2">
                No server configuration needed. Upload your exported <code className="font-mono">cookies.txt</code> file or paste cookies below — saved locally in your browser.
              </p>
              <textarea
                value={cookies}
                onChange={(e) => setCookies(e.target.value)}
                placeholder="Upload cookies.txt above, or paste Netscape cookies.txt / Cookie header here..."
                className="w-full h-32 px-4 py-3 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26] font-mono text-sm resize-y text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500"
              />
              {cookies.trim() && (
                <p className="mt-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 tabular-nums">
                  {countYoutubeCookies(cookies) > 0
                    ? `${countYoutubeCookies(cookies)} YouTube cookie${countYoutubeCookies(cookies) === 1 ? '' : 's'} loaded and saved locally.`
                    : "Cookie text saved locally (no YouTube domain entries detected yet)."}
                </p>
              )}
            </div>
          </div>
        </section>

        <ProxySettings proxies={proxies} setProxies={setProxies} />

        <div className="pt-4 border-t border-zinc-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={handleSave}
            className="px-6 py-2.5 bg-[#E04F26] text-white text-xs font-semibold uppercase tracking-wider rounded-lg hover:bg-[#C83F1A] transition-colors"
          >
            Save Settings
          </button>
        </div>
      </div>
    </div>
  );
}
