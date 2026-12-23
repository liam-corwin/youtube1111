import React, { useEffect, useState } from 'react';
import { Clock, Trash2 } from 'lucide-react';
import { HistoryItem } from '../types';

export function HistoryView() {
  const [history, setHistory] = useState<HistoryItem[]>([]);

  useEffect(() => {
    try {
      const savedHistory = JSON.parse(localStorage.getItem("yt_history") || "[]");
      setHistory(Array.isArray(savedHistory) ? savedHistory : []);
    } catch {
      setHistory([]);
    }
  }, []);

  const clearHistory = () => {
    localStorage.removeItem("yt_history");
    setHistory([]);
  };

  return (
    <div className="max-w-4xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-xl font-semibold text-slate-800 flex items-center gap-2">
          <Clock className="w-5 h-5 text-indigo-500" />
          Extraction History
        </h2>
        <button 
          onClick={clearHistory}
          className="text-sm text-red-600 hover:text-red-700 flex items-center gap-1"
        >
          <Trash2 className="w-4 h-4" />
          Clear All
        </button>
      </div>
      
      {history.length === 0 ? (
        <div className="text-center py-12 bg-white rounded-lg border border-slate-200 text-slate-500">
          No extraction history found yet.
        </div>
      ) : (
        <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
          {history.map((item) => (
            <div key={item.id} className="p-4 border-b border-slate-100 last:border-0 flex items-center justify-between">
              <div>
                <p className="font-medium text-slate-800 truncate max-w-[200px] sm:max-w-md md:max-w-lg">{item.channelUrl}</p>
                <p className="text-xs text-slate-500">
                  {new Date(item.timestamp).toLocaleString()} • {item.videoCount} videos
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
