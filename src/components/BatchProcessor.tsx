import { useEffect, useRef, useState } from "react";
import { Play, Download, Settings2 } from "lucide-react";
import JSZip from "jszip";
import toast from "react-hot-toast";
import { AudioFormat, QueueItem } from "../types";
import { extractYouTubeVideoId, isValidYouTubeInputUrl, isYouTubeCollectionUrl } from "../lib/utils";
import { getProxy, markProxyFailed } from "../lib/proxy";
import { getActiveUserAgent } from "../lib/userAgents";
import { QueueItemCard } from "./QueueItemCard";
import { AnimatePresence } from "motion/react";

interface BatchProcessorProps {
  inputText: string;
  setInputText: (text: string) => void;
  onOpenSettings?: () => void;
}

export function BatchProcessor({ inputText, setInputText, onOpenSettings }: BatchProcessorProps) {
  const [format, setFormat] = useState<AudioFormat>("mp3_best");
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isDone, setIsDone] = useState(false);
  const [zipBlob, setZipBlob] = useState<Blob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const blobUrlsRef = useRef<string[]>([]);

  const revokeAllBlobUrls = () => {
    for (const u of blobUrlsRef.current) {
      try { URL.revokeObjectURL(u); } catch {}
    }
    blobUrlsRef.current = [];
  };

  useEffect(() => {
    return () => {
      revokeAllBlobUrls();
    };
  }, []);

  // Parse input text into a list of valid video or playlist URLs
  const rawLines = inputText.split("\n").map(l => l.trim()).filter(Boolean);
  const validUrls = rawLines.filter(isValidYouTubeInputUrl);
  const tooMany = validUrls.length > 100;

  const handleStart = async () => {
    if (validUrls.length === 0 || tooMany) return;

    revokeAllBlobUrls();
    setIsProcessing(true);
    setIsDone(false);
    setZipBlob(null);
    setError(null);

    // Expand any YouTube playlist or channel URLs into individual video URLs first
    const resolvedEntries: Array<{ url: string; title?: string }> = [];
    const seenResolved = new Set<string>();
    const addEntry = (url: string, title?: string) => {
      if (!url || seenResolved.has(url)) return;
      seenResolved.add(url);
      resolvedEntries.push({ url, title });
    };

    const hasCollection = validUrls.some(isYouTubeCollectionUrl);
    if (hasCollection) {
      const expandToast = toast.loading("Expanding YouTube links...");
      const activeUA = getActiveUserAgent();
      const activeProxy = getProxy();
      const headers: Record<string, string> = {};
      if (activeUA) headers["x-youtube-user-agent"] = activeUA;
      if (activeProxy) headers["x-youtube-proxy"] = activeProxy;

      for (const u of validUrls) {
        if (isYouTubeCollectionUrl(u)) {
          try {
            const res = await fetch(`/api/channel-videos?url=${encodeURIComponent(u)}`, { headers });
            if (res.headers.get("x-proxy-failed") === "true" && activeProxy) {
              markProxyFailed(activeProxy);
            }
            const data = await res.json().catch(() => ({}));
            if (res.ok && Array.isArray(data.videos) && data.videos.length > 0) {
              for (const v of data.videos) {
                if (typeof v?.url === "string" && v.url) {
                  addEntry(v.url, typeof v?.title === "string" ? v.title : undefined);
                }
              }
            } else if (extractYouTubeVideoId(u)) {
              addEntry(u);
            }
          } catch {
            if (extractYouTubeVideoId(u)) addEntry(u);
          }
        } else {
          addEntry(u);
        }
      }
      if (resolvedEntries.length === 0) {
        toast.error("Could not extract any videos from the provided YouTube link(s).", { id: expandToast });
        setIsProcessing(false);
        return;
      }
      if (resolvedEntries.length > 100) {
        resolvedEntries.length = 100;
        toast.success("Links expanded — queued first 100 videos.", { id: expandToast });
      } else {
        toast.success(`Expanded to ${resolvedEntries.length} videos`, { id: expandToast });
      }
    } else {
      for (const u of validUrls) addEntry(u);
    }

    // Initialize queue with pre-seeded titles when available
    const initialQueue: QueueItem[] = resolvedEntries.map((entry, i) => {
      const videoId = extractYouTubeVideoId(entry.url);
      return {
        id: `task-${Date.now()}-${i}`,
        originalUrl: entry.url,
        videoId,
        status: "idle",
        progress: 0,
        metadata: entry.title
          ? {
              title: entry.title,
              author: "",
              thumbnail: videoId ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg` : "",
            }
          : undefined,
      };
    });

    setQueue(initialQueue);

    const zip = new JSZip();
    const usedFileNames = new Set<string>();

    // Process each item (simulating high-speed batch with concurrency of 3)
    const processItem = async (item: QueueItem, index: number): Promise<boolean> => {
      const updateItem = (updates: Partial<QueueItem>) => {
        setQueue(q => {
          const newQ = [...q];
          newQ[index] = { ...newQ[index], ...updates };
          return newQ;
        });
      };

      try {
        const ytCookies = localStorage.getItem("yt_cookies") || "";
        const activeUA = getActiveUserAgent();

        const ytProxy = getProxy();
        const headers: Record<string, string> = {};
        if (activeUA) {
          headers['x-youtube-user-agent'] = activeUA;
        }
        if (ytProxy) {
          headers['x-youtube-proxy'] = ytProxy;
        }

        // 1. Fetch Metadata (reuse pre-seeded title when available)
        updateItem({ status: "fetching_metadata", progress: 15 });
        let metadata: any = {};
        try {
          const res = await fetch(`/api/metadata?url=${encodeURIComponent(item.originalUrl)}`, { headers });
          if (res.ok) {
            metadata = await res.json();
          }
        } catch {
          // Best-effort metadata fetch
        }

        const resolvedTitle = metadata.title || item.metadata?.title || `YouTube Video ${item.videoId || "Unknown"}`;
        updateItem({
          progress: 35,
          status: "converting",
          metadata: {
            title: resolvedTitle,
            author: metadata.author_name || item.metadata?.author || "Unknown Channel",
            thumbnail: metadata.thumbnail_url || item.metadata?.thumbnail || (item.videoId ? `https://img.youtube.com/vi/${item.videoId}/hqdefault.jpg` : ""),
          },
        });

        // 2. Download & convert audio to MP3 at selected bitrate
        const performDownload = async (useAlt = false): Promise<{ buffer: ArrayBuffer; source: string }> => {
          const attemptUA = useAlt ? getActiveUserAgent(activeUA) : activeUA;
          const attemptProxy = useAlt ? getProxy(ytProxy) : ytProxy;
          const controller = new AbortController();
          const timeout = window.setTimeout(() => controller.abort(), 90_000);

          let res: Response;
          try {
            res = await fetch("/api/audio", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: controller.signal,
              body: JSON.stringify({
                url: item.originalUrl,
                proxy: attemptProxy || undefined,
                cookie: ytCookies || undefined,
                userAgent: attemptUA || undefined,
                useAlternativeMethod: useAlt,
                title: metadata.title || undefined,
                artist: metadata.author_name || undefined,
                format,
              }),
            });
          } finally {
            window.clearTimeout(timeout);
          }

          if (res.headers.get("x-proxy-failed") === "true" && attemptProxy) {
            markProxyFailed(attemptProxy);
          }

          if (res.ok) {
            const contentType = res.headers.get("content-type") || "";
            if (contentType.includes("application/json")) {
              const errData = await res.json().catch(() => ({}));
              throw new Error(errData.error || "Server returned an error instead of audio.");
            }
            const buffer = await res.arrayBuffer();
            if (buffer.byteLength < 1024) {
              if (!useAlt) return await performDownload(true);
              throw new Error("Download returned empty data. YouTube may be blocking this request or IP.");
            }
            return {
              buffer,
              source: res.headers.get("x-audio-source") || "youtube",
            };
          } else {
            const errData = await res.json().catch(() => ({}));
            const errMsg = errData.error || `HTTP error ${res.status}`;
            if (errMsg.includes("Proxy error") && attemptProxy) {
              markProxyFailed(attemptProxy);
            }

            const nextProxy = getProxy(attemptProxy);
            const hasDifferentProxy = Boolean(nextProxy && nextProxy !== attemptProxy);
            const retryable =
              errMsg.includes("bot detection") ||
              errMsg.includes("Proxy error") ||
              errMsg.includes("timed out") ||
              errMsg.includes("empty data");
            if (!useAlt && hasDifferentProxy && retryable) {
              return await performDownload(true);
            }
            throw new Error(errMsg);
          }
        };

        let audioBuffer: ArrayBuffer;
        let audioSource = "youtube";
        try {
          const downloaded = await performDownload(false);
          audioBuffer = downloaded.buffer;
          audioSource = downloaded.source;
        } catch (err: any) {
          const rawMsg =
            err?.name === "AbortError"
              ? "Download timed out after 90 seconds."
              : (err?.message || "Failed to download audio.");
          console.warn("Download failed:", rawMsg);
          let cleanMsg = rawMsg
            .split("\n")[0]
            .replace(/ChildProcessError: /, "")
            .replace(/ERROR: \[youtube\] [^:]+: /, "")
            .replace(/Sign in to confirm you’re not a bot/, "YouTube bot detection triggered")
            .trim();

          if (cleanMsg.includes("exited with code") || cleanMsg.includes("The command spawned as")) {
            cleanMsg = "Download failed. YouTube may be blocking this request or IP.";
          }

          updateItem({ status: "error", error: cleanMsg, progress: 0 });
          return false;
        }

        updateItem({ status: "tagging", progress: 95 });

        // 3. Package into ZIP and keep object URL for instant preview & single download
        const safeTitle = (metadata.title || item.videoId || "audio")
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const safeAuthor = (metadata.author_name || "")
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const baseName = safeAuthor ? `${safeAuthor} - ${safeTitle}` : safeTitle;
        let fileName = `${baseName || "audio"}.mp3`;
        let suffix = 2;
        while (usedFileNames.has(fileName)) {
          fileName = `${baseName || "audio"}_${suffix++}.mp3`;
        }
        usedFileNames.add(fileName);

        const mp3Blob = new Blob([audioBuffer], { type: "audio/mpeg" });
        const blobUrl = URL.createObjectURL(mp3Blob);
        blobUrlsRef.current.push(blobUrl);

        zip.file(fileName, audioBuffer, { binary: true });

        updateItem({ status: "completed", progress: 100, blobUrl, audioSource, format });
        return true;
      } catch (err) {
        console.error(err);
        updateItem({ status: "error", error: "Failed to process", progress: 0 });
        return false;
      }
    };

    // Run with concurrency of 2 to avoid triggering burst rate limits
    const concurrency = 2;
    let i = 0;
    
    let successCount = 0;
    let errorCount = 0;
    
    const executeNext = async (): Promise<void> => {
      if (i >= initialQueue.length) return;
      const index = i++;
      try {
        const success = await processItem(initialQueue[index], index);
        if (success) {
          successCount++;
        } else {
          errorCount++;
        }
      } catch (e) {
        errorCount++;
      }
      return executeNext();
    };

    const workers = Array.from({ length: Math.min(concurrency, initialQueue.length) }, () => executeNext());
    
    await Promise.all(workers);

    // Generate ZIP
    try {
      if (successCount > 0) {
        const content = await zip.generateAsync({ type: "blob" });
        setZipBlob(content);
      }
      setIsDone(true);
      
      if (successCount > 0 && errorCount === 0) {
        toast.success(`Successfully processed ${successCount} files`);
      } else if (successCount > 0 && errorCount > 0) {
        toast.success(`Processed ${successCount} files, ${errorCount} failed`);
      } else if (successCount === 0 && errorCount > 0) {
        toast.error(`Failed to process all ${errorCount} files`);
      }
    } catch (err) {
      setError("Failed to generate ZIP package.");
      toast.error("Failed to generate ZIP package.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDownload = () => {
    if (!zipBlob) return;
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vocuno-batch-${Date.now()}.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const completedCount = queue.filter(q => q.status === "completed").length;
  const errorCount = queue.filter(q => q.status === "error").length;
  const activeItems = queue.filter(q => ["fetching_metadata", "converting", "tagging"].includes(q.status));
  const waitingCount = queue.filter(q => q.status === "idle").length;

  return (
    <div className="flex flex-col lg:flex-row w-full gap-6">
      {/* Left Column: Input & Settings */}
      <div className="w-full lg:w-5/12 flex flex-col gap-4 shrink-0">
        <div className="bg-white border border-slate-200 shadow-sm rounded-2xl flex flex-col overflow-hidden p-6">
          <div className="flex justify-between items-center mb-6">
            <h2 className="font-semibold text-slate-800">Link Queue <span className="ml-2 text-xs font-normal text-slate-500">{validUrls.length} / 100 Valid</span></h2>
            <button
              onClick={() => setInputText("")}
              disabled={isProcessing || inputText.length === 0}
              className="text-xs text-indigo-600 font-medium hover:underline disabled:opacity-50"
            >
              Clear All
            </button>
          </div>
          
          <textarea
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            disabled={isProcessing}
            placeholder="Paste your YouTube links here (one per line)..."
            className="w-full min-h-[200px] lg:min-h-[300px] p-4 text-sm font-mono leading-relaxed text-slate-600 focus:outline-none resize-y bg-slate-50 border border-slate-200 rounded-xl focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-all disabled:opacity-50"
          />
          
          {tooMany && (
            <div className="mt-4">
              <p className="text-red-500 text-xs flex items-center gap-1.5">
                <Settings2 className="w-3.5 h-3.5" />
                Maximum 100 links allowed per batch.
              </p>
            </div>
          )}

          <div className="mt-6 p-4 bg-slate-50 border border-slate-200 rounded-xl">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold text-slate-500 uppercase">Batch Settings</span>
            </div>
            <div className="grid grid-cols-1 gap-4">
              <div className="flex flex-col gap-1">
                <label className="text-[10px] text-slate-500 font-bold uppercase">Format</label>
                <select 
                  value={format}
                  onChange={(e) => setFormat(e.target.value as AudioFormat)}
                  disabled={isProcessing}
                  className="text-sm bg-white border border-slate-200 rounded-lg px-3 py-2 focus:ring-1 focus:ring-indigo-500 focus:border-indigo-500 outline-none disabled:opacity-50 transition-all"
                >
                  <option value="mp3_best">MP3 (Best Quality)</option>
                  <option value="mp3_medium">MP3 (Medium Quality)</option>
                  <option value="mp3_low">MP3 (Low Quality)</option>
                </select>
              </div>
              <div className="p-3 bg-amber-50 border border-amber-100 rounded-lg">
                <p className="text-[10px] text-amber-700 leading-relaxed font-medium">
                  <strong>Auto-Rotation Active:</strong> User-Agents are automatically set and rotated on retries. 
                  If YouTube still blocks downloads from this IP, add working <strong>Proxies</strong> (or optional personal <strong>Cookies</strong>) in Settings.
                </p>
              </div>
            </div>
          </div>
        </div>
        
        <button
          onClick={handleStart}
          disabled={isProcessing || validUrls.length === 0 || tooMany}
          className="w-full py-4 bg-indigo-600 rounded-2xl font-bold text-lg text-white hover:bg-indigo-700 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-indigo-600 flex justify-center items-center gap-2 shadow-lg shadow-indigo-200"
        >
          {isProcessing ? (
            <span className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-white animate-ping" />
              Processing...
            </span>
          ) : (
            <span className="flex items-center gap-2">
              <Play className="w-5 h-5 fill-current" />
              Initialize Processing
            </span>
          )}
        </button>
      </div>

      {/* Right Column: Processing Queue & Results */}
      <div className="w-full lg:w-7/12 flex flex-col">
        {!isProcessing && queue.length === 0 ? (
          <div className="bg-white border border-slate-200 shadow-sm rounded-2xl flex flex-col items-center justify-center text-center p-8 min-h-[300px]">
            <div className="w-16 h-16 rounded-2xl bg-indigo-50 flex items-center justify-center mb-6">
              <Download className="w-6 h-6 text-indigo-600" />
            </div>
            <h3 className="text-xl font-bold text-slate-900 mb-2">Ready to convert</h3>
            <p className="text-slate-500 max-w-xs text-sm leading-relaxed">
              Paste your links on the left and start the capture. The application will automatically fetch metadata and package your files.
            </p>
          </div>
        ) : (
          <div className="bg-white border border-slate-200 shadow-sm rounded-2xl flex flex-col overflow-hidden p-6">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 sm:gap-0 mb-5">
              <h2 className="font-semibold text-slate-800">Active Workbench</h2>
              <div className="flex flex-wrap gap-2">
                {activeItems.length > 0 && (
                  <span className="px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 text-[10px] font-bold uppercase border border-indigo-100">
                    {activeItems.length} Active
                  </span>
                )}
                {waitingCount > 0 && (
                  <span className="px-3 py-1 rounded-full bg-amber-50 text-amber-700 text-[10px] font-bold uppercase border border-amber-100">
                    {waitingCount} Queued
                  </span>
                )}
                <span className="px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold uppercase border border-emerald-100">
                  {completedCount} Complete
                </span>
                {errorCount > 0 && (
                  <span className="px-3 py-1 rounded-full bg-red-50 text-red-700 text-[10px] font-bold uppercase border border-red-100">
                    {errorCount} Errors
                  </span>
                )}
              </div>
            </div>

            {isProcessing && queue.length > 0 && (
              <div className="mb-5 p-4 bg-indigo-50/70 border border-indigo-100 rounded-xl flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-indigo-900">
                  <span>
                    Processed {completedCount + errorCount} of {queue.length} videos ({Math.round(((completedCount + errorCount) / queue.length) * 100)}%)
                  </span>
                  {activeItems.length > 0 && (
                    <span className="text-indigo-700 truncate max-w-full sm:max-w-md">
                      Working on: {activeItems.map((a) => a.metadata?.title || a.videoId || a.originalUrl).join(" · ")}
                    </span>
                  )}
                </div>
                <div className="w-full bg-white rounded-full h-2.5 overflow-hidden border border-indigo-100">
                  <div
                    className="bg-indigo-600 h-full transition-all duration-300 ease-out"
                    style={{ width: `${((completedCount + errorCount) / queue.length) * 100}%` }}
                  />
                </div>
              </div>
            )}

            {errorCount > 0 && (
              <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-2xl flex items-start gap-4 shadow-sm animate-in fade-in slide-in-from-top-2 duration-300">
                <div className="shrink-0">
                  <div className="w-8 h-8 rounded-full bg-red-100 flex items-center justify-center text-red-600">
                    <span className="font-bold text-lg">!</span>
                  </div>
                </div>
                <div className="flex flex-col gap-2">
                  <p className="text-sm font-bold text-red-900">Why are downloads failing?</p>
                  <p className="text-xs text-red-700 leading-relaxed font-medium">
                    YouTube frequently blocks automated requests from cloud servers. This can result in <span className="underline decoration-red-300">"Bot Detection"</span> or <span className="underline decoration-red-300">"Proxy Errors"</span>.
                  </p>
                  <div className="mt-1 flex flex-col gap-2 bg-white/50 p-3 rounded-xl border border-red-100">
                    <p className="text-[11px] text-red-800 font-bold uppercase tracking-wider">Solution:</p>
                    <p className="text-xs text-red-800 leading-relaxed">
                      1. <strong>User-Agent rotation</strong> is configured automatically across all browser presets.<br />
                      2. Failed downloads automatically try all fallback extractors (<strong>yt-dlp</strong>, <strong>Innertube</strong>, &amp; <strong>ytdl-core</strong>).<br />
                      3. To resolve YouTube bot detection from this server IP, upload your exported <strong>cookies.txt</strong> or add a working <strong>Proxy</strong> in Settings.
                    </p>
                    {onOpenSettings && (
                      <button
                        type="button"
                        onClick={onOpenSettings}
                        className="mt-1 self-start inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-600 text-white rounded-lg text-xs font-semibold hover:bg-red-700 transition-colors"
                      >
                        <Settings2 className="w-3.5 h-3.5" />
                        Open Settings
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="overflow-x-auto overflow-y-auto max-h-[480px] w-full border border-slate-100 rounded-xl">
              <table className="w-full text-left border-collapse min-w-[500px]">
                <thead className="bg-slate-50 border-b border-slate-100 sticky top-0 z-10">
                  <tr className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">
                    <th className="px-4 sm:px-6 py-3">Video / Asset Title</th>
                    <th className="px-4 sm:px-6 py-3">Status</th>
                    <th className="px-4 sm:px-6 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="text-sm divide-y divide-slate-100">
                  <AnimatePresence>
                    {queue.map((item, idx) => (
                      <QueueItemCard key={item.id} item={item} index={idx} />
                    ))}
                  </AnimatePresence>
                </tbody>
              </table>
            </div>

            {/* Summary Bar */}
            {isDone && zipBlob && (
              <div className="p-4 sm:p-5 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 sm:gap-0">
                <div className="flex gap-8">
                  <div className="flex flex-col">
                    <span className="text-[10px] text-slate-400 font-bold uppercase">Total Files</span>
                    <span className="text-sm font-semibold text-slate-700">{completedCount} items</span>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[10px] text-slate-400 font-bold uppercase">Package Format</span>
                    <span className="text-sm font-semibold text-slate-700">ZIP Archive</span>
                  </div>
                </div>
                <button
                  onClick={handleDownload}
                  className="w-full sm:w-auto flex items-center justify-center gap-2 px-6 py-2.5 bg-emerald-600 text-white font-bold rounded-lg hover:bg-emerald-700 transition-colors shadow-md"
                >
                  <Download className="w-5 h-5" />
                  Download All (.ZIP)
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
