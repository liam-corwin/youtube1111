import React, { useState, useEffect, useRef } from 'react';
import { Key, ShieldCheck, X, Upload, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { VerifySessionButton } from './VerifySessionButton';
import { ProxySettings } from './ProxySettings';
import { Proxy } from '../types';
import { USER_AGENT_PRESETS, USER_AGENTS, ensureDefaultUserAgents } from '../lib/userAgents';

export function SettingsPage() {
  const [cookies, setCookies] = useState("");
  const [selectedUAs, setSelectedUAs] = useState<string[]>([]);
  const [customUA, setCustomUA] = useState("");
  const [proxies, setProxies] = useState<Proxy[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const savedCookies = localStorage.getItem("yt_cookies") || "";
    const initialUAs = ensureDefaultUserAgents();
    const savedProxiesJSON = localStorage.getItem("yt_proxies");

    let initialProxies: Proxy[] = [];
    if (savedProxiesJSON) {
      try {
        const parsed = JSON.parse(savedProxiesJSON);
        if (Array.isArray(parsed)) initialProxies = parsed;
      } catch (e) {}
    }
    
    setCookies(savedCookies);
    setSelectedUAs(initialUAs);
    setProxies(initialProxies);
    setIsLoaded(true);
  }, []);

  useEffect(() => {
    if (!isLoaded) return;
    localStorage.setItem("yt_proxies", JSON.stringify(proxies));
  }, [proxies, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    localStorage.setItem("yt_user_agents", JSON.stringify(selectedUAs));
    if (selectedUAs.length > 0) {
      localStorage.setItem("yt_user_agent", selectedUAs[0]);
    }
  }, [selectedUAs, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    localStorage.setItem("yt_cookies", cookies.trim());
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
    localStorage.setItem("yt_cookies", cookies.trim());
    localStorage.setItem("yt_user_agents", JSON.stringify(selectedUAs));
    localStorage.setItem("yt_proxies", JSON.stringify(proxies));
    if (selectedUAs.length > 0) {
      localStorage.setItem("yt_user_agent", selectedUAs[0]);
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
    <div className="max-w-3xl mx-auto p-6 md:p-8 bg-white rounded-2xl shadow-sm border border-slate-200 mt-6 mb-12">
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 bg-slate-100 rounded-lg flex items-center justify-center">
          <ShieldCheck className="w-6 h-6 text-slate-700" />
        </div>
        <h1 className="text-3xl font-bold text-slate-800">Advanced Settings</h1>
      </div>
      
      <div className="space-y-8">
        <section>
          <h2 className="text-xl font-semibold text-slate-800 mb-2 flex items-center gap-2">
            <Key className="w-5 h-5 text-indigo-500" />
            YouTube Bot Verification Bypass
          </h2>
          <p className="text-slate-600 mb-4 text-sm leading-relaxed">
            YouTube frequently blocks requests from cloud servers. 
            <strong> Selecting multiple User-Agents</strong> allows the app to rotate between profiles automatically, which can help bypass these blocks without requiring cookies.
          </p>
          
          <div className="mb-6">
            <VerifySessionButton />
          </div>

          <div className="grid gap-6">
            <div>
              <div className="flex items-center justify-between mb-3">
                <label className="block text-sm font-medium text-slate-700">User-Agent Rotation (Auto-configured)</label>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedUAs(USER_AGENTS);
                    localStorage.setItem("yt_user_agents", JSON.stringify(USER_AGENTS));
                    localStorage.setItem("yt_user_agent", USER_AGENTS[0]);
                    toast.success(`Auto-selected all ${USER_AGENTS.length} User-Agents.`);
                  }}
                  className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 hover:text-indigo-700"
                >
                  Auto-Select All
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mb-4">
                {USER_AGENT_PRESETS.map(preset => (
                  <label 
                    key={preset.name} 
                    className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer transition-all ${
                      selectedUAs.includes(preset.value) 
                        ? 'bg-indigo-50 border-indigo-200 ring-1 ring-indigo-200' 
                        : 'bg-slate-50 border-slate-100 hover:border-slate-200'
                    }`}
                  >
                    <input 
                      type="checkbox"
                      checked={selectedUAs.includes(preset.value)}
                      onChange={() => toggleUA(preset.value)}
                      className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500"
                    />
                    <div className="flex flex-col">
                      <span className="text-xs font-bold text-slate-700">{preset.name}</span>
                      <span className="text-[10px] text-slate-500 truncate max-w-[200px]">{preset.value}</span>
                    </div>
                  </label>
                ))}
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={customUA}
                  onChange={(e) => setCustomUA(e.target.value)}
                  placeholder="Paste a custom User-Agent..."
                  className="flex-1 px-4 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 text-sm font-mono"
                />
                <button 
                  onClick={addCustomUA}
                  className="px-4 py-2 bg-slate-100 text-slate-700 text-sm font-bold rounded-lg hover:bg-slate-200 transition-colors"
                >
                  Add Custom
                </button>
              </div>
              
              {selectedUAs.length > 0 && (
                <div className="mt-4 p-3 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                  <p className="text-[10px] font-bold text-slate-400 uppercase mb-2 tracking-wider">Active Rotation Pool ({selectedUAs.length})</p>
                  <div className="flex flex-wrap gap-2">
                    {selectedUAs.map(ua => (
                      <div key={ua} className="flex items-center gap-2 bg-white px-2 py-1 rounded-md border border-slate-200 shadow-sm">
                        <span className="text-[10px] font-mono text-slate-600 truncate max-w-[150px]">{ua}</span>
                        <button 
                          onClick={() => toggleUA(ua)}
                          className="text-slate-400 hover:text-red-500"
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
                <label className="block text-sm font-medium text-slate-700">Cookies (Auto-saved)</label>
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
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-lg text-xs font-semibold hover:bg-indigo-100 transition-colors"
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
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-50 text-red-600 border border-red-200 rounded-lg text-xs font-semibold hover:bg-red-100 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <p className="text-xs text-slate-500 mb-2">
                No server configuration needed. Upload your exported <code>cookies.txt</code> file or paste cookies below — saved automatically in your browser.
              </p>
              <textarea
                value={cookies}
                onChange={(e) => setCookies(e.target.value)}
                placeholder="Upload cookies.txt above, or paste Netscape cookies.txt / Cookie header here..."
                className="w-full h-32 px-4 py-3 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 font-mono text-sm resize-y"
              />
              {cookies.trim() && (
                <p className="mt-1.5 text-xs font-medium text-emerald-700">
                  {countYoutubeCookies(cookies) > 0
                    ? `${countYoutubeCookies(cookies)} YouTube cookie${countYoutubeCookies(cookies) === 1 ? '' : 's'} loaded and saved locally.`
                    : "Cookie text saved locally (no YouTube domain entries detected yet)."}
                </p>
              )}
            </div>
          </div>
        </section>
        
        <ProxySettings proxies={proxies} setProxies={setProxies} />

        <div className="pt-4 border-t border-slate-100">
          <button
            onClick={handleSave}
            className="px-6 py-2.5 bg-indigo-600 text-white font-medium rounded-lg hover:bg-indigo-700 transition-colors"
          >
            Save Settings
          </button>
        </div>
      </div>
    </div>
  );
}
