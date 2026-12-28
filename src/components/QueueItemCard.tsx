import React from "react";
import { Music, Download } from "lucide-react";
import toast from "react-hot-toast";
import { getProxy, markProxyFailed } from "../lib/proxy";
import { getActiveUserAgent } from "../lib/userAgents";
import { QueueItem } from "../types";
import { AudioPreviewPlayer } from "./AudioPreviewPlayer";
import { motion } from "motion/react";

interface QueueItemCardProps {
  key?: React.Key;
  item: QueueItem;
  index?: number;
}

export function QueueItemCard({ item, index }: QueueItemCardProps) {
  const isComplete = item.status === "completed";
  const isError = item.status === "error";
  const isProcessing = ["fetching_metadata", "converting", "tagging"].includes(item.status);
  const statusLabel =
    item.status === "fetching_metadata"
      ? "Fetching info..."
      : item.status === "converting"
        ? "Downloading & converting..."
        : item.status === "tagging"
          ? "Packaging MP3..."
          : "";

  const handleDownload = async () => {
    const fileName = `${(item.metadata?.title || "audio").replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").trim() || "audio"}.mp3`;

    if (item.blobUrl) {
      const a = document.createElement("a");
      a.href = item.blobUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      toast.success("Download started");
      return;
    }

    try {
      const ytCookies = localStorage.getItem("yt_cookies") || "";
      const activeUA = getActiveUserAgent();
      const ytProxy = getProxy();
      const res = await fetch("/api/audio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: item.originalUrl,
          proxy: ytProxy || undefined,
          cookie: ytCookies || undefined,
          userAgent: activeUA || undefined,
          title: item.metadata?.title || undefined,
          artist: item.metadata?.author || undefined,
          format: item.format || "mp3_best",
        }),
      });
      if (res.headers.get("x-proxy-failed") === "true" && ytProxy) {
        markProxyFailed(ytProxy);
      }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP error ${res.status}`);
      }

      const blob = await res.blob();
      if (blob.size < 1000) {
        throw new Error("Downloaded audio file is empty.");
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success("Download started");
    } catch (err: any) {
      console.warn("Download failed:", err?.message || err);
      toast.error(err?.message || "Failed to download file");
    }
  };

  return (
    <motion.tr
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, x: -8 }}
      className={`transition-colors ${
        isProcessing
          ? "bg-[#E04F26]/[0.06] dark:bg-[#E04F26]/10"
          : "hover:bg-zinc-50 dark:hover:bg-zinc-800/40"
      }`}
    >
      <td className="px-4 sm:px-6 py-3.5">
        <div className="flex items-center gap-3">
          {typeof index === "number" && (
            <span className="text-xs font-mono tabular-nums text-zinc-400 dark:text-zinc-500 w-6 shrink-0">
              {index + 1}
            </span>
          )}
          <div className="w-11 h-11 bg-zinc-100 dark:bg-zinc-800 rounded-lg flex-shrink-0 flex items-center justify-center overflow-hidden border border-zinc-200 dark:border-zinc-700">
            {item.metadata?.thumbnail || item.videoId ? (
              <img
                src={item.metadata?.thumbnail || `https://img.youtube.com/vi/${item.videoId}/hqdefault.jpg`}
                alt={item.metadata?.title || "Video thumbnail"}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <Music className="w-4 h-4 text-zinc-400" />
            )}
          </div>
          <div className="flex flex-col min-w-0">
            <span
              className="font-semibold text-[#14181F] dark:text-zinc-100 truncate max-w-[180px] sm:max-w-[260px]"
              title={item.metadata?.title || item.originalUrl}
            >
              {item.metadata?.title || item.originalUrl}
            </span>
            <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate max-w-[220px]">
              {item.metadata?.author ? `${item.metadata.author} · ` : ""}
              {item.videoId || "Track"}
            </span>
          </div>
        </div>
      </td>
      <td className="px-4 sm:px-6 py-3.5">
        {isProcessing && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2.5">
              <div className="w-28 h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${item.progress}%` }}
                  className="h-full bg-[#E04F26] transition-all duration-200 ease-out"
                />
              </div>
              <span className="text-xs font-mono text-[#E04F26] font-semibold tabular-nums min-w-[34px]">
                {Math.round(item.progress)}%
              </span>
            </div>
            <span className="text-xs text-zinc-600 dark:text-zinc-300 font-medium">
              {statusLabel}
            </span>
          </div>
        )}
        {isComplete && (
          <div className="flex items-center gap-2">
            <div className="w-24 h-1.5 bg-emerald-100 dark:bg-emerald-950 rounded-full overflow-hidden">
              <div className="h-full bg-emerald-600 dark:bg-emerald-500 w-full" />
            </div>
            <span className="text-xs text-emerald-700 dark:text-emerald-400 font-semibold">Ready</span>
          </div>
        )}
        {isError && (
          <div className="flex flex-col gap-0.5">
            <span className="text-xs text-red-600 dark:text-red-400 font-semibold">Failed</span>
            {item.error && (
              <span
                className="text-[11px] text-red-500 dark:text-red-400/90 truncate max-w-[160px] lg:max-w-[220px]"
                title={item.error}
              >
                {item.error}
              </span>
            )}
          </div>
        )}
        {item.status === "idle" && (
          <span className="text-xs text-zinc-400 dark:text-zinc-500 font-medium">Queued</span>
        )}
      </td>
      <td className="px-4 sm:px-6 py-3.5 text-right">
        <div className="flex items-center justify-end gap-2">
          {isComplete && (
            <AudioPreviewPlayer url={item.blobUrl || `/api/audio?url=${encodeURIComponent(item.originalUrl)}`} />
          )}
          {isComplete ? (
            <button
              type="button"
              onClick={handleDownload}
              className="p-2 bg-white dark:bg-[#1B202A] border border-zinc-200 dark:border-zinc-700 text-[#14181F] dark:text-zinc-100 rounded-lg hover:border-[#E04F26] hover:text-[#E04F26] transition-colors active:scale-95"
              title="Download MP3"
            >
              <Download className="w-4 h-4" />
            </button>
          ) : (
            <div className="p-2 text-zinc-300 dark:text-zinc-700">
              <Download className="w-4 h-4" />
            </div>
          )}
        </div>
      </td>
    </motion.tr>
  );
}
