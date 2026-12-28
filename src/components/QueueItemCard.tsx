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
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, x: -10 }}
      className={`transition-colors ${isProcessing ? "bg-indigo-50/60" : "hover:bg-slate-50/50"}`}
    >
      <td className="px-4 sm:px-6 py-3.5">
        <div className="flex items-center gap-3">
          {typeof index === "number" && (
            <span className="text-xs font-semibold tabular-nums text-slate-400 w-6 shrink-0">
              {index + 1}
            </span>
          )}
          <div className="w-11 h-11 bg-slate-100 rounded-xl flex-shrink-0 flex items-center justify-center overflow-hidden border border-slate-200">
            {item.metadata?.thumbnail || item.videoId ? (
              <img
                src={item.metadata?.thumbnail || `https://img.youtube.com/vi/${item.videoId}/hqdefault.jpg`}
                alt=""
                className="w-full h-full object-cover"
              />
            ) : (
              <Music className="w-5 h-5 text-slate-400" />
            )}
          </div>
          <div className="flex flex-col min-w-0">
            <span className="font-semibold text-slate-900 truncate max-w-[180px] sm:max-w-[260px]" title={item.metadata?.title || item.originalUrl}>
              {item.metadata?.title || item.originalUrl}
            </span>
            <span className="text-[10px] text-slate-500 font-medium tracking-tight">
              {item.metadata?.author ? `${item.metadata.author} · ` : ""}ID: {item.videoId || "Unknown"}
            </span>
          </div>
        </div>
      </td>
      <td className="px-4 sm:px-6 py-3.5">
        {isProcessing && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2.5">
              <div className="w-28 h-2 bg-indigo-100 rounded-full overflow-hidden">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${item.progress}%` }}
                  className="h-full bg-indigo-600 transition-all duration-300 ease-out"
                />
              </div>
              <span className="text-xs text-indigo-600 font-bold tabular-nums min-w-[32px]">
                {Math.round(item.progress)}%
              </span>
            </div>
            <span className="text-[11px] text-indigo-700 font-medium flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-600 animate-pulse" />
              {statusLabel}
            </span>
          </div>
        )}
        {isComplete && (
          <div className="flex items-center gap-2">
            <div className="w-28 h-2 bg-emerald-100 rounded-full overflow-hidden">
              <div className="h-full bg-emerald-500 w-full"></div>
            </div>
            <span className="text-xs text-emerald-600 font-bold uppercase tracking-wider">Ready</span>
          </div>
        )}
        {isError && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-3">
              <div className="w-32 h-2 bg-red-100 rounded-full overflow-hidden">
                <div className="h-full bg-red-500 w-full"></div>
              </div>
              <span className="text-xs text-red-600 font-bold">Error</span>
            </div>
            {item.error && (
              <span className="text-[10px] text-red-400 font-medium truncate max-w-[150px] lg:max-w-[200px]" title={item.error}>
                {item.error}
              </span>
            )}
          </div>
        )}
        {item.status === "idle" && (
          <div className="flex items-center gap-3">
             <div className="w-32 h-2 bg-slate-100 rounded-full overflow-hidden">
              <div className="h-full bg-slate-400 w-0"></div>
            </div>
            <span className="text-xs text-slate-400 font-bold uppercase tracking-wider">Pending</span>
          </div>
        )}
      </td>
      <td className="px-6 py-4 text-right">
        <div className="flex items-center justify-end gap-2">
          {isComplete && (
            <AudioPreviewPlayer url={item.blobUrl || `/api/audio?url=${encodeURIComponent(item.originalUrl)}`} />
          )}
          {isComplete ? (
            <button 
              onClick={handleDownload} 
              className="p-2.5 bg-white border border-slate-200 text-indigo-600 rounded-xl hover:bg-slate-50 hover:border-indigo-200 transition-all shadow-sm active:scale-95" 
              title="Download"
            >
              <Download className="w-5 h-5" />
            </button>
          ) : (
            <div className="p-2.5 text-slate-300">
              <Download className="w-5 h-5" />
            </div>
          )}
        </div>
      </td>
    </motion.tr>
  );
}
