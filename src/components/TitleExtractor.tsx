import { useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Copy,
  Check,
  Loader2,
  Download,
  ExternalLink,
  Trash2,
  ListPlus,
  FileText,
  AlertCircle,
  Music,
  X,
} from "lucide-react";
import toast from "react-hot-toast";
import { getProxy, markProxyFailed } from "../lib/proxy";
import { getActiveUserAgent } from "../lib/userAgents";
import { escapeCsvCell, formatAsMp3Filename, safeCopyToClipboard, safeExternalHttpUrl, safeLocalStorageGet, triggerBlobDownload } from "../lib/utils";

type ItemSourceType =
  | "video"
  | "playlist"
  | "channel"
  | "soundcloud"
  | "audius"
  | "archive"
  | "direct"
  | "media"
  | "query";

interface ExtractedTitleItem {
  id: string;
  title: string;
  url: string;
  source: string;
  sourceType: ItemSourceType;
  trackId?: string;
  trackFile?: string;
  publishedText?: string;
  publishedTs?: number;
  sourceOrder?: number;
}

type DateSortOrder = "newest" | "oldest" | "original";

interface ExtractError {
  url: string;
  error: string;
}

interface AudioSearchHit {
  source: "audius" | "soundcloud" | "archive";
  id: string;
  title: string;
  artist: string;
  durationSec: number | null;
  pageUrl?: string;
  fileName?: string;
}

type AudioSourceOption = "auto" | "soundcloud" | "audius" | "archive" | "youtube" | "direct" | "media";

interface TitleExtractorProps {
  onSendToBatch: (urls: string[]) => void;
}

function classifyInputLine(raw: string): ItemSourceType | "invalid" {
  if (/^@[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(raw)) return "channel";

  const looksLikeUrl =
    /^https?:\/\//i.test(raw) ||
    /^[a-z0-9-]+(\.[a-z0-9-]+)+\//i.test(raw) ||
    /^(?:www\.|m\.|music\.)?(youtube\.com|youtu\.be|soundcloud\.com|audius\.co|archive\.org|bandcamp\.com|mixcloud\.com|dailymotion\.com|vimeo\.com|jamendo\.com)/i.test(raw);

  if (!looksLikeUrl) return "query";

  try {
    const parsed = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    const host = parsed.hostname.toLowerCase();
    if (/\.(mp3|m4a|aac|wav|ogg|opus|flac|webm)$/i.test(parsed.pathname)) return "direct";
    if (host === "soundcloud.com" || host.endsWith(".soundcloud.com") || host === "on.soundcloud.com") return "soundcloud";
    if (host === "audius.co" || host.endsWith(".audius.co")) return "audius";
    if (host === "archive.org" || host.endsWith(".archive.org")) return "archive";
    if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be") {
      if (parsed.pathname.startsWith("/playlist")) return "playlist";
      if (host === "youtu.be" || parsed.searchParams.has("v") || /\/(?:shorts|embed|live|v)\//.test(parsed.pathname)) {
        return parsed.searchParams.has("list") ? "playlist" : "video";
      }
      if (parsed.searchParams.has("list")) return "playlist";
      return "channel";
    }
    if (
      host.includes("bandcamp.com") ||
      host.includes("mixcloud.com") ||
      host.includes("dailymotion.com") ||
      host === "dai.ly" ||
      host.includes("vimeo.com") ||
      host.includes("jamendo.com")
    ) {
      return "media";
    }
    return "invalid";
  } catch {
    return "invalid";
  }
}

