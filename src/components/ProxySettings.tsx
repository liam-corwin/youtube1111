import React, { useState, useEffect } from 'react';
import { 
  Plus, 
  Trash2, 
  RefreshCw, 
  CheckCircle, 
  XCircle, 
  Shield, 
  Globe, 
  AlertCircle,
  Copy,
  Upload,
  X,
  Play,
  Settings2,
  Download,
  FileText
} from 'lucide-react';
import toast from 'react-hot-toast';
import { Proxy } from '../types';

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

  const [testingProgress, setTestingProgress] = useState({ current: 0, total: 0, working: 0, failed: 0 });

  const addProxy = () => {
    const trimmed = newProxy.trim();
    if (!trimmed) return;
    if (proxies.find(p => p.url === trimmed)) {
      toast.error("Proxy already exists");
      return;
    }
    
    const proxy: Proxy = {
      id: `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
      url: trimmed,
      enabled: true
    };
    setProxies(current => [...current, proxy]);
    setNewProxy("");
    toast.success("Proxy added");
  };

  const handleBulkAdd = () => {
    const lines = bulkText.split('\n')
      .map(l => l.trim())
      .filter(l => l && (l.includes(':') || l.startsWith('http') || l.startsWith('socks')));
    if (lines.length === 0) {
      toast.error("No valid proxies found. Format: protocol://host:port");
      return;
    }

    const existingUrls = new Set(proxies.map(p => p.url));
    const newOnes: Proxy[] = [];
    let skipped = 0;

    lines.forEach(url => {
      if (existingUrls.has(url)) {
        skipped++;
      } else {
        existingUrls.add(url);
        newOnes.push({
          id: `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
          url,
          enabled: true
        });
      }
    });

    if (newOnes.length > 0) {
      setProxies(current => [...current, ...newOnes]);
      toast.success(`Added ${newOnes.length} proxies${skipped > 0 ? ` (${skipped} skipped duplicates)` : ''}`);
    } else {
      toast.error("All proxies already exist");
    }
    
    setBulkText("");
    setIsBulkModalOpen(false);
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
      while (cursor < snapshot.length) {
        const p = snapshot[cursor++];
        const success = await testProxy(p, true, true);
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

    if (autoDeleteFailed && failedCount > 0) {
      const failedIds = new Set(outcomes.filter(o => !o.success).map(o => o.id));
      setProxies(current => current.filter(p => !failedIds.has(p.id)));
      toast.success(`Test finished: ${workingCount} working, ${failedCount} removed`, { id: 'bulk-test' });
    } else {
      toast.success(`Test finished: ${workingCount} working, ${failedCount} failed`, { id: 'bulk-test' });
    }
    
    setIsBulkTesting(false);
  };

  const copyWorkingProxies = () => {
    const working = proxies.filter(p => p.status === 'working').map(p => p.url).join('\n');
    if (!working) {
      toast.error("No working proxies to copy");
      return;
    }
    navigator.clipboard.writeText(working);
    toast.success("Working proxies copied to clipboard");
  };

  const downloadWorkingProxies = () => {
    const working = proxies.filter(p => p.status === 'working').map(p => p.url).join('\n');
    if (!working) {
      toast.error("No working proxies to download");
      return;
    }
    const blob = new Blob([working], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `working_proxies_${new Date().toISOString().split('T')[0]}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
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
      setTimeout(() => setConfirmDeleteAll(false), 3000);
      return;
    }
    setProxies([]);
    setConfirmDeleteAll(false);
    toast.success("All proxies deleted");
  };

  const hasWorking = proxies.some(p => p.status === 'working');

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="p-2 bg-indigo-50 rounded-lg">
            <Globe className="w-5 h-5 text-indigo-600" />
          </div>
          <div>
            <h3 className="font-semibold text-slate-800">Proxy Management</h3>
            <p className="text-xs text-slate-500">Add SOCKS4/5 or HTTP proxies for downloads</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {isBulkTesting && (
            <div className="flex flex-col items-end gap-1 mr-4">
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-1">
                  <div className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></div>
                  <span className="text-[10px] font-bold text-emerald-600 uppercase tracking-wider">{testingProgress.working} OK</span>
                </div>
                <div className="flex items-center gap-1">
                  <div className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse"></div>
                  <span className="text-[10px] font-bold text-red-600 uppercase tracking-wider">{testingProgress.failed} FAIL</span>
                </div>
              </div>
              <div className="w-32 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                <div 
                  className="h-full bg-indigo-500 transition-all duration-300" 
                  style={{ width: `${(testingProgress.current / testingProgress.total) * 100}%` }}
                ></div>
              </div>
            </div>
          )}
          
          {hasWorking && (
            <div className="flex items-center gap-1 mr-2 border-r border-slate-200 pr-2">
              <button 
                onClick={copyWorkingProxies}
                className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-md transition-all"
                title="Copy Working Proxies"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              <button 
                onClick={downloadWorkingProxies}
                className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-md transition-all"
                title="Download Working Proxies (.txt)"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <button 
            onClick={() => setIsBulkModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-lg transition-all"
          >
            <Upload className="w-3.5 h-3.5" />
            Bulk Add
          </button>
          <button 
            onClick={testAllProxies}
            disabled={isBulkTesting || proxies.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white text-xs font-semibold rounded-lg transition-all shadow-sm shadow-indigo-100"
          >
            {isBulkTesting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            Test All
          </button>
        </div>
      </div>


      <div className="flex flex-col gap-4">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <input 
              type="text" 
              placeholder="protocol://host:port (e.g. socks5://1.2.3.4:8080)" 
              value={newProxy}
              onChange={(e) => setNewProxy(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-transparent outline-none text-sm"
            />
            <Globe className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          </div>
          <button 
            onClick={addProxy}
            className="px-4 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl transition-all flex items-center gap-2 text-sm font-medium"
          >
            <Plus className="w-4 h-4" />
            Add
          </button>
        </div>

        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 cursor-pointer group">
              <input 
                type="checkbox" 
                checked={autoDeleteFailed}
                onChange={(e) => setAutoDeleteFailed(e.target.checked)}
                className="w-3.5 h-3.5 rounded text-indigo-600 focus:ring-indigo-500"
              />
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 group-hover:text-slate-600 transition-colors">
                Auto-remove failed
              </span>
            </label>
          </div>
          <div className="flex items-center gap-3">
            {proxies.some(p => p.status === 'failed') && (
              <button 
                onClick={clearFailed}
                disabled={isBulkTesting}
                className="text-[11px] font-bold uppercase tracking-wider text-red-500 hover:text-red-600 disabled:opacity-50 transition-colors"
              >
                Clear Failed
              </button>
            )}
            {proxies.length > 0 && (
              <button 
                onClick={deleteAll}
                disabled={isBulkTesting}
                className={`text-[11px] font-bold uppercase tracking-wider disabled:opacity-50 transition-colors ${confirmDeleteAll ? 'text-red-600' : 'text-slate-400 hover:text-red-600'}`}
              >
                {confirmDeleteAll ? 'Confirm Delete All?' : 'Delete All'}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-3 max-h-[400px] overflow-y-auto pr-2 custom-scrollbar">
        {proxies.length === 0 && (
          <div className="text-center py-12 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
            <Shield className="w-10 h-10 text-slate-200 mx-auto mb-3" />
            <p className="text-sm text-slate-400">No proxies added yet</p>
          </div>
        )}
        {proxies.map(proxy => (
          <div key={proxy.id} className="bg-white border border-slate-100 p-3 rounded-xl hover:border-slate-200 transition-colors shadow-sm">
            <div className="flex items-center gap-3">
              <input 
                type="checkbox" 
                checked={proxy.enabled} 
                onChange={() => toggleProxy(proxy.id)} 
                className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500" 
              />
              <span className={`flex-1 text-sm font-medium truncate ${!proxy.enabled ? 'text-slate-300 line-through' : 'text-slate-700'}`}>
                {proxy.url}
              </span>
              {proxy.status === 'working' && <CheckCircle className="w-5 h-5 text-emerald-500" />}
              {proxy.status === 'failed' && <XCircle className="w-5 h-5 text-red-500" />}
              <div className="flex items-center gap-1">
                <button 
                  onClick={() => testProxy(proxy)} 
                  disabled={testingId === proxy.id || isBulkTesting} 
                  className="p-2 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 disabled:opacity-50 rounded-lg transition-all"
                  title="Test Connection"
                >
                  <RefreshCw className={`w-4 h-4 ${testingId === proxy.id && 'animate-spin'}`} />
                </button>
                <button 
                  onClick={() => removeProxy(proxy.id)} 
                  disabled={isBulkTesting}
                  className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-50 rounded-lg transition-all"
                  title="Remove"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
            
            {(proxy.country || proxy.speed) && proxy.status === 'working' && (
              <div className="mt-2 ml-7 flex flex-wrap gap-2">
                {proxy.country && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-600 uppercase tracking-tight">
                    📍 {proxy.country}
                  </span>
                )}
                {proxy.speed && (
                  <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-tight ${
                    proxy.speed < 500 ? 'bg-emerald-100 text-emerald-700' : 
                    proxy.speed < 1500 ? 'bg-amber-100 text-amber-700' : 
                    'bg-red-100 text-red-700'
                  }`}>
                    ⚡ {proxy.speed}ms
                  </span>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Bulk Add Modal */}
      {isBulkModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white w-full max-w-xl rounded-3xl shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-200">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-indigo-100 rounded-lg">
                  <Upload className="w-5 h-5 text-indigo-600" />
                </div>
                <h3 className="font-bold text-slate-800">Bulk Import Proxies</h3>
              </div>
              <button 
                onClick={() => setIsBulkModalOpen(false)}
                className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-xl transition-all"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-6">
              <p className="text-sm text-slate-500 mb-4">
                Paste your proxy list below. One proxy per line.
                <br />
                Supported formats: <code className="bg-slate-100 px-1 rounded text-indigo-600 font-semibold">http://host:port</code>, <code className="bg-slate-100 px-1 rounded text-indigo-600 font-semibold">socks5://host:port</code>
              </p>
              
              <textarea 
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder="socks5://45.144.54.249:8080&#10;socks4://185.142.156.229:2080&#10;http://34.140.137.151:80"
                className="w-full h-64 p-4 bg-slate-50 border border-slate-200 rounded-2xl outline-none focus:ring-2 focus:ring-indigo-500 transition-all font-mono text-sm"
              />
              
              <div className="mt-6 flex items-center justify-end gap-3">
                <button 
                  onClick={() => setIsBulkModalOpen(false)}
                  className="px-6 py-2.5 text-sm font-bold text-slate-500 hover:text-slate-800 uppercase tracking-wider"
                >
                  Cancel
                </button>
                <button 
                  onClick={handleBulkAdd}
                  className="px-8 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-bold uppercase tracking-wider shadow-lg shadow-indigo-100 transition-all"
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
