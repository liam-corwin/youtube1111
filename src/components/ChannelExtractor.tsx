import { useState } from "react";
import { Search, Copy, ListPlus, Loader2, Check, Video, Trash2, Download } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { cn } from "../lib/utils";
import toast from "react-hot-toast";
import { HistoryItem } from "../types";

import { AudioPreviewPlayer } from "./AudioPreviewPlayer";
import { VerifySessionButton } from "./VerifySessionButton";
import { getProxy, markProxyFailed } from "../lib/proxy";
import { getActiveUserAgent } from "../lib/userAgents";

interface ExtractedVideo {
  id: string;
  title: string;
  url: string;
  publishedText?: string;
}

interface ChannelExtractorProps {
  onSendToBatch: (urls: string[]) => void;
}

export function ChannelExtractor({ onSendToBatch }: ChannelExtractorProps) {
  const [channelUrl, setChannelUrl] = useState("");
  const [isExtracting, setIsExtracting] = useState(false);
  const [videos, setVideos] = useState<ExtractedVideo[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const saveToHistory = (url: string, count: number) => {
    let history: HistoryItem[] = [];
    try {
      const parsed = JSON.parse(localStorage.getItem("yt_history") || "[]");
      if (Array.isArray(parsed)) history = parsed;
    } catch {}
    const newItem: HistoryItem = {
      id: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      channelUrl: url,
      timestamp: Date.now(),
      videoCount: count,
    };
    
    const newHistory = [newItem, ...history].slice(0, 20);
    localStorage.setItem("yt_history", JSON.stringify(newHistory));
  };

  const handleExtract = async () => {
    if (!channelUrl.trim()) return;
    setIsExtracting(true);
    setVideos([]);
    setSelectedIds(new Set());
    
    try {
      const headers: Record<string, string> = {};
      const activeUA = getActiveUserAgent();
      const activeProxy = getProxy();
      if (activeUA) headers['x-youtube-user-agent'] = activeUA;
      if (activeProxy) headers['x-youtube-proxy'] = activeProxy;

      const res = await fetch(`/api/channel-videos?url=${encodeURIComponent(channelUrl.trim())}`, { headers });
      if (res.headers.get("x-proxy-failed") === "true" && activeProxy) {
        markProxyFailed(activeProxy);
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to extract channel");
      }
      
      if (data.videos && data.videos.length > 0) {
        setVideos(data.videos);
        setSelectedIds(new Set(data.videos.map((v: ExtractedVideo) => v.id)));
        saveToHistory(channelUrl.trim(), data.videos.length);
        const label = data.playlistTitle ? ` from "${data.playlistTitle}"` : "";
        toast.success(`Successfully extracted ${data.videos.length} videos${label}`);
      } else {
        toast.error("No videos found for this YouTube link");
      }
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || "Failed to extract videos from this YouTube link.");
    } finally {
      setIsExtracting(false);
    }
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === videos.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(videos.map(v => v.id)));
    }
  };

  const toggleSelect = (id: string) => {
    const newSet = new Set(selectedIds);
    if (newSet.has(id)) newSet.delete(id);
    else newSet.add(id);
    setSelectedIds(newSet);
  };

  const copyToClipboard = (text: string, id: string = 'batch') => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const selectedUrls = videos.filter(v => selectedIds.has(v.id)).map(v => v.url);

  const removeSelected = () => {
    setVideos(prev => prev.filter(v => !selectedIds.has(v.id)));
    setSelectedIds(new Set());
    toast.success("Selected videos removed");
  };

  const downloadSelected = () => {
    onSendToBatch(selectedUrls);
    toast.success(`Added ${selectedUrls.length} videos to batch`);
    setSelectedIds(new Set());
  };

  return (
    <div className="w-full flex flex-col gap-6 max-w-5xl mx-auto pb-24">
      {/* Input Section */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 sm:p-6 shrink-0">
        <h2 className="text-lg font-semibold text-slate-800 mb-2 sm:mb-4">YouTube Channel, Playlist &amp; Link Extractor</h2>
        <p className="text-sm text-slate-500 mb-4 sm:mb-6">
          Paste any YouTube link — channel, <code>@handle</code>, shorts tab, playlist, mix, or single video — to extract video links ready to copy or download.
        </p>
        <div className="mb-4">
          <VerifySessionButton />
        </div>
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1 relative">
            <Search className="w-5 h-5 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={channelUrl}
              onChange={(e) => setChannelUrl(e.target.value)}
              placeholder="Paste any YouTube link: @handle, channel, playlist, shorts, or video..."
              className="w-full pl-12 pr-4 py-3 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleExtract();
                }
              }}
            />
          </div>
          <button
            onClick={handleExtract}
            disabled={isExtracting || !channelUrl}
            className="px-6 sm:px-8 py-3 bg-indigo-600 text-white font-bold rounded-lg shadow-md shadow-indigo-200 hover:bg-indigo-700 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shrink-0"
          >
            {isExtracting ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                Extracting...
              </>
            ) : (
              'Extract Links'
            )}
          </button>
        </div>
      </div>

      {/* Results Section */}
      {videos.length > 0 && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm flex flex-col overflow-hidden">
          <div className="px-4 sm:px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row justify-between items-start sm:items-center bg-slate-50/30 gap-4 sm:gap-0">
            <div className="flex items-center gap-4">
              <h2 className="font-semibold text-slate-700">Extracted Videos</h2>
              <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[10px] font-bold uppercase shrink-0">
                {videos.length} Found
              </span>
            </div>
            <div className="flex flex-wrap gap-2 sm:gap-3 w-full sm:w-auto">
              <button
                onClick={() => copyToClipboard(selectedUrls.join('\n'), 'copy-selected')}
                disabled={selectedIds.size === 0}
                className="flex-1 sm:flex-none px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
              >
                {copiedId === 'copy-selected' ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                Copy Selected ({selectedIds.size})
              </button>
              <button
                onClick={downloadSelected}
                disabled={selectedIds.size === 0}
                className="flex-1 sm:flex-none px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50 shadow-sm transition-colors flex items-center justify-center gap-2"
              >
                <ListPlus className="w-4 h-4" />
                Send to Downloader
              </button>
            </div>
          </div>

          <div className="overflow-x-auto w-full">
            <table className="w-full text-left border-collapse min-w-[600px] relative">
              <thead className="bg-slate-50/90 shadow-sm border-b border-slate-100">
                <tr className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                  <th className="px-5 py-3 w-12 text-center">
                    <input
                      type="checkbox"
                      checked={selectedIds.size === videos.length && videos.length > 0}
                      onChange={toggleSelectAll}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer w-4 h-4"
                    />
                  </th>
                  <th className="px-5 py-3">Video Title</th>
                  <th className="px-5 py-3">Link</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="text-sm divide-y divide-slate-100">
                {videos.map((video) => (
                  <tr key={video.id} className={cn("hover:bg-slate-50/50 transition-colors", selectedIds.has(video.id) && "bg-indigo-50/30")}>
                    <td className="px-5 py-3 text-center">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(video.id)}
                        onChange={() => toggleSelect(video.id)}
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer w-4 h-4"
                      />
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded bg-slate-100 flex items-center justify-center shrink-0 text-slate-400">
                           <Video className="w-4 h-4" />
                        </div>
                        <span className="font-medium text-slate-700 line-clamp-1">{video.title}</span>
                      </div>
                    </td>
                    <td className="px-5 py-3">
                      <a href={video.url} target="_blank" rel="noopener noreferrer" className="text-indigo-600 hover:underline text-xs font-mono">
                        {video.url}
                      </a>
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="flex items-center justify-end gap-2">
                         <AudioPreviewPlayer url={`/api/audio?url=${encodeURIComponent(video.url)}`} />
                         <button
                           onClick={() => copyToClipboard(video.url, video.id)}
                           className="p-2 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                           title="Copy Link"
                         >
                           {copiedId === video.id ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                         </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Floating Toolbar */}
      <AnimatePresence>
        {selectedIds.size > 1 && (
          <motion.div
            initial={{ opacity: 0, y: 50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 50 }}
            className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-white rounded-xl shadow-2xl border border-slate-200 px-6 py-3 flex items-center gap-4 z-50"
          >
            <span className="text-sm text-slate-600 font-medium whitespace-nowrap">{selectedIds.size} selected</span>
            <div className="w-px h-6 bg-slate-200" />
            <button onClick={removeSelected} className="text-sm text-red-600 hover:text-red-700 flex items-center gap-2">
              <Trash2 className="w-4 h-4" /> Remove
            </button>
            <button onClick={() => copyToClipboard(selectedUrls.join('\n'), 'copy-selected')} className="text-sm text-indigo-600 hover:text-indigo-700 flex items-center gap-2">
              <Copy className="w-4 h-4" /> Copy
            </button>
            <button onClick={downloadSelected} className="text-sm text-indigo-700 hover:text-indigo-800 font-semibold flex items-center gap-2">
              <Download className="w-4 h-4" /> Download
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
