import { useEffect, useState } from 'react';
import { Clock, Trash2 } from 'lucide-react';
import { HistoryItem } from '../types';
import { safeLocalStorageGet, safeLocalStorageRemove } from '../lib/utils';

export function HistoryView() {
  const [history, setHistory] = useState<HistoryItem[]>([]);

  useEffect(() => {
    try {
      const savedHistory = JSON.parse(safeLocalStorageGet("yt_history", "[]"));
      setHistory(Array.isArray(savedHistory) ? savedHistory : []);
    } catch {
      setHistory([]);
    }
  }, []);

  const clearHistory = () => {
    safeLocalStorageRemove("yt_history");
    setHistory([]);
  };

  return (
    <div className="max-w-4xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <h1 className="font-display text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
          <Clock className="w-5 h-5 text-[#E04F26]" />
          Extraction History
        </h1>
        {history.length > 0 && (
          <button
            type="button"
            onClick={clearHistory}
            className="text-xs font-semibold uppercase tracking-wider text-red-600 dark:text-red-400 hover:text-red-700 flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear All
          </button>
        )}
      </div>

      {history.length === 0 ? (
        <div className="text-center py-14 bg-white dark:bg-[#151921] rounded-xl border border-zinc-200 dark:border-zinc-800 text-sm text-zinc-500 dark:text-zinc-400">
          No extraction history found yet.
        </div>
      ) : (
        <div className="bg-white dark:bg-[#151921] rounded-xl border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800 overflow-hidden">
          {history.map((item) => (
            <div key={item.id} className="p-4 flex items-center justify-between gap-4 hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30 transition-colors">
              <div className="min-w-0">
                <p className="font-medium text-sm text-zinc-900 dark:text-zinc-100 truncate font-mono">{item.channelUrl}</p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 tabular-nums">
                  {new Date(item.timestamp).toLocaleString()} · {item.videoCount} videos
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
