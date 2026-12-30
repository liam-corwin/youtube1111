import { useEffect, useRef, useState } from "react";
import { Search, Copy, ListPlus, Loader2, Check, Video, Trash2, Download } from "lucide-react";
import { cn, generateStableId, safeCopyToClipboard, safeExternalHttpUrl, safeLocalStorageGet, safeLocalStorageSet } from "../lib/utils";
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
  const isMountedRef = useRef(true);
  const abortCtrlRef = useRef<AbortController | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortCtrlRef.current?.abort();
    };
  }, []);

  const saveToHistory = (url: string, count: number) => {
    let history: HistoryItem[] = [];
    try {
      const parsed = JSON.parse(safeLocalStorageGet("yt_history", "[]"));
      if (Array.isArray(parsed)) history = parsed;
    } catch {}
    const newItem: HistoryItem = {
      id: generateStableId("hist"),
      channelUrl: url,
      timestamp: Date.now(),
      videoCount: count,
    };

    const newHistory = [newItem, ...history].slice(0, 20);
    safeLocalStorageSet("yt_history", JSON.stringify(newHistory));
  };

  const handleExtract = async () => {
    if (!channelUrl.trim()) return;
    abortCtrlRef.current?.abort();
    const ctrl = new AbortController();
    abortCtrlRef.current = ctrl;

    setIsExtracting(true);
    setVideos([]);
    setSelectedIds(new Set());

    try {
      const headers: Record<string, string> = {};
      const activeUA = getActiveUserAgent();
      const activeProxy = getProxy();
      if (activeUA) headers["x-youtube-user-agent"] = activeUA;
      if (activeProxy) headers["x-youtube-proxy"] = activeProxy;

      const res = await fetch(`/api/channel-videos?url=${encodeURIComponent(channelUrl.trim())}`, {
        headers,
        signal: ctrl.signal,
      });
      if (res.headers.get("x-proxy-failed") === "true" && activeProxy) {
        markProxyFailed(activeProxy);
      }
      const data = await res.json().catch(() => ({}));
      if (!isMountedRef.current) return;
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
      if (err?.name === "AbortError" || !isMountedRef.current) return;
      console.error(err);
      toast.error(err?.message || "Failed to extract videos from this YouTube link.");
    } finally {
      if (isMountedRef.current) {
        setIsExtracting(false);
      }
    }
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === videos.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(videos.map((v) => v.id)));
    }
  };

  const toggleSelect = (id: string) => {
    const newSet = new Set(selectedIds);
    if (newSet.has(id)) newSet.delete(id);
    else newSet.add(id);
    setSelectedIds(newSet);
  };

  const copyToClipboard = async (text: string, id: string = "batch") => {
    const ok = await safeCopyToClipboard(text);
    if (!ok) {
      toast.error("Clipboard copy is blocked by this browser context.");
      return;
    }
    setCopiedId(id);
    toast.success("Copied to clipboard");
    window.setTimeout(() => {
      if (isMountedRef.current) {
        setCopiedId((prev) => (prev === id ? null : prev));
      }
    }, 2000);
  };

  const selectedUrls = videos.filter((v) => selectedIds.has(v.id)).map((v) => v.url);

  const removeSelected = () => {
    if (selectedIds.size === 0) return;
    setVideos((prev) => prev.filter((v) => !selectedIds.has(v.id)));
    setSelectedIds(new Set());
    toast.success("Selected videos removed");
  };

  const downloadSelected = () => {
    if (selectedUrls.length === 0) return;
    onSendToBatch(selectedUrls);
    toast.success(`Added ${selectedUrls.length} videos to batch`);
    setSelectedIds(new Set());
  };

  return (
    <div className="w-full flex flex-col gap-6 pb-20">
      {/* Extractor Input Panel */}
      <div className="bg-white dark:bg-[#151921] rounded-xl border border-zinc-200 dark:border-zinc-800 p-6 shrink-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div>
            <h1 className="font-display text-lg font-semibold text-[#14181F] dark:text-white">
              Channel, Playlist &amp; Video Extractor
            </h1>
            <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">
              Paste any YouTube channel, <code className="text-xs">@handle</code>, shorts tab, playlist, or video link to pull ready-to-convert links.
            </p>
          </div>
          <div className="shrink-0">
            <VerifySessionButton />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 mt-5">
          <div className="flex-1 relative">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={channelUrl}
              onChange={(e) => setChannelUrl(e.target.value)}
              placeholder="Paste any YouTube link: @handle, channel, playlist, shorts, or video..."
              aria-label="YouTube channel, playlist, or video link"
              className="w-full pl-10 pr-4 py-3 bg-[#F6F6F4] dark:bg-[#0D1015] text-[#14181F] dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 border border-zinc-200 dark:border-zinc-800 rounded-lg text-sm focus:outline-none focus:border-[#E04F26] focus:ring-1 focus:ring-[#E04F26] transition-colors"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleExtract();
                }
              }}
            />
          </div>
          <button
            type="button"
            onClick={handleExtract}
            disabled={isExtracting || !channelUrl.trim()}
            className="px-6 py-3 bg-[#E04F26] hover:bg-[#C83F1A] text-white font-semibold text-sm rounded-lg active:scale-[0.99] transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shrink-0 whitespace-nowrap"
          >
            {isExtracting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Extracting...
              </>
            ) : (
              "Extract Links"
            )}
          </button>
        </div>
      </div>

      {/* Results Table */}
      {videos.length > 0 && (
        <div className="bg-white dark:bg-[#151921] rounded-xl border border-zinc-200 dark:border-zinc-800 flex flex-col overflow-hidden">
          <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-col sm:flex-row justify-between items-start sm:items-center bg-[#F6F6F4]/70 dark:bg-[#11151C] gap-3">
            <div className="flex items-baseline gap-2.5">
              <h2 className="font-display font-semibold text-[#14181F] dark:text-white">Extracted Videos</h2>
              <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                {videos.length} found
              </span>
            </div>
            <div className="flex flex-wrap gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => copyToClipboard(selectedUrls.join("\n"), "copy-selected")}
                disabled={selectedIds.size === 0}
                className="flex-1 sm:flex-none px-4 py-2 text-xs font-semibold text-[#14181F] dark:text-zinc-100 bg-white dark:bg-[#1B202A] border border-zinc-200 dark:border-zinc-700 rounded-lg hover:border-zinc-300 dark:hover:border-zinc-600 disabled:opacity-50 transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
              >
                {copiedId === "copy-selected" ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                Copy ({selectedIds.size})
              </button>
              <button
                type="button"
                onClick={downloadSelected}
                disabled={selectedIds.size === 0}
                className="flex-1 sm:flex-none px-4 py-2 text-xs font-semibold text-white bg-[#E04F26] hover:bg-[#C83F1A] rounded-lg disabled:opacity-50 transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <ListPlus className="w-3.5 h-3.5" />
                Send to Batch Studio
              </button>
            </div>
          </div>

          <div className="overflow-x-auto w-full custom-scrollbar">
            <table className="w-full text-left border-collapse min-w-[600px]">
              <thead className="bg-[#F6F6F4] dark:bg-[#11151C] border-b border-zinc-200 dark:border-zinc-800">
                <tr className="text-[11px] text-zinc-500 dark:text-zinc-400 font-semibold">
                  <th className="px-5 py-3 w-12 text-center">
                    <input
                      type="checkbox"
                      checked={selectedIds.size === videos.length && videos.length > 0}
                      onChange={toggleSelectAll}
                      aria-label="Select all extracted videos"
                      className="rounded border-zinc-300 dark:border-zinc-600 accent-[#E04F26] cursor-pointer w-4 h-4"
                    />
                  </th>
                  <th className="px-5 py-3">Video Title</th>
                  <th className="px-5 py-3">Link</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="text-sm divide-y divide-zinc-100 dark:divide-zinc-800/80">
                {videos.map((video) => {
                  const safeHref = safeExternalHttpUrl(video.url);
                  return (
                    <tr
                      key={video.id}
                      className={cn(
                        "hover:bg-zinc-50 dark:hover:bg-zinc-800/40 transition-colors",
                        selectedIds.has(video.id) && "bg-[#E04F26]/[0.04] dark:bg-[#E04F26]/10"
                      )}
                    >
                      <td className="px-5 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(video.id)}
                          onChange={() => toggleSelect(video.id)}
                          aria-label={`Select ${video.title}`}
                          className="rounded border-zinc-300 dark:border-zinc-600 accent-[#E04F26] cursor-pointer w-4 h-4"
                        />
                      </td>
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center shrink-0 text-zinc-400">
                            <Video className="w-4 h-4" />
                          </div>
                          <span className="font-medium text-[#14181F] dark:text-zinc-100 line-clamp-1">{video.title}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3">
                        {safeHref ? (
                          <a
                            href={safeHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#E04F26] hover:underline text-xs font-mono"
                          >
                            {video.url}
                          </a>
                        ) : (
                          <span className="text-zinc-400 text-xs font-mono">{video.url}</span>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <AudioPreviewPlayer url={`/api/audio?url=${encodeURIComponent(video.url)}`} />
                          <button
                            type="button"
                            onClick={() => copyToClipboard(video.url, video.id)}
                            className="p-2 text-zinc-400 hover:text-[#E04F26] hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-lg transition-colors"
                            title="Copy Link"
                            aria-label={`Copy link for ${video.title}`}
                          >
                            {copiedId === video.id ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Selection Bar */}
      {selectedIds.size > 1 && (
        <div className="fixed bottom-4 sm:bottom-6 left-1/2 -translate-x-1/2 w-[calc(100%-2rem)] sm:w-auto max-w-full overflow-x-auto bg-white dark:bg-[#171B23] rounded-xl shadow-xl border border-zinc-200 dark:border-zinc-700 px-3.5 sm:px-5 py-3 flex items-center justify-between sm:justify-start gap-2.5 sm:gap-4 z-50 transition-all">
          <span className="text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-300 font-semibold whitespace-nowrap">
            {selectedIds.size} selected
          </span>
          <div className="w-px h-5 bg-zinc-200 dark:bg-zinc-700 shrink-0" />
          <button
            type="button"
            onClick={removeSelected}
            className="text-xs font-semibold text-red-600 dark:text-red-400 hover:underline flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" /> Remove
          </button>
          <button
            type="button"
            onClick={() => copyToClipboard(selectedUrls.join("\n"), "copy-selected")}
            className="text-xs font-semibold text-zinc-700 dark:text-zinc-200 hover:text-[#E04F26] flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Copy className="w-3.5 h-3.5" /> Copy
          </button>
          <button
            type="button"
            onClick={downloadSelected}
            className="px-3.5 py-1.5 bg-[#E04F26] hover:bg-[#C83F1A] text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" /> Send to Batch
          </button>
        </div>
      )}
    </div>
  );
}
