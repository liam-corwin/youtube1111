import React, { useState, useEffect, useRef } from 'react';
import { 
  Plus, 
  Trash2, 
  RefreshCw, 
  CheckCircle, 
  XCircle, 
  Shield, 
  Globe, 
  Copy,
  Upload,
  X,
  Play,
  Download
} from 'lucide-react';
import toast from 'react-hot-toast';
import { Proxy } from '../types';
import { generateStableId, normalizeAndValidateProxyUrl, safeCopyToClipboard, triggerBlobDownload } from '../lib/utils';

interface ProxySettingsProps {
  proxies: Proxy[];
  setProxies: React.Dispatch<React.SetStateAction<Proxy[]>>;
}

export function ProxySettings({ proxies, setProxies }: ProxySettingsProps) {
  const [newProxy, setNewProxy] = useState("");
  const [testingId, setTestingId] = useState<string | null>(null);
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [isBulkTesting, setIsBulkTesting] = useState(false);
  const [autoDeleteFailed, setAutoDeleteFailed] = useState(false);

  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const confirmTimerRef = useRef<number | null>(null);

  const [testingProgress, setTestingProgress] = useState({ current: 0, total: 0, working: 0, failed: 0 });
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isBulkModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsBulkModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isBulkModalOpen]);

  const addProxy = () => {
    const normalized = normalizeAndValidateProxyUrl(newProxy);
    if (!normalized) {
      toast.error("Enter a valid public proxy URL with port (e.g. socks5://1.2.3.4:1080)");
      return;
    }
    if (proxies.find(p => p.url === normalized)) {
      toast.error("Proxy already exists");
      return;
    }
    
    const proxy: Proxy = {
      id: generateStableId("proxy"),
      url: normalized,
      enabled: true
    };
    setProxies(current => [...current, proxy]);
    setNewProxy("");
    toast.success("Proxy added");
  };

  const handleBulkAdd = () => {
    const lines = bulkText.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      toast.error("Paste at least one proxy in protocol://host:port format");
      return;
    }

    const existingUrls = new Set(proxies.map(p => p.url));
    const newOnes: Proxy[] = [];
    let skipped = 0;
    let invalid = 0;

    lines.forEach(line => {
      const normalized = normalizeAndValidateProxyUrl(line);
      if (!normalized) {
        invalid++;
        return;
      }
      if (existingUrls.has(normalized)) {
        skipped++;
      } else {
        existingUrls.add(normalized);
        newOnes.push({
          id: generateStableId("proxy"),
          url: normalized,
          enabled: true
        });
      }
    });

    if (newOnes.length > 0) {
      setProxies(current => [...current, ...newOnes]);
      const notes: string[] = [];
      if (skipped > 0) notes.push(`${skipped} duplicate${skipped === 1 ? '' : 's'}`);
      if (invalid > 0) notes.push(`${invalid} invalid`);
      toast.success(`Added ${newOnes.length} proxies${notes.length > 0 ? ` (${notes.join(', ')} skipped)` : ''}`);
      setBulkText("");
      setIsBulkModalOpen(false);
    } else if (invalid > 0 && skipped === 0) {
      toast.error("No valid public proxies found. Format: protocol://host:port");
    } else {
      toast.error("All valid proxies already exist");
    }
  };

  const testProxy = async (proxy: Proxy, silent = false, fast = false): Promise<boolean> => {
    if (!silent) setTestingId(proxy.id);
    try {
      const res = await fetch(`/api/test-proxy?url=${encodeURIComponent(proxy.url)}${fast ? '&fast=1' : ''}`);
      const data = await res.json().catch(() => ({}));
      
      if (res.ok) {
        setProxies(current => current.map(p => p.id === proxy.id ? { 
          ...p, 
          status: 'working', 
          speed: data.speed, 
          country: data.country && data.country !== 'Unknown' ? data.country : p.country
        } : p));
        if (!silent) {
          toast.success(`Working (${data.country || 'Unknown'}, ${data.speed ?? '?'}ms)`);
        }
        return true;
      } else {
        setProxies(current => current.map(p => p.id === proxy.id ? { ...p, status: 'failed', speed: undefined, country: undefined } : p));
        if (!silent) {
          toast.error(data.error || "Proxy connection failed");
        }
        return false;
      }
    } catch (e) {
      setProxies(current => current.map(p => p.id === proxy.id ? { ...p, status: 'failed', speed: undefined, country: undefined } : p));
      if (!silent) {
        toast.error("Proxy connection failed");
      }
      return false;
    } finally {
      if (!silent) setTestingId(null);
    }
  };

  const testAllProxies = async () => {
    if (proxies.length === 0) return;
    setIsBulkTesting(true);
    const snapshot = [...proxies];
    setTestingProgress({ current: 0, total: snapshot.length, working: 0, failed: 0 });
    
    toast.loading(`Testing ${snapshot.length} proxies...`, { id: 'bulk-test' });

    const outcomes: { id: string; success: boolean }[] = [];
    let workingCount = 0;
    let failedCount = 0;
    let cursor = 0;
    const concurrency = Math.min(10, snapshot.length);

    const runWorker = async () => {
      while (isMountedRef.current && cursor < snapshot.length) {
        const p = snapshot[cursor++];
        const success = await testProxy(p, true, true);
        if (!isMountedRef.current) return;
        outcomes.push({ id: p.id, success });
        if (success) workingCount++;
        else failedCount++;
        setTestingProgress({
          current: outcomes.length,
          total: snapshot.length,
          working: workingCount,
          failed: failedCount
        });
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
    if (!isMountedRef.current) return;

    if (autoDeleteFailed && failedCount > 0) {
      const failedIds = new Set(outcomes.filter(o => !o.success).map(o => o.id));
      setProxies(current => current.filter(p => !failedIds.has(p.id)));
      toast.success(`Test finished: ${workingCount} working, ${failedCount} removed`, { id: 'bulk-test' });
    } else {
      toast.success(`Test finished: ${workingCount} working, ${failedCount} failed`, { id: 'bulk-test' });
    }
    
    setIsBulkTesting(false);
  };

  const copyWorkingProxies = async () => {
    const working = proxies.filter(p => p.status === 'working').map(p => p.url).join('\n');
    if (!working) {
      toast.error("No working proxies to copy");
      return;
    }
    const ok = await safeCopyToClipboard(working);
    if (ok) {
      toast.success("Working proxies copied to clipboard");
    } else {
      toast.error("Clipboard copy is blocked by this browser context.");
    }
  };

  const downloadWorkingProxies = () => {
    const working = proxies.filter(p => p.status === 'working').map(p => p.url).join('\n');
    if (!working) {
      toast.error("No working proxies to download");
      return;
    }
    const blob = new Blob([working], { type: 'text/plain' });
    triggerBlobDownload(blob, `working_proxies_${new Date().toISOString().split('T')[0]}.txt`);
    toast.success("Proxy list downloaded");
  };

  const removeProxy = (id: string) => {
    setProxies(current => current.filter(p => p.id !== id));
  };

  const toggleProxy = (id: string) => {
    setProxies(current => current.map(p => p.id === id ? { ...p, enabled: !p.enabled } : p));
  };

  const clearFailed = () => {
    setProxies(current => current.filter(p => p.status !== 'failed'));
    toast.success("Cleared failed proxies");
  };

  const deleteAll = () => {
    if (proxies.length === 0) return;
    if (!confirmDeleteAll) {
      setConfirmDeleteAll(true);
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
      confirmTimerRef.current = window.setTimeout(() => setConfirmDeleteAll(false), 3000);
      return;
    }
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    setProxies([]);
    setConfirmDeleteAll(false);
    toast.success("All proxies deleted");
  };

  const hasWorking = proxies.some(p => p.status === 'working');
  const progressPercent = testingProgress.total > 0
    ? Math.min(100, Math.round((testingProgress.current / testingProgress.total) * 100))
    : 0;

  return (
    <div className="space-y-6 pt-6 border-t border-zinc-200 dark:border-zinc-800">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg">
            <Globe className="w-4 h-4 text-[#E04F26]" />
          </div>
          <div>
            <h3 className="font-display font-semibold text-zinc-900 dark:text-zinc-100">Proxy Management</h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">Add SOCKS4/5 or HTTP proxies for downloads</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isBulkTesting && (
            <div className="flex flex-col items-end gap-1 mr-3">
              <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
                <span className="font-semibold text-emerald-600 dark:text-emerald-400">{testingProgress.working} ready</span>
                <span className="text-zinc-300 dark:text-zinc-700">·</span>
                <span className="font-semibold text-red-600 dark:text-red-400">{testingProgress.failed} failed</span>
              </div>
              <div className="w-32 h-1.5 bg-zinc-100 dark:bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#E04F26] transition-all duration-300"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          )}

          {hasWorking && (
            <div className="flex items-center gap-1 mr-1 border-r border-zinc-200 dark:border-zinc-800 pr-2">
              <button
                type="button"
                onClick={copyWorkingProxies}
                className="p-1.5 text-zinc-500 dark:text-zinc-400 hover:text-[#E04F26] hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-md transition-colors"
                title="Copy Working Proxies"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={downloadWorkingProxies}
                className="p-1.5 text-zinc-500 dark:text-zinc-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-md transition-colors"
                title="Download Working Proxies (.txt)"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setIsBulkModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 text-xs font-semibold rounded-lg transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            Bulk Add
          </button>
          <button
            type="button"
            onClick={testAllProxies}
            disabled={isBulkTesting || proxies.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[#E04F26] hover:bg-[#C83F1A] disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors"
          >
            {isBulkTesting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            Test All
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1 min-w-0">
            <input
              type="text"
              placeholder="protocol://host:port (e.g. socks5://1.2.3.4:8080)"
              value={newProxy}
              onChange={(e) => setNewProxy(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addProxy();
                }
              }}
              aria-label="New proxy URL"
              className="w-full pl-10 pr-4 py-2.5 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26] outline-none text-sm font-mono text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500"
            />
            <Globe className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400 dark:text-zinc-500" />
          </div>
          <button
            type="button"
            onClick={addProxy}
            className="px-4 py-2.5 bg-zinc-900 dark:bg-zinc-100 hover:bg-zinc-800 dark:hover:bg-zinc-200 text-white dark:text-zinc-900 rounded-lg transition-colors flex items-center justify-center gap-2 text-xs font-semibold uppercase tracking-wider shrink-0"
          >
            <Plus className="w-4 h-4" />
            Add
          </button>
        </div>

        <div className="flex items-center justify-between px-1">
          <label className="flex items-center gap-2 cursor-pointer group">
            <input
              type="checkbox"
              checked={autoDeleteFailed}
              onChange={(e) => setAutoDeleteFailed(e.target.checked)}
              className="w-3.5 h-3.5 rounded accent-[#E04F26]"
            />
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 group-hover:text-zinc-800 dark:group-hover:text-zinc-200 transition-colors">
              Auto-remove failed
            </span>
          </label>
          <div className="flex items-center gap-3">
            {proxies.some(p => p.status === 'failed') && (
              <button
                type="button"
                onClick={clearFailed}
                disabled={isBulkTesting}
                className="text-[11px] font-semibold uppercase tracking-wider text-red-500 hover:text-red-600 disabled:opacity-50 transition-colors"
              >
                Clear Failed
              </button>
            )}
            {proxies.length > 0 && (
              <button
                type="button"
                onClick={deleteAll}
                disabled={isBulkTesting}
                className={`text-[11px] font-semibold uppercase tracking-wider disabled:opacity-50 transition-colors ${confirmDeleteAll ? 'text-red-600 dark:text-red-400' : 'text-zinc-400 hover:text-red-600 dark:hover:text-red-400'}`}
              >
                {confirmDeleteAll ? 'Confirm Delete All?' : 'Delete All'}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-2.5 max-h-[400px] overflow-y-auto pr-1">
        {proxies.length === 0 && (
          <div className="text-center py-10 bg-[#F6F6F4] dark:bg-[#0D1015] rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800">
            <Shield className="w-8 h-8 text-zinc-300 dark:text-zinc-700 mx-auto mb-2" />
            <p className="text-sm text-zinc-500 dark:text-zinc-400">No proxies configured</p>
          </div>
        )}
        {proxies.map(proxy => (
          <div key={proxy.id} className="bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 p-3 rounded-lg hover:border-zinc-300 dark:hover:border-zinc-700 transition-colors">
            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={proxy.enabled}
                onChange={() => toggleProxy(proxy.id)}
                aria-label={`Enable proxy ${proxy.url}`}
                className="w-4 h-4 rounded accent-[#E04F26]"
              />
              <span className={`flex-1 text-xs font-mono truncate ${!proxy.enabled ? 'text-zinc-400 dark:text-zinc-600 line-through' : 'text-zinc-800 dark:text-zinc-200'}`}>
                {proxy.url}
              </span>
              {proxy.status === 'working' && <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />}
              {proxy.status === 'failed' && <XCircle className="w-4 h-4 text-red-500 shrink-0" />}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => testProxy(proxy)}
                  disabled={testingId === proxy.id || isBulkTesting}
                  className="p-1.5 text-zinc-400 hover:text-[#E04F26] hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-50 rounded-md transition-colors"
                  title="Test Connection"
                >
                  <RefreshCw className={`w-4 h-4 ${testingId === proxy.id ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => removeProxy(proxy.id)}
                  disabled={isBulkTesting}
                  className="p-1.5 text-zinc-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 rounded-md transition-colors"
                  title="Remove"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            {(proxy.country || proxy.speed !== undefined) && proxy.status === 'working' && (
              <div className="mt-1.5 ml-7 flex items-center gap-2 text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                {proxy.country && <span className="uppercase">{proxy.country}</span>}
                {proxy.country && proxy.speed !== undefined && <span className="text-zinc-300 dark:text-zinc-700">·</span>}
                {proxy.speed !== undefined && (
                  <span className={
                    proxy.speed < 500
                      ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                      : proxy.speed < 1500
                      ? 'text-amber-600 dark:text-amber-400 font-semibold'
                      : 'text-red-600 dark:text-red-400 font-semibold'
                  }>
                    {proxy.speed}ms
                  </span>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Bulk Add Modal */}
      {isBulkModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsBulkModalOpen(false);
          }}
        >
          <div className="bg-white dark:bg-[#151921] w-full max-w-xl rounded-xl border border-zinc-200 dark:border-zinc-800 shadow-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Upload className="w-4 h-4 text-[#E04F26]" />
                <h3 className="font-display font-semibold text-zinc-900 dark:text-zinc-100">Bulk Import Proxies</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsBulkModalOpen(false)}
                className="p-1.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-lg transition-colors"
                aria-label="Close bulk import modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6">
              <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-4">
                Paste your proxy list below, one per line. Supported formats:{' '}
                <code className="bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 rounded text-[#E04F26] font-mono text-xs">http://host:port</code>,{' '}
                <code className="bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 rounded text-[#E04F26] font-mono text-xs">socks5://host:port</code>
              </p>

              <textarea
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder={"socks5://45.144.54.249:8080\nsocks4://185.142.156.229:2080\nhttp://34.140.137.151:80"}
                className="w-full h-60 p-4 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg outline-none focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26] font-mono text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500"
              />

              <div className="mt-5 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsBulkModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 uppercase tracking-wider"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleBulkAdd}
                  className="px-6 py-2.5 bg-[#E04F26] hover:bg-[#C83F1A] text-white rounded-lg text-xs font-semibold uppercase tracking-wider transition-colors"
                >
                  Import Proxies
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