function formatDuration(sec: number | null): string {
  if (!sec || sec <= 0) return "";
  const mins = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${mins}:${rem.toString().padStart(2, "0")}`;
}

export function TitleExtractor({ onSendToBatch }: TitleExtractorProps) {
  const [inputText, setInputText] = useState("");
  const [isExtracting, setIsExtracting] = useState(false);
  const [items, setItems] = useState<ExtractedTitleItem[]>([]);
  const [extractErrors, setExtractErrors] = useState<ExtractError[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [filterText, setFilterText] = useState("");
  const [appendMp3, setAppendMp3] = useState(false);
  const [sourceMode, setSourceMode] = useState<AudioSourceOption>("auto");
  const [sortOrder, setSortOrder] = useState<DateSortOrder>("newest");

  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [isBulkFetching, setIsBulkFetching] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number; ok: number }>({
    done: 0,
    total: 0,
    ok: 0,
  });

  const [searchTarget, setSearchTarget] = useState<ExtractedTitleItem | null>(null);
  const [isSearchingSources, setIsSearchingSources] = useState(false);
  const [sourceHits, setSourceHits] = useState<AudioSearchHit[]>([]);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!searchTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSearchTarget(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [searchTarget]);

  const parsedInputStats = useMemo(() => {
    const lines = inputText
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const unique: string[] = Array.from(new Set<string>(lines));
    let youtube = 0;
    let soundcloud = 0;
    let audius = 0;
    let archive = 0;
    let direct = 0;
    let media = 0;
    let query = 0;
    let invalid = 0;
    for (const line of unique) {
      const kind = classifyInputLine(line);
      if (kind === "video" || kind === "playlist" || kind === "channel") youtube++;
      else if (kind === "soundcloud") soundcloud++;
      else if (kind === "audius") audius++;
      else if (kind === "archive") archive++;
      else if (kind === "direct") direct++;
      else if (kind === "media") media++;
      else if (kind === "query") query++;
      else invalid++;
    }
    const validCount = youtube + soundcloud + audius + archive + direct + media + query;
    return { unique, validCount, youtube, soundcloud, audius, archive, direct, media, query, invalid };
  }, [inputText]);

  const sortedItems = useMemo(() => {
    const copy = [...items];
    if (sortOrder === "newest") {
      copy.sort((a, b) => {
        const aTs = typeof a.publishedTs === "number" ? a.publishedTs : -1;
        const bTs = typeof b.publishedTs === "number" ? b.publishedTs : -1;
        if (aTs !== bTs) return bTs - aTs;
        return (a.sourceOrder ?? 0) - (b.sourceOrder ?? 0);
      });
    } else if (sortOrder === "oldest") {
      copy.sort((a, b) => {
        const aHas = typeof a.publishedTs === "number";
        const bHas = typeof b.publishedTs === "number";
        if (aHas && bHas && a.publishedTs !== b.publishedTs) return a.publishedTs! - b.publishedTs!;
        if (aHas !== bHas) return aHas ? -1 : 1;
        return (b.sourceOrder ?? 0) - (a.sourceOrder ?? 0);
      });
    } else {
      copy.sort((a, b) => (a.sourceOrder ?? 0) - (b.sourceOrder ?? 0));
    }
    return copy;
  }, [items, sortOrder]);

  const filteredItems = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return sortedItems;
    return sortedItems.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.source.toLowerCase().includes(q) ||
        (item.publishedText || "").toLowerCase().includes(q)
    );
  }, [sortedItems, filterText]);

  const formatDisplayTitle = (title: string) =>
    appendMp3 ? formatAsMp3Filename(title) : title;

  const copyText = async (text: string, id: string, successLabel: string) => {
    const ok = await safeCopyToClipboard(text);
    if (!ok) {
      toast.error("Clipboard copy is blocked by this browser context.");
      return;
    }
    setCopiedId(id);
    toast.success(successLabel);
    window.setTimeout(() => {
      setCopiedId((prev) => (prev === id ? null : prev));
    }, 1800);
  };

  const fetchMp3Blob = async (payload: {
    query?: string;
    url?: string;
    source?: AudioSourceOption;
    trackId?: string;
    trackFile?: string;
    fileName: string;
  }): Promise<{ blob: Blob; source: string; matchedTitle: string }> => {
    const ytCookies = safeLocalStorageGet("yt_cookies");
    const activeUA = getActiveUserAgent();
    const activeProxy = getProxy();

    const res = await fetch("/api/fetch-mp3", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: payload.query,
        url: payload.url,
        source: payload.source || sourceMode,
        trackId: payload.trackId,
        trackFile: payload.trackFile,
        fileName: payload.fileName,
        proxy: activeProxy || undefined,
        cookie: ytCookies || undefined,
        userAgent: activeUA || undefined,
      }),
    });

    if (res.headers.get("x-proxy-failed") === "true" && activeProxy) {
      markProxyFailed(activeProxy);
    }

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `Failed to fetch MP3 (HTTP ${res.status})`);
    }

    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || "Server returned an error instead of MP3.");
    }

    const blob = await res.blob();
    if (blob.size < 1024) {
      throw new Error("Fetched MP3 file was empty.");
    }

    const source = res.headers.get("x-audio-source") || payload.source || sourceMode;
    const rawTitle = res.headers.get("x-audio-title");
    let matchedTitle = payload.fileName;
    if (rawTitle) {
      try {
        matchedTitle = decodeURIComponent(rawTitle);
      } catch {}
    }

    return { blob, source, matchedTitle };
  };

  const resolveItemFetchSource = (item: ExtractedTitleItem): AudioSourceOption => {
    if (sourceMode !== "auto") return sourceMode;
    if (item.sourceType === "soundcloud") return "soundcloud";
    if (item.sourceType === "audius") return "audius";
    if (item.sourceType === "archive") return "archive";
    if (item.sourceType === "direct") return "direct";
    if (item.sourceType === "media") return "media";
    return "auto";
  };

  const resolveItemFetchUrl = (item: ExtractedTitleItem, targetSource: AudioSourceOption): string | undefined => {
    if (!item.url) return undefined;
    if (targetSource === "auto") return item.url;
    if (targetSource === "youtube" && (item.sourceType === "video" || item.sourceType === "playlist" || item.sourceType === "channel")) {
      return item.url;
    }
    if (targetSource === item.sourceType) return item.url;
    return undefined;
  };

  const handleDirectFetchMp3 = async (item: ExtractedTitleItem) => {
    setFetchingId(item.id);
    const toastId = `mp3-${item.id}`;
    toast.loading(`Fetching MP3 for "${item.title.slice(0, 40)}"...`, { id: toastId });
    try {
      const resolvedSource = resolveItemFetchSource(item);
      const { blob, source } = await fetchMp3Blob({
        query: item.title,
        url: resolveItemFetchUrl(item, resolvedSource),
        source: resolvedSource,
        trackId: resolvedSource === item.sourceType || resolvedSource === "auto" ? item.trackId : undefined,
        trackFile: resolvedSource === item.sourceType || resolvedSource === "auto" ? item.trackFile : undefined,
        fileName: item.title,
      });
      triggerBlobDownload(blob, formatAsMp3Filename(item.title));
      toast.success(`Downloaded MP3 via ${source}`, { id: toastId });
    } catch (err: any) {
      toast.error(err?.message || "No MP3 found for this title.", { id: toastId });
    } finally {
      setFetchingId(null);
    }
  };

  const handleOpenSourceFinder = async (item: ExtractedTitleItem) => {
    setSearchTarget(item);
    setSourceHits([]);
    setIsSearchingSources(true);
    try {
      const res = await fetch("/api/search-mp3", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: item.title }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Search failed.");
      }
      setSourceHits(Array.isArray(data.results) ? data.results : []);
    } catch (err: any) {
      toast.error(err?.message || "Could not search audio sources.");
    } finally {
      setIsSearchingSources(false);
    }
  };

  const handleDownloadSpecificHit = async (hit: AudioSearchHit) => {
    const key = `${hit.source}-${hit.id}`;
    setFetchingId(key);
    const toastId = `hit-${key}`;
    toast.loading(`Downloading MP3 from ${hit.source}...`, { id: toastId });
    try {
      const { blob } = await fetchMp3Blob({
        query: hit.title,
        url: hit.source === "soundcloud" ? hit.pageUrl : undefined,
        source: hit.source,
        trackId: hit.id,
        trackFile: hit.fileName,
        fileName: searchTarget?.title || hit.title,
      });
      triggerBlobDownload(blob, formatAsMp3Filename(searchTarget?.title || hit.title));
      toast.success(`MP3 downloaded from ${hit.source}`, { id: toastId });
    } catch (err: any) {
      toast.error(err?.message || `Download failed from ${hit.source}.`, { id: toastId });
    } finally {
      setFetchingId(null);
    }
  };

  const handleBulkFetchMp3Zip = async () => {
    if (targetItems.length === 0) return;
    setIsBulkFetching(true);
    setBulkProgress({ done: 0, total: targetItems.length, ok: 0 });
    const toastId = "bulk-mp3-zip";
    toast.loading(`Fetching MP3 files (0/${targetItems.length})...`, { id: toastId });

    const { default: JSZip } = await import("jszip");
    if (!isMountedRef.current) return;
    const zip = new JSZip();
    const usedNames = new Set<string>();
    let ok = 0;
    let done = 0;
    let cursor = 0;
    const concurrency = Math.min(2, targetItems.length);

    const worker = async () => {
      while (isMountedRef.current && cursor < targetItems.length) {
        const item = targetItems[cursor++];
        try {
          const resolvedSource = resolveItemFetchSource(item);
          const { blob } = await fetchMp3Blob({
            query: item.title,
            url: resolveItemFetchUrl(item, resolvedSource),
            source: resolvedSource,
            trackId: resolvedSource === item.sourceType || resolvedSource === "auto" ? item.trackId : undefined,
            trackFile: resolvedSource === item.sourceType || resolvedSource === "auto" ? item.trackFile : undefined,
            fileName: item.title,
          });
          const baseName = formatAsMp3Filename(item.title).replace(/\.mp3$/i, "");
          let fileName = `${baseName}.mp3`;
          let suffix = 2;
          while (usedNames.has(fileName)) {
            fileName = `${baseName}_${suffix++}.mp3`;
          }
          usedNames.add(fileName);
          zip.file(fileName, blob);
          ok++;
        } catch {
          // Continue with remaining titles
        } finally {
          done++;
          if (isMountedRef.current) {
            setBulkProgress({ done, total: targetItems.length, ok });
          }
          toast.loading(`Fetching MP3 files (${done}/${targetItems.length}, ${ok} ready)...`, { id: toastId });
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    if (ok > 0) {
      const zipBlob = await zip.generateAsync({ type: "blob" });
      triggerBlobDownload(zipBlob, `mp3-bundle-${Date.now()}.zip`);
      toast.success(`Downloaded ${ok} of ${targetItems.length} MP3 files as ZIP`, { id: toastId });
    } else {
      toast.error("No MP3 files could be fetched for the selected titles.", { id: toastId });
    }

    if (isMountedRef.current) {
      setIsBulkFetching(false);
    }
  };

  const handleExtract = async () => {
    if (parsedInputStats.validCount === 0) {
      toast.error("Paste at least one supported URL or song title.");
      return;
    }
    if (parsedInputStats.unique.length > 50) {
      toast("Processing the first 50 unique entries (50-line batch limit).");
    }

    setIsExtracting(true);
    setItems([]);
    setExtractErrors([]);
    setSelectedIds(new Set());

    try {
      const activeProxy = getProxy();
      const res = await fetch("/api/extract-titles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          urls: parsedInputStats.unique,
          proxy: activeProxy || undefined,
          sortOrder,
        }),
      });

      if (res.headers.get("x-proxy-failed") === "true" && activeProxy) {
        markProxyFailed(activeProxy);
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to extract titles.");
      }

      const extracted: ExtractedTitleItem[] = Array.isArray(data.items) ? data.items : [];
      const errors: ExtractError[] = Array.isArray(data.errors) ? data.errors : [];

      setItems(extracted);
      setExtractErrors(errors);
      setSelectedIds(new Set(extracted.map((i) => i.id)));

      if (extracted.length > 0) {
        toast.success(`Extracted ${extracted.length} title${extracted.length === 1 ? "" : "s"}`);
      } else {
        toast.error(errors[0]?.error || "No video titles could be extracted.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to extract titles.");
    } finally {
      setIsExtracting(false);
    }
  };

  const toggleSelectAll = () => {
    const visibleIds = filteredItems.map((i) => i.id);
    const allVisibleSelected =
      visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
    const next = new Set(selectedIds);
    if (allVisibleSelected) {
      visibleIds.forEach((id) => next.delete(id));
    } else {
      visibleIds.forEach((id) => next.add(id));
    }
    setSelectedIds(next);
  };

  const toggleSelect = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const selectedItems = sortedItems.filter((i) => selectedIds.has(i.id));
  const targetItems = selectedItems.length > 0 ? selectedItems : filteredItems;

  const handleCopyBulk = () => {
    if (targetItems.length === 0) return;
    const text = targetItems.map((i) => formatDisplayTitle(i.title)).join("\n");
    copyText(
      text,
      "bulk",
      `Copied ${targetItems.length} title${targetItems.length === 1 ? "" : "s"}${appendMp3 ? " as .mp3 names" : ""}`
    );
  };

  const handleExportTxt = () => {
    if (targetItems.length === 0) return;
    const content = targetItems.map((i) => formatDisplayTitle(i.title)).join("\n");
    triggerBlobDownload(new Blob([content], { type: "text/plain;charset=utf-8" }), `sounddock-titles-${Date.now()}.txt`);
    toast.success(`Exported ${targetItems.length} titles to .txt`);
  };

  const handleExportCsv = () => {
    if (targetItems.length === 0) return;
    const header = "Order,Title,Date,Source Type,Source,URL";
    const rows = targetItems.map((i, idx) =>
      [
        String(idx + 1),
        escapeCsvCell(formatDisplayTitle(i.title)),
        escapeCsvCell(i.publishedText || ""),
        escapeCsvCell(i.sourceType),
        escapeCsvCell(i.source),
        escapeCsvCell(i.url),
      ].join(",")
    );
    triggerBlobDownload(new Blob([[header, ...rows].join("\n")], { type: "text/csv;charset=utf-8" }), `sounddock-titles-${Date.now()}.csv`);
    toast.success(`Exported ${targetItems.length} titles to .csv`);
  };

  const handleSendToDownloader = () => {
    const ytUrls = targetItems
      .filter((i) => i.url && (i.sourceType === "video" || i.sourceType === "playlist" || i.sourceType === "channel"))
      .map((i) => i.url);
    if (ytUrls.length === 0) {
      toast.error("No YouTube URLs in the selection. Use Fetch MP3 for other sources or song titles.");
      return;
    }
    onSendToBatch(ytUrls);
    const skipped = targetItems.length - ytUrls.length;
    toast.success(
      `Sent ${ytUrls.length} YouTube item${ytUrls.length === 1 ? "" : "s"} to Batch Studio${skipped > 0 ? ` (${skipped} non-YouTube skipped)` : ""}`
    );
  };

  const allVisibleSelected =
    filteredItems.length > 0 && filteredItems.every((i) => selectedIds.has(i.id));

  return (
    <div className="flex flex-col w-full gap-6">
      {/* Header & Bulk URL Input */}
      <div className="bg-white dark:bg-[#151921] border border-zinc-200 dark:border-zinc-800 rounded-xl p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 mb-4">
          <div>
            <h1 className="font-display text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 flex items-center gap-2.5">
              <FileText className="w-5 h-5 text-[#E04F26]" />
              Title Fetcher &amp; Multi-Source Audio Lookup
            </h1>
            <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">
              Paste any mix of channels (up to 1,500 videos ordered by date), playlists, videos, SoundCloud, Audius, Internet Archive, Bandcamp, Mixcloud, Dailymotion, Vimeo, direct <code className="font-mono text-xs text-zinc-700 dark:text-zinc-300">.mp3</code> links, or plain song titles.
            </p>
          </div>
        </div>

        <textarea
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder={
            "Paste ANY mix of links or song titles (one per line):\nhttps://www.youtube.com/playlist?list=...\nhttps://soundcloud.com/artist/track\nhttps://audius.co/artist/track\nhttps://archive.org/details/item-id\nhttps://example.com/audio.mp3\nLofi chill study beats"
          }
          className="w-full h-36 px-4 py-3 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26] font-mono text-xs sm:text-sm resize-y text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500"
        />

        <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
            {parsedInputStats.unique.length === 0 ? (
              <span>Auto-detects YouTube, SoundCloud, Audius, Archive, Bandcamp, direct MP3 URLs, and song titles (up to 50 lines).</span>
            ) : (
              <span>
                <strong className="text-zinc-900 dark:text-zinc-100">{parsedInputStats.validCount}</strong> item{parsedInputStats.validCount === 1 ? "" : "s"} auto-detected
                {parsedInputStats.youtube > 0 ? ` · ${parsedInputStats.youtube} YouTube` : ""}
                {parsedInputStats.soundcloud > 0 ? ` · ${parsedInputStats.soundcloud} SoundCloud` : ""}
                {parsedInputStats.audius > 0 ? ` · ${parsedInputStats.audius} Audius` : ""}
                {parsedInputStats.archive > 0 ? ` · ${parsedInputStats.archive} Archive` : ""}
                {parsedInputStats.direct > 0 ? ` · ${parsedInputStats.direct} Direct MP3` : ""}
                {parsedInputStats.media > 0 ? ` · ${parsedInputStats.media} Media` : ""}
                {parsedInputStats.query > 0 ? ` · ${parsedInputStats.query} Title search` : ""}
                {parsedInputStats.invalid > 0 ? (
                  <span className="text-amber-600 dark:text-amber-400"> · {parsedInputStats.invalid} unsupported</span>
                ) : null}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {(inputText.trim() || items.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setInputText("");
                  setItems([]);
                  setExtractErrors([]);
                  setSelectedIds(new Set());
                  setFilterText("");
                }}
                disabled={isExtracting || isBulkFetching}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 rounded-lg text-xs font-semibold uppercase tracking-wider hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={handleExtract}
              disabled={isExtracting || parsedInputStats.validCount === 0}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#E04F26] text-white rounded-lg text-xs font-semibold uppercase tracking-wider hover:bg-[#C83F1A] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isExtracting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Extracting...
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  Extract Titles
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Partial Errors */}
      {extractErrors.length > 0 && (
        <div className="bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 rounded-xl p-4 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-900 dark:text-amber-200 space-y-1 min-w-0">
            <p className="font-semibold uppercase tracking-wider">
              {extractErrors.length} item{extractErrors.length === 1 ? "" : "s"} could not be extracted
            </p>
            <ul className="space-y-1 break-all">
              {extractErrors.map((err, idx) => (
                <li key={`${err.url}-${idx}`}>
                  <span className="font-mono text-[11px]">{err.url}</span> — {err.error}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Results Section */}
      {items.length > 0 && (
        <div className="bg-white dark:bg-[#151921] border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
          {/* Toolbar */}
          <div className="p-4 sm:p-5 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-[#0D1015]/50 flex flex-col gap-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 sm:flex-none sm:w-64">
                  <Search className="w-4 h-4 text-zinc-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                    placeholder="Filter extracted titles..."
                    className="w-full pl-9 pr-3 py-2 bg-white dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26]"
                  />
                </div>
                <select
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value as DateSortOrder)}
                  className="px-3 py-2 bg-white dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26]"
                  aria-label="Date order"
                >
                  <option value="newest">Date: Newest first</option>
                  <option value="oldest">Date: Oldest first</option>
                  <option value="original">Original order</option>
                </select>
                <select
                  value={sourceMode}
                  onChange={(e) => setSourceMode(e.target.value as AudioSourceOption)}
                  className="px-3 py-2 bg-white dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26]"
                  aria-label="MP3 source"
                >
                  <option value="auto">Auto (All Sources)</option>
                  <option value="soundcloud">SoundCloud</option>
                  <option value="audius">Audius</option>
                  <option value="archive">Internet Archive</option>
                  <option value="youtube">YouTube</option>
                </select>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={appendMp3}
                    onChange={(e) => setAppendMp3(e.target.checked)}
                    className="w-4 h-4 accent-[#E04F26] rounded border-zinc-300 dark:border-zinc-700"
                  />
                  Show as <code className="font-mono text-xs">.mp3</code>
                </label>
              </div>

              <div className="text-xs text-zinc-500 dark:text-zinc-400 font-medium tabular-nums">
                {isBulkFetching
                  ? `Fetching ${bulkProgress.done}/${bulkProgress.total} (${bulkProgress.ok} ready)`
                  : selectedItems.length > 0
                  ? `${selectedItems.length} of ${items.length} selected`
                  : `${filteredItems.length} title${filteredItems.length === 1 ? "" : "s"}`}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleBulkFetchMp3Zip}
                disabled={isBulkFetching || targetItems.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 text-white rounded-lg text-xs font-semibold hover:bg-emerald-700 transition-colors disabled:opacity-50"
              >
                {isBulkFetching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Music className="w-3.5 h-3.5" />}
                Fetch MP3s as ZIP ({targetItems.length})
              </button>
              <button
                type="button"
                onClick={handleCopyBulk}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#E04F26] text-white rounded-lg text-xs font-semibold hover:bg-[#C83F1A] transition-colors"
              >
                {copiedId === "bulk" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                Copy {selectedItems.length > 0 ? `Selected (${selectedItems.length})` : "All"}
              </button>
              <button
                type="button"
                onClick={handleExportTxt}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#151921] border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 rounded-lg text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                Export .TXT
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#151921] border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 rounded-lg text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                Export .CSV
              </button>
              <button
                type="button"
                onClick={handleSendToDownloader}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#151921] border border-[#E04F26]/30 dark:border-[#E04F26]/40 text-[#E04F26] rounded-lg text-xs font-semibold hover:bg-[#E04F26]/5 transition-colors"
              >
                <ListPlus className="w-3.5 h-3.5" />
                Send to Batch Studio
              </button>
            </div>
          </div>

          {/* Table */}
          <div className="overflow-x-auto w-full">
            <table className="w-full text-left border-collapse min-w-[760px]">
              <thead className="bg-zinc-50 dark:bg-[#0D1015]/60 border-b border-zinc-200 dark:border-zinc-800">
                <tr className="text-[11px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400 font-semibold">
                  <th className="px-4 py-3 w-10">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAll}
                      className="w-4 h-4 accent-[#E04F26] rounded border-zinc-300 dark:border-zinc-700 cursor-pointer"
                      aria-label="Select all visible titles"
                    />
                  </th>
                  <th className="px-3 py-3 w-12 font-mono">#</th>
                  <th className="px-4 py-3">Title</th>
                  <th className="px-4 py-3 w-36">Date</th>
                  <th className="px-4 py-3 w-36">Source</th>
                  <th className="px-4 py-3 text-right">Direct MP3 &amp; Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80 text-sm">
                {filteredItems.map((item, idx) => {
                  const displayTitle = formatDisplayTitle(item.title);
                  const isSelected = selectedIds.has(item.id);
                  const isBusy = fetchingId === item.id;
                  return (
                    <tr
                      key={item.id}
                      className={`hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40 transition-colors ${isSelected ? "bg-[#E04F26]/[0.04] dark:bg-[#E04F26]/[0.08]" : ""}`}
                    >
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelect(item.id)}
                          className="w-4 h-4 accent-[#E04F26] rounded border-zinc-300 dark:border-zinc-700 cursor-pointer"
                          aria-label={`Select ${item.title}`}
                        />
                      </td>
                      <td className="px-3 py-3 text-xs font-mono tabular-nums text-zinc-400 dark:text-zinc-500">
                        {idx + 1}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-start gap-2 min-w-0">
                          <span className="font-medium text-zinc-900 dark:text-zinc-100 break-words">{displayTitle}</span>
                          {(() => {
                            const safeHref = safeExternalHttpUrl(item.url);
                            return safeHref ? (
                              <a
                                href={safeHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-zinc-400 dark:text-zinc-500 hover:text-[#E04F26] shrink-0 mt-0.5"
                                title="Open source link"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            ) : null;
                          })()}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-zinc-500 dark:text-zinc-400 whitespace-nowrap tabular-nums">
                        {item.publishedText || "—"}
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-300 block">
                          {item.sourceType}
                        </span>
                        <span className="text-xs text-zinc-400 dark:text-zinc-500 truncate block max-w-[140px]" title={item.source}>
                          {item.source}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => handleDirectFetchMp3(item)}
                            disabled={isBusy || isBulkFetching}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-emerald-600 text-white rounded-md text-xs font-semibold hover:bg-emerald-700 transition-colors disabled:opacity-50"
                            title="Directly fetch and download MP3 from available sources"
                          >
                            {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                            Fetch MP3
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenSourceFinder(item)}
                            disabled={isBulkFetching}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-700 rounded-md text-xs font-semibold hover:border-[#E04F26]/50 hover:text-[#E04F26] transition-colors disabled:opacity-50"
                            title="Search and pick from SoundCloud, Audius, and Internet Archive"
                          >
                            <Search className="w-3.5 h-3.5" />
                            Sources
                          </button>
                          <button
                            type="button"
                            onClick={() => copyText(displayTitle, item.id, "Title copied")}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 rounded-md text-xs font-semibold hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
                            title="Copy title"
                          >
                            {copiedId === item.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            Copy
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filteredItems.length === 0 && (
              <div className="p-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
                No extracted titles match your filter.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Multi-Source Picker Modal */}
      {searchTarget && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSearchTarget(null);
          }}
        >
          <div className="bg-white dark:bg-[#151921] rounded-xl border border-zinc-200 dark:border-zinc-800 shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-display font-semibold text-zinc-900 dark:text-zinc-100 text-base">Choose MP3 Source</h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate mt-0.5">{searchTarget.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setSearchTarget(null)}
                className="p-1.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
                aria-label="Close source picker"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1">
              {isSearchingSources ? (
                <div className="py-10 flex flex-col items-center justify-center gap-2 text-zinc-500 dark:text-zinc-400 text-sm">
                  <Loader2 className="w-6 h-6 animate-spin text-[#E04F26]" />
                  Searching SoundCloud, Audius, and Internet Archive...
                </div>
              ) : sourceHits.length === 0 ? (
                <div className="py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
                  No direct matches found across SoundCloud, Audius, or Internet Archive.
                </div>
              ) : (
                <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {sourceHits.map((hit) => {
                    const key = `${hit.source}-${hit.id}`;
                    const busy = fetchingId === key;
                    return (
                      <div key={key} className="py-3 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">{hit.title}</div>
                          <div className="text-xs text-zinc-500 dark:text-zinc-400 flex items-center gap-2 mt-0.5 tabular-nums">
                            <span className="uppercase font-semibold tracking-wider text-[#E04F26]">
                              {hit.source}
                            </span>
                            <span className="truncate">{hit.artist}</span>
                            {hit.durationSec ? <span>· {formatDuration(hit.durationSec)}</span> : null}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDownloadSpecificHit(hit)}
                          disabled={busy}
                          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-semibold hover:bg-emerald-700 transition-colors disabled:opacity-50"
                        >
                          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                          Download MP3
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
