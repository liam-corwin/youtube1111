import { useEffect, useRef, useState } from "react";
import { Play, Download, Settings2 } from "lucide-react";
import toast from "react-hot-toast";
import { AudioFormat, QueueItem } from "../types";
import { extractYouTubeVideoId, isValidYouTubeInputUrl, isYouTubeCollectionUrl, safeLocalStorageGet, sanitizeFileNamePart, triggerBlobDownload } from "../lib/utils";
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
  const isMountedRef = useRef(true);

  const revokeAllBlobUrls = () => {
    for (const u of blobUrlsRef.current) {
      try { URL.revokeObjectURL(u); } catch {}
    }
    blobUrlsRef.current = [];
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      revokeAllBlobUrls();
    };
  }, []);

  // Parse input text into a deduplicated list of valid video, playlist, or channel URLs
  const rawLines = inputText.split("\n").map(l => l.trim()).filter(Boolean);
  const validUrls = Array.from(new Set(rawLines.filter(isValidYouTubeInputUrl)));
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

    const { default: JSZip } = await import("jszip");
    if (!isMountedRef.current) return;
    const zip = new JSZip();
    const usedFileNames = new Set<string>();

    // Process each item (simulating high-speed batch with concurrency of 3)
    const processItem = async (item: QueueItem, index: number): Promise<boolean> => {
      const updateItem = (updates: Partial<QueueItem>) => {
        if (!isMountedRef.current) return;
        setQueue(q => {
          if (!q[index]) return q;
          const newQ = [...q];
          newQ[index] = { ...newQ[index], ...updates };
          return newQ;
        });
      };

      try {
        const ytCookies = safeLocalStorageGet("yt_cookies");
        const activeUA = getActiveUserAgent();

        const ytProxy = getProxy();
        const headers: Record<string, string> = {};
        if (activeUA) {
          headers['x-youtube-user-agent'] = activeUA;
        }
        if (ytProxy) {
          headers['x-youtube-proxy'] = ytProxy;
        }

        // 1. Fetch Metadata (preserve pre-seeded playlist/channel title if metadata falls back to a placeholder)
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

        const rawMetaTitle = typeof metadata?.title === "string" ? metadata.title.trim() : "";
        const isPlaceholderMetaTitle =
          !rawMetaTitle ||
          rawMetaTitle === "Audio Track" ||
          /^YouTube Video [0-9A-Za-z_-]{11}$/.test(rawMetaTitle);
        const resolvedTitle = !isPlaceholderMetaTitle
          ? rawMetaTitle
          : (item.metadata?.title || rawMetaTitle || `YouTube Video ${item.videoId || "Unknown"}`);

        const rawMetaAuthor = typeof metadata?.author_name === "string" ? metadata.author_name.trim() : "";
        const resolvedAuthor =
          rawMetaAuthor && rawMetaAuthor !== "YouTube"
            ? rawMetaAuthor
            : (item.metadata?.author || rawMetaAuthor || "Unknown Channel");

        updateItem({
          progress: 35,
          status: "converting",
          metadata: {
            title: resolvedTitle,
            author: resolvedAuthor,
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
                title: resolvedTitle || undefined,
                artist: resolvedAuthor !== "Unknown Channel" ? resolvedAuthor : undefined,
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

            const retryable =
              errMsg.includes("bot detection") ||
              errMsg.includes("Proxy error") ||
              errMsg.includes("timed out") ||
              errMsg.includes("empty data");
            if (!useAlt && retryable) {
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
        const safeTitle = sanitizeFileNamePart(resolvedTitle || item.videoId || "audio", "audio");
        const safeAuthor = sanitizeFileNamePart(resolvedAuthor && resolvedAuthor !== "Unknown Channel" ? resolvedAuthor : "");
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
      if (!isMountedRef.current || i >= initialQueue.length) return;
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
      if (!isMountedRef.current) return;
      if (successCount > 0) {
        const content = await zip.generateAsync({ type: "blob" });
        if (!isMountedRef.current) return;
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
    } catch {
      if (isMountedRef.current) {
        setError("Failed to generate ZIP package.");
        toast.error("Failed to generate ZIP package.");
      }
    } finally {
      if (isMountedRef.current) {
        setIsProcessing(false);
      }
    }
  };

  const handleDownload = () => {
    if (!zipBlob) return;
    triggerBlobDownload(zipBlob, `sounddock-batch-${Date.now()}.zip`);
  };

  const completedCount = queue.filter(q => q.status === "completed").length;
  const errorCount = queue.filter(q => q.status === "error").length;
  const hasBotOrNetworkBlock = queue.some(
    q => q.status === "error" && /bot|proxy|timed out|blocking|cookie/i.test(q.error || "")
  );
  const activeItems = queue.filter(q => ["fetching_metadata", "converting", "tagging"].includes(q.status));
  const waitingCount = queue.filter(q => q.status === "idle").length;

  return (
    <div className="flex flex-col lg:flex-row w-full gap-6 items-start">
      {/* Left Column: Queue Input & Output Format */}
      <div className="w-full lg:w-5/12 flex flex-col gap-4 shrink-0">
        <div className="bg-white dark:bg-[#151921] border border-zinc-200 dark:border-zinc-800 rounded-xl flex flex-col p-6">
          <div className="flex justify-between items-center mb-4">
            <div className="flex items-baseline gap-2.5">
              <h1 className="font-display font-semibold text-base text-[#14181F] dark:text-white">
                Link Queue
              </h1>
              <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                {validUrls.length} / 100 valid
              </span>
            </div>
            <button
              type="button"
              onClick={() => setInputText("")}
              disabled={isProcessing || inputText.length === 0}
              className="text-xs text-[#E04F26] font-semibold hover:underline disabled:opacity-40 whitespace-nowrap"
            >
              Clear All
            </button>
          </div>

          <textarea
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            disabled={isProcessing}
            placeholder="Paste YouTube video, playlist, or @channel links (one per line)..."
            className="w-full min-h-[210px] lg:min-h-[280px] p-4 text-xs sm:text-sm font-mono leading-relaxed text-[#14181F] dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none resize-y bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg focus:border-[#E04F26] focus:ring-1 focus:ring-[#E04F26] transition-colors disabled:opacity-50"
          />

          {tooMany && (
            <div className="mt-3">
              <p className="text-red-600 dark:text-red-400 text-xs flex items-center gap-1.5 font-medium">
                <Settings2 className="w-3.5 h-3.5 shrink-0" />
                Maximum 100 links allowed per batch.
              </p>
            </div>
          )}

          <div className="mt-5 pt-5 border-t border-zinc-200/80 dark:border-zinc-800 space-y-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs text-zinc-600 dark:text-zinc-300 font-semibold">
                Output Audio Quality
              </label>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as AudioFormat)}
                disabled={isProcessing}
                className="text-sm bg-[#F6F6F4] dark:bg-[#0D1015] text-[#14181F] dark:text-zinc-100 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 py-2.5 focus:ring-1 focus:ring-[#E04F26] focus:border-[#E04F26] outline-none disabled:opacity-50 transition-colors"
              >
                <option value="mp3_best">MP3 · 320 kbps (Best Quality)</option>
                <option value="mp3_medium">MP3 · 192 kbps (Standard)</option>
                <option value="mp3_low">MP3 · 128 kbps (Compact)</option>
              </select>
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              User-Agent profiles rotate automatically on retries. If YouTube blocks this server IP, add cookies.txt or a proxy in Settings.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleStart}
          disabled={isProcessing || validUrls.length === 0 || tooMany}
          className="w-full py-3.5 px-6 bg-[#E04F26] hover:bg-[#C83F1A] rounded-xl font-display font-semibold text-base text-white active:scale-[0.99] transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-[#E04F26] flex justify-center items-center gap-2 whitespace-nowrap"
        >
          {isProcessing ? (
            <>
              <span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
              Converting Queue...
            </>
          ) : (
            <>
              <Play className="w-4 h-4 fill-current" />
              Start Conversion
            </>
          )}
        </button>
      </div>

      {/* Right Column: Live Conversion Queue & ZIP Package */}
      <div className="w-full lg:w-7/12 flex flex-col">
        {!isProcessing && queue.length === 0 ? (
          <div className="bg-white dark:bg-[#151921] border border-zinc-200 dark:border-zinc-800 rounded-xl flex flex-col items-center justify-center text-center p-10 min-h-[340px]">
            <div className="w-14 h-14 rounded-xl bg-zinc-100 dark:bg-zinc-800/80 flex items-center justify-center mb-5 text-[#E04F26]">
              <Download className="w-6 h-6" />
            </div>
            <h3 className="font-display text-xl font-semibold text-[#14181F] dark:text-white mb-2">
              Ready to convert
            </h3>
            <p className="text-zinc-500 dark:text-zinc-400 max-w-sm text-sm leading-relaxed">
              Add YouTube video, playlist, or channel links on the left to convert every track to tagged MP3 files and bundle them into a ZIP archive.
            </p>
          </div>
        ) : (
          <div className="bg-white dark:bg-[#151921] border border-zinc-200 dark:border-zinc-800 rounded-xl flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
              <h2 className="font-display font-semibold text-base text-[#14181F] dark:text-white">
                Conversion Queue
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium tabular-nums">
                {activeItems.length > 0 && (
                  <span className="text-[#E04F26] font-semibold">
                    {activeItems.length} Active
                  </span>
                )}
                {activeItems.length > 0 && (waitingCount > 0 || completedCount > 0 || errorCount > 0) && (
                  <span className="text-zinc-300 dark:text-zinc-700" aria-hidden="true">·</span>
                )}
                {waitingCount > 0 && (
                  <>
                    <span className="text-amber-700 dark:text-amber-400">{waitingCount} Queued</span>
                    <span className="text-zinc-300 dark:text-zinc-700" aria-hidden="true">·</span>
                  </>
                )}
                <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                  {completedCount} Ready
                </span>
                {errorCount > 0 && (
                  <>
                    <span className="text-zinc-300 dark:text-zinc-700" aria-hidden="true">·</span>
                    <span className="text-red-600 dark:text-red-400 font-semibold">
                      {errorCount} Failed
                    </span>
                  </>
                )}
              </div>
            </div>

            {isProcessing && queue.length > 0 && (
              <div className="px-6 py-3.5 bg-[#F6F6F4] dark:bg-[#0D1015]/70 border-b border-zinc-200 dark:border-zinc-800 flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold tabular-nums text-[#14181F] dark:text-zinc-100">
                    Processed {completedCount + errorCount} of {queue.length} videos ({Math.round(((completedCount + errorCount) / queue.length) * 100)}%)
                  </span>
                  {activeItems.length > 0 && (
                    <span className="text-zinc-600 dark:text-zinc-400 truncate max-w-full sm:max-w-md">
                      Active: {activeItems.map((a) => a.metadata?.title || a.videoId || a.originalUrl).join(" · ")}
                    </span>
                  )}
                </div>
                <div className="w-full bg-zinc-200 dark:bg-zinc-800 rounded-full h-2 overflow-hidden">
                  <div
                    className="bg-[#E04F26] h-full transition-all duration-300 ease-out"
                    style={{ width: `${((completedCount + errorCount) / queue.length) * 100}%` }}
                  />
                </div>
              </div>
            )}

            {error && (
              <div className="mx-6 mt-5 p-3 bg-red-50/80 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 rounded-lg text-xs text-red-700 dark:text-red-300 font-medium">
                {error}
              </div>
            )}

            {errorCount > 0 && (
              <div className="mx-6 mt-5 p-4 bg-red-50/80 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-red-800 dark:text-red-300">
                    {hasBotOrNetworkBlock
                      ? "Some tracks were blocked by YouTube from this server IP."
                      : `${errorCount} track${errorCount === 1 ? "" : "s"} failed to convert.`}
                  </p>
                  <p className="text-xs text-red-700/90 dark:text-red-400">
                    {hasBotOrNetworkBlock
                      ? "Upload your exported cookies.txt or add a working proxy in Settings to bypass verification checks."
                      : "Check the failed item details below or configure cookies/proxies in Settings before retrying."}
                  </p>
                </div>
                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="shrink-0 self-start sm:self-center inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-semibold transition-colors whitespace-nowrap"
                  >
                    <Settings2 className="w-3.5 h-3.5" />
                    Open Settings
                  </button>
                )}
              </div>
            )}

            <div className="overflow-x-auto overflow-y-auto max-h-[480px] w-full custom-scrollbar">
              <table className="w-full text-left border-collapse min-w-[500px]">
                <thead className="bg-[#F6F6F4] dark:bg-[#11151C] border-b border-zinc-200 dark:border-zinc-800 sticky top-0 z-10">
                  <tr className="text-[11px] text-zinc-500 dark:text-zinc-400 font-semibold">
                    <th className="px-4 sm:px-6 py-3">Track</th>
                    <th className="px-4 sm:px-6 py-3">Status</th>
                    <th className="px-4 sm:px-6 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="text-sm divide-y divide-zinc-100 dark:divide-zinc-800/80">
                  <AnimatePresence>
                    {queue.map((item, idx) => (
                      <QueueItemCard key={item.id} item={item} index={idx} />
                    ))}
                  </AnimatePresence>
                </tbody>
              </table>
            </div>

            {isDone && zipBlob && (
              <div className="px-6 py-4 bg-[#F6F6F4] dark:bg-[#11151C] border-t border-zinc-200 dark:border-zinc-800 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <div className="flex items-center gap-4 text-xs text-zinc-600 dark:text-zinc-300 tabular-nums">
                  <span>
                    <strong className="font-semibold text-[#14181F] dark:text-white">{completedCount}</strong> MP3 files ready
                  </span>
                  <span className="text-zinc-300 dark:text-zinc-700" aria-hidden="true">·</span>
                  <span>ZIP Archive</span>
                </div>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="w-full sm:w-auto flex items-center justify-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-lg transition-colors whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  Download ZIP
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
