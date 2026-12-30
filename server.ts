import express from "express";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import Parser from "rss-parser";
import nodeFetch from "node-fetch";
import { getRandomUserAgent } from "./src/lib/userAgents";
import {
  normalizeAudioFormat,
  normalizeProxyUrl,
  isValidProxyUrl,
  assertSafePublicProxyWithDns,
  createAgent,
  isSafePublicUrl,
  assertSafePublicUrlWithDns,
  isYouTubeHost,
  isSoundCloudHost,
  isDirectAudioPath,
  isSupportedMediaHost,
  normalizeYouTubeInputUrl,
  extractYouTubeVideoId,
  safeMp3FileName,
  decodeCookieHeader,
  resolveYtDlpBinary,
  ensureYtDlpBinary,
  terminateProcess,
  isProxyConnectionError,
  classifyDownloadError,
  classifyDownloadErrorDetails,
  getErrorPriority,
  streamHttpUrlAsMp3,
  downloadWithYtDlpAsMp3,
  downloadWithInnertubeAsMp3,
  downloadWithYtdlCoreAsMp3,
  type AudioQualityPreset,
  type ExtractorOptions,
} from "./server/audioPipeline";

const MAX_FLAT_JSON_BYTES = 16 * 1024 * 1024;

function sanitizeProxyParam(raw?: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed && isValidProxyUrl(trimmed) ? trimmed : undefined;
}

async function fetchWithProxyFallback(
  targetUrl: string,
  options: {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
    proxyUrl?: string;
    timeoutMs?: number;
    onProxyFailed?: () => void;
  }
) {
  const validProxy = sanitizeProxyParam(options.proxyUrl);
  const attempt = async (proxy?: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
    try {
      return await nodeFetch(targetUrl, {
        method: options.method || 'GET',
        body: options.body,
        headers: options.headers,
        agent: proxy ? createAgent(proxy) : undefined,
        signal: controller.signal,
      } as any);
    } finally {
      clearTimeout(timer);
    }
  };

  if (!validProxy) {
    return attempt(undefined);
  }

  try {
    return await attempt(undefined);
  } catch (directErr: any) {
    console.log(`[fetch] Direct failed for ${targetUrl} (${directErr?.message || directErr}), trying proxy...`);
    try {
      return await attempt(validProxy);
    } catch (proxyErr) {
      options.onProxyFailed?.();
      throw proxyErr;
    }
  }
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    next();
  });

  // Lightweight sliding-window rate limiter to protect server resources without blocking batch workflows
  const createRateLimiter = (windowMs: number, maxRequests: number) => {
    const hits = new Map<string, { count: number; resetAt: number }>();
    const cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [k, v] of hits.entries()) {
        if (v.resetAt <= now) hits.delete(k);
      }
    }, windowMs);
    if (typeof cleanupTimer.unref === "function") cleanupTimer.unref();

    return (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const ip = req.ip || req.socket.remoteAddress || "unknown";
      const now = Date.now();
      const rec = hits.get(ip);
      if (!rec || rec.resetAt <= now) {
        hits.set(ip, { count: 1, resetAt: now + windowMs });
        return next();
      }
      if (rec.count >= maxRequests) {
        res.setHeader("Retry-After", String(Math.ceil((rec.resetAt - now) / 1000)));
        return res.status(429).json({ error: "Too many requests. Please wait a moment and try again." });
      }
      rec.count++;
      return next();
    };
  };

  app.use("/api", createRateLimiter(60_000, 360));
  app.use("/api/contact", createRateLimiter(60_000, 15));
  app.use(express.json({ limit: '2mb' }));

  app.get("/api/test-proxy", async (req, res) => {
    try {
      const proxyUrl = req.query.url;
      if (!proxyUrl || typeof proxyUrl !== "string") {
        return res.status(400).json({ error: "Missing proxy URL" });
      }
      let normalizedProxy: string;
      try {
        normalizedProxy = await assertSafePublicProxyWithDns(proxyUrl);
      } catch {
        return res.status(400).json({ error: "Invalid or restricted proxy URL format" });
      }

      const fastMode = req.query.fast === '1' || req.query.fast === 'true';
      const agent = createAgent(proxyUrl);
      const connectivityController = new AbortController();
      const connectivityTimeout = setTimeout(() => connectivityController.abort(), 3500);

      const startTime = Date.now();
      let speed = 0;
      let country = "Unknown";
      let city = "Unknown";
      let isp = "Unknown";
      let query = "Unknown";

      try {
        // Step 1: Basic connectivity test to a very reliable endpoint
        const connectivityResponse = await nodeFetch("http://www.google.com", {
          agent,
          signal: connectivityController.signal,
          method: 'HEAD' // Fast check
        } as any);
        clearTimeout(connectivityTimeout);

        if (!connectivityResponse.ok) {
          return res.status(502).json({ error: "Proxy connection failed (target unreachable)." });
        }

        speed = Date.now() - startTime;

        // Step 2: Best-effort IP metadata lookup (skipped in fast bulk mode)
        if (!fastMode) {
          const metaController = new AbortController();
          const metaTimeout = setTimeout(() => metaController.abort(), 1500);
          try {
            const metaResponse = await nodeFetch("http://ip-api.com/json", {
              agent,
              signal: metaController.signal
            } as any);

            if (metaResponse.ok) {
              const data = await metaResponse.json();
              country = data.country || country;
              city = data.city || city;
              isp = data.isp || isp;
              query = data.query || query;
            }
          } catch {
            // Best-effort metadata lookup; ignore timeouts or blocked ip-api responses
          } finally {
            clearTimeout(metaTimeout);
          }
        }

        return res.json({
          status: "ok",
          speed,
          country,
          city,
          isp,
          query
        });
      } catch (error: any) {
        clearTimeout(connectivityTimeout);
        const isTimeout = error?.name === "AbortError" || String(error?.message || "").toLowerCase().includes("aborted");
        if (isTimeout) {
          console.log(`[test-proxy] Timed out for ${normalizedProxy}`);
          return res.status(504).json({ error: "Proxy connection timed out after 3.5 seconds." });
        }
        const rawMsg = error?.message || "Connection failed";
        const lowerMsg = rawMsg.toLowerCase();
        let friendlyMsg = `Proxy connection failed: ${rawMsg}`;
        if (lowerMsg.includes("rejected connection")) {
          friendlyMsg = "Proxy rejected the connection (it may be offline, full, or blocking this target).";
        } else if (lowerMsg.includes("econnrefused")) {
          friendlyMsg = "Proxy refused the connection (host/port offline).";
        } else if (lowerMsg.includes("enotfound")) {
          friendlyMsg = "Proxy hostname could not be resolved.";
        }
        return res.status(502).json({ error: friendlyMsg });
      }
    } catch (error: any) {
      console.log("[test-proxy] Unexpected error:", error?.message || error);
      res.status(500).json({ error: "Proxy test failed due to an unexpected network error." });
    }
  });

  // Proxy endpoint for YouTube oEmbed to avoid CORS
  app.get("/api/metadata", async (req, res) => {
    try {
      const url = req.query.url;
      const proxyHeader = req.headers['x-youtube-proxy'];
      
      if (!url || typeof url !== "string") {
        return res.status(400).json({ error: "Missing or invalid URL" });
      }

      const normalizedMetaUrl = normalizeYouTubeInputUrl(url);
      if (!normalizedMetaUrl) {
        return res.status(400).json({ error: "Not a YouTube URL" });
      }

      const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(normalizedMetaUrl.toString())}&format=json`;
      const fallbackVideoId = extractYouTubeVideoId(normalizedMetaUrl.toString()) || "";
      let response;
      try {
        response = await fetchWithProxyFallback(oembedUrl, {
          headers: {
            'User-Agent': getRandomUserAgent()
          },
          proxyUrl: proxyHeader && typeof proxyHeader === 'string' && isValidProxyUrl(proxyHeader) ? proxyHeader : undefined,
          timeoutMs: 8000,
        });
      } catch (fetchError) {
        console.error("Metadata fetch network error:", (fetchError as Error).message);
        return res.json({
          title: fallbackVideoId ? `YouTube Video ${fallbackVideoId}` : "Audio Track",
          author_name: "YouTube",
          thumbnail_url: fallbackVideoId ? `https://img.youtube.com/vi/${fallbackVideoId}/hqdefault.jpg` : ""
        });
      }

      if (!response.ok) {
        return res.json({
          title: fallbackVideoId ? `YouTube Video ${fallbackVideoId}` : "Audio Track",
          author_name: "YouTube",
          thumbnail_url: fallbackVideoId ? `https://img.youtube.com/vi/${fallbackVideoId}/hqdefault.jpg` : ""
        });
      }

      const data = await response.json();
      res.json(data);
    } catch (error) {
      console.error("Metadata fetch error:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  const parseYtInitialData = (html: string): any | null => {
    const rawJsonMatch =
      html.match(/var ytInitialData = ({.*?});/) ||
      html.match(/window\["ytInitialData"\]\s*=\s*(\{.+?\});/) ||
      html.match(/ytInitialData\s*=\s*(\{.+?\});\s*(?:<\/script>|var\s)/);

    if (rawJsonMatch) {
      try {
        return JSON.parse(rawJsonMatch[1]);
      } catch {}
    }

    const escapedMatch = html.match(/ytInitialData\s*=\s*'((?:\\.|[^'])+)'/);
    if (escapedMatch) {
      try {
        const decoded = escapedMatch[1]
          .replace(/\\x([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
          .replace(/\\'/g, "'")
          .replace(/\\\\/g, "\\");
        return JSON.parse(decoded);
      } catch {}
    }
    return null;
  };

  const fetchYouTubeHtml = async (
    fetchUrl: string,
    rawProxy?: string,
    onProxyFailed?: () => void
  ) => {
    const desktopUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
    const headers: Record<string, string> = {
      'User-Agent': desktopUA,
      'Accept-Language': 'en-US,en;q=0.9',
      'Cookie': 'CONSENT=YES+cb.20210328-17-p0.en+FX+667',
    };

    const directCtrl = new AbortController();
    const directTimer = setTimeout(() => directCtrl.abort(), 12000);
    try {
      return await nodeFetch(fetchUrl, {
        headers,
        signal: directCtrl.signal,
      } as any);
    } catch (directErr: any) {
      if (!rawProxy) throw directErr;
      console.log(`[yt-html] Direct failed (${directErr?.message || directErr}), trying proxy...`);
      const proxyCtrl = new AbortController();
      const proxyTimer = setTimeout(() => proxyCtrl.abort(), 5000);
      try {
        return await nodeFetch(fetchUrl, {
          headers,
          agent: createAgent(rawProxy),
          signal: proxyCtrl.signal,
        } as any);
      } catch (proxyErr) {
        if (onProxyFailed) onProxyFailed();
        throw proxyErr;
      } finally {
        clearTimeout(proxyTimer);
      }
    } finally {
      clearTimeout(directTimer);
    }
  };

  const decodeHtmlEntities = (str: string): string => {
    return str
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&#x([0-9A-Fa-f]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));
  };

  const parseRelativeDateToTs = (text?: string): number | undefined => {
    if (!text) return undefined;
    const raw = text.trim();
    if (!raw) return undefined;

    const directTs = Date.parse(raw);
    if (!Number.isNaN(directTs) && /\d{4}/.test(raw)) {
      return directTs;
    }

    const match = raw.match(/(\d+)\s*(second|sec|minute|min|hour|hr|day|week|wk|month|mo|year|yr)s?\s*ago/i);
    if (!match) return undefined;

    const amount = parseInt(match[1], 10);
    const unit = match[2].toLowerCase();
    const now = Date.now();
    const unitMs =
      unit.startsWith('sec') ? 1000
      : unit.startsWith('min') ? 60 * 1000
      : unit.startsWith('hour') || unit === 'hr' ? 60 * 60 * 1000
      : unit.startsWith('day') ? 24 * 60 * 60 * 1000
      : unit.startsWith('week') || unit === 'wk' ? 7 * 24 * 60 * 60 * 1000
      : unit.startsWith('month') || unit === 'mo' ? 30 * 24 * 60 * 60 * 1000
      : 365 * 24 * 60 * 60 * 1000;
    return now - amount * unitMs;
  };

  const extractDateFromLockup = (lockupViewModel: any): string => {
    const rows =
      lockupViewModel?.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows || [];
    for (const row of rows) {
      for (const part of row?.metadataParts || []) {
        const label = String(part?.accessibilityLabel || part?.text?.content || '').trim();
        if (!label || /\bviews?\b/i.test(label)) continue;
        if (/\b(ago|streamed|premiered|second|minute|hour|day|week|month|year)\b/i.test(label)) {
          return label.replace(/^(?:Streamed|Premiered)\s+/i, '').trim() || label;
        }
        if (/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}\b/i.test(label)) {
          return label;
        }
      }
    }
    return '';
  };

  const extractDateFromVideoInfo = (vr: any): string => {
    if (vr?.publishedTimeText?.simpleText) return String(vr.publishedTimeText.simpleText).trim();
    const runs = vr?.publishedTimeText?.runs;
    if (Array.isArray(runs) && runs.length > 0) {
      const joined = runs.map((r: any) => r?.text || '').join('').trim();
      if (joined) return joined;
    }
    const infoRuns = vr?.videoInfo?.runs;
    if (Array.isArray(infoRuns)) {
      for (const r of infoRuns) {
        const t = String(r?.text || '').trim();
        if (t && !/\bviews?\b/i.test(t) && /\b(ago|second|minute|hour|day|week|month|year)\b/i.test(t)) {
          return t;
        }
      }
    }
    return '';
  };

  type ExtractedVideoEntry = {
    id: string;
    title: string;
    url: string;
    publishedText?: string;
    publishedTs?: number;
  };

  const fetchYouTubeContinuations = async (opts: {
    html: string;
    initialContinuation: string | null;
    collectPage: (nextItems: any[]) => string | null;
    getCount: () => number;
    maxVideos: number;
    rawProxy?: string;
    onProxyFailed?: () => void;
  }) => {
    let continuation = opts.initialContinuation;
    const apiKey = (opts.html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || [])[1];
    const clientVersion = (opts.html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || "2.20261222.00.00";
    if (!continuation || !apiKey || opts.getCount() >= opts.maxVideos) return;

    const startedAt = Date.now();
    let pages = 1;
    while (continuation && pages < 50 && opts.getCount() < opts.maxVideos && Date.now() - startedAt < 25000) {
      try {
        const contRes = await fetchWithProxyFallback(
          `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "User-Agent": getRandomUserAgent(),
              "Accept-Language": "en-US,en;q=0.9",
            },
            body: JSON.stringify({
              context: {
                client: {
                  clientName: "WEB",
                  clientVersion,
                  hl: "en",
                  gl: "US",
                },
              },
              continuation,
            }),
            proxyUrl: opts.rawProxy,
            timeoutMs: 6000,
            onProxyFailed: opts.onProxyFailed,
          }
        );
        if (!contRes.ok) break;
        const contJson: any = await contRes.json();
        const actions = Array.isArray(contJson?.onResponseReceivedActions)
          ? contJson.onResponseReceivedActions
          : [];
        const nextItems =
          actions.find((a: any) => Array.isArray(a?.appendContinuationItemsAction?.continuationItems))
            ?.appendContinuationItemsAction?.continuationItems ||
          actions.find((a: any) => Array.isArray(a?.reloadContinuationItemsCommand?.continuationItems))
            ?.reloadContinuationItemsCommand?.continuationItems ||
          [];
        if (!Array.isArray(nextItems) || nextItems.length === 0) break;
        const prevCount = opts.getCount();
        continuation = opts.collectPage(nextItems);
        if (opts.getCount() === prevCount && !continuation) break;
        pages++;
      } catch {
        break;
      }
    }
  };

  const fetchYouTubeRssEntries = async (
    feedUrl: string,
    rawProxy?: string,
    onProxyFailed?: () => void
  ): Promise<{ title?: string; entries: ExtractedVideoEntry[] }> => {
    const rssRes = await fetchWithProxyFallback(feedUrl, {
      headers: { "User-Agent": getRandomUserAgent() },
      proxyUrl: rawProxy,
      timeoutMs: 6000,
      onProxyFailed,
    });
    if (!rssRes.ok) return { entries: [] };
    const xml = await rssRes.text();
    const parser = new Parser();
    const feed = await parser.parseString(xml);
    const entries: ExtractedVideoEntry[] = [];
    for (const entry of feed.items || []) {
      const link = entry.link || "";
      const idMatch =
        link.match(/v=([0-9A-Za-z_-]{11})/) ||
        (entry.id || "").match(/yt:video:([0-9A-Za-z_-]{11})/);
      if (!idMatch) continue;
      const iso = entry.isoDate || entry.pubDate || "";
      const ts = iso ? Date.parse(iso) : NaN;
      const formattedDate = !Number.isNaN(ts) ? new Date(ts).toISOString().slice(0, 10) : "";
      entries.push({
        id: idMatch[1],
        title: entry.title || `YouTube Video ${idMatch[1]}`,
        url: `https://youtube.com/watch?v=${idMatch[1]}`,
        publishedText: formattedDate || undefined,
        publishedTs: !Number.isNaN(ts) ? ts : undefined,
      });
    }
    return { title: feed.title, entries };
  };

  const runYtDlpFlatJson = async (
    targetOrSearch: string,
    opts: { rawProxy?: string; maxItems?: number; timeoutMs?: number } = {}
  ): Promise<any> => {
    if (/^https?:\/\//i.test(targetOrSearch)) {
      await assertSafePublicUrlWithDns(targetOrSearch);
    }
    const binary = resolveYtDlpBinary() || (await ensureYtDlpBinary());
    if (!binary) {
      throw new Error("Media extractor binary (yt-dlp) is missing on the server.");
    }
    const validProxy = sanitizeProxyParam(opts.rawProxy);
    if (validProxy) {
      await assertSafePublicProxyWithDns(validProxy);
    }
    const args = [
      targetOrSearch,
      "--dump-single-json",
      "--flat-playlist",
      "--no-warnings",
      "--quiet",
      "--no-cache-dir",
      "--socket-timeout", "10",
    ];
    if (typeof opts.maxItems === "number" && opts.maxItems > 0) {
      args.push("--playlist-end", String(opts.maxItems));
    }
    if (validProxy) {
      args.push("--proxy", normalizeProxyUrl(validProxy));
    }

    return await new Promise((resolve, reject) => {
      const proc = spawn(binary, args, { shell: false, stdio: ["ignore", "pipe", "pipe"] });
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let errOut = "";
      let truncated = false;
      const timer = setTimeout(() => {
        terminateProcess(proc);
        reject(new Error("Extraction timed out."));
      }, opts.timeoutMs ?? 20_000);

      proc.stdout?.on("data", (c: Buffer) => {
        if (truncated) return;
        if (totalBytes + c.length > MAX_FLAT_JSON_BYTES) {
          truncated = true;
          terminateProcess(proc);
          return;
        }
        chunks.push(c);
        totalBytes += c.length;
      });
      proc.stderr?.on("data", (c: Buffer) => {
        if (errOut.length < 4096) errOut += c.toString();
      });
      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.on("close", () => {
        clearTimeout(timer);
        if (truncated) {
          return reject(new Error("Extractor JSON output exceeded maximum size limit."));
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          reject(new Error(errOut.trim().split("\n")[0] || "Could not parse metadata from URL."));
        }
      });
    });
  };

  const extractChannelFromHtml = async (
    html: string,
    options?: { rawProxy?: string; maxVideos?: number; preferredTab?: string; onProxyFailed?: () => void }
  ): Promise<{ parsed: any; videos: ExtractedVideoEntry[] }> => {
    const parsed = parseYtInitialData(html);
    const videos: ExtractedVideoEntry[] = [];
    const seen = new Set<string>();
    const maxVideos = options?.maxVideos ?? 1500;

    const pushUnique = (entry: ExtractedVideoEntry) => {
      if (!entry.id || seen.has(entry.id) || videos.length >= maxVideos) return;
      seen.add(entry.id);
      videos.push(entry);
    };

    const collectItems = (arr: any[]): string | null => {
      let nextCont: string | null = null;
      for (const i of arr) {
        if (!i || typeof i !== 'object') continue;
        const vr = i.richItemRenderer?.content?.videoRenderer || i.videoRenderer;
        if (vr && vr.videoId) {
          const publishedText = extractDateFromVideoInfo(vr);
          const joinedTitle = Array.isArray(vr.title?.runs)
            ? vr.title.runs.map((r: any) => r?.text || "").join("").trim()
            : "";
          pushUnique({
            id: vr.videoId,
            title: joinedTitle || vr.title?.simpleText || "Unknown Title",
            url: `https://youtube.com/watch?v=${vr.videoId}`,
            publishedText: publishedText || undefined,
            publishedTs: parseRelativeDateToTs(publishedText),
          });
        }

        const lv = i.richItemRenderer?.content?.lockupViewModel || i.lockupViewModel;
        if (lv) {
          const videoId = lv.contentId;
          const cType = String(lv.contentType || '');
          const title = lv.metadata?.lockupMetadataViewModel?.title?.content;
          if (videoId && title && (!cType || cType === "LOCKUP_CONTENT_TYPE_VIDEO")) {
            const publishedText = extractDateFromLockup(lv);
            pushUnique({
              id: videoId,
              title,
              url: `https://youtube.com/watch?v=${videoId}`,
              publishedText: publishedText || undefined,
              publishedTs: parseRelativeDateToTs(publishedText),
            });
          }
        }

        const slv = i.richItemRenderer?.content?.shortsLockupViewModel || i.shortsLockupViewModel;
        if (slv) {
          const videoId =
            slv.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId ||
            (typeof slv.entityId === 'string' ? slv.entityId.replace(/^shorts-shelf-item-/, '') : '');
          const title =
            slv.overlayMetadata?.primaryText?.content ||
            slv.accessibilityText ||
            '';
          if (videoId && /^[0-9A-Za-z_-]{11}$/.test(videoId) && title) {
            pushUnique({
              id: videoId,
              title: String(title).trim(),
              url: `https://youtube.com/shorts/${videoId}`,
            });
          }
        }

        const reel = i.richItemRenderer?.content?.reelItemRenderer || i.reelItemRenderer;
        if (reel && reel.videoId) {
          const title = reel.headline?.simpleText || reel.headline?.runs?.[0]?.text || `Short ${reel.videoId}`;
          pushUnique({
            id: reel.videoId,
            title: String(title).trim(),
            url: `https://youtube.com/shorts/${reel.videoId}`,
          });
        }

        const token =
          i.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ||
          i.continuationItemRenderer?.button?.buttonRenderer?.command?.continuationCommand?.token;
        if (typeof token === 'string' && token) {
          nextCont = token;
        }
      }
      return nextCont;
    };

    if (parsed) {
      const tabs = parsed.contents?.twoColumnBrowseResultsRenderer?.tabs;
      const pref = (options?.preferredTab || 'videos').toLowerCase();
      const videosTab =
        tabs?.find((t: any) =>
          new RegExp(`/${pref}/?$`, 'i').test(t.tabRenderer?.endpoint?.commandMetadata?.webCommandMetadata?.url || '')
        ) ||
        tabs?.find((t: any) => String(t.tabRenderer?.title || '').toLowerCase() === pref) ||
        tabs?.find((t: any) => t.tabRenderer?.selected) ||
        tabs?.find((t: any) => t.tabRenderer?.title === 'Videos') ||
        tabs?.find((t: any) =>
          /\/videos\/?$/i.test(t.tabRenderer?.endpoint?.commandMetadata?.webCommandMetadata?.url || '')
        );
      const items = videosTab?.tabRenderer?.content?.richGridRenderer?.contents;

      if (Array.isArray(items) && items.length > 0) {
        const initialCont = collectItems(items);
        await fetchYouTubeContinuations({
          html,
          initialContinuation: initialCont,
          collectPage: collectItems,
          getCount: () => videos.length,
          maxVideos,
          rawProxy: options?.rawProxy,
          onProxyFailed: options?.onProxyFailed,
        });
      }
    }

    if (videos.length === 0) {
      const channelIdMatch =
        html.match(/"externalId":"(UC[0-9A-Za-z_-]{22})"/) ||
        html.match(/channel_id=(UC[0-9A-Za-z_-]{22})/) ||
        html.match(/"channelId":"(UC[0-9A-Za-z_-]{22})"/);
      if (channelIdMatch) {
        try {
          const { entries } = await fetchYouTubeRssEntries(
            `https://www.youtube.com/feeds/videos.xml?channel_id=${channelIdMatch[1]}`,
            options?.rawProxy,
            options?.onProxyFailed
          );
          for (const e of entries) pushUnique(e);
        } catch (rssErr) {
          console.warn("RSS fallback failed:", (rssErr as Error).message);
        }
      }
    }

    return { parsed, videos };
  };

  const extractPlaylistVideos = async (
    playlistId: string,
    rawProxy?: string,
    onProxyFailed?: () => void,
    maxVideos = 1500
  ): Promise<{ videos: ExtractedVideoEntry[]; playlistTitle?: string }> => {
    const videos: ExtractedVideoEntry[] = [];
    const seen = new Set<string>();
    let playlistTitle: string | undefined;

    const addVideo = (id: string, title: string, publishedText?: string, publishedTs?: number) => {
      if (!id || seen.has(id) || videos.length >= maxVideos) return;
      seen.add(id);
      videos.push({
        id,
        title: title.trim() || `YouTube Video ${id}`,
        url: `https://youtube.com/watch?v=${id}`,
        publishedText: publishedText || undefined,
        publishedTs: publishedTs ?? parseRelativeDateToTs(publishedText),
      });
    };

    const collectPlaylistNode = (root: any): string | null => {
      let nextCont: string | null = null;
      const stack: any[] = [root];
      while (stack.length > 0) {
        const node = stack.pop();
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) {
          for (let idx = node.length - 1; idx >= 0; idx--) {
            stack.push(node[idx]);
          }
          continue;
        }
        if (node.playlistVideoRenderer && node.playlistVideoRenderer.videoId) {
          const vr = node.playlistVideoRenderer;
          const joinedTitle = Array.isArray(vr.title?.runs)
            ? vr.title.runs.map((r: any) => r?.text || '').join('').trim()
            : '';
          const title = joinedTitle || vr.title?.simpleText || '';
          if (title) addVideo(vr.videoId, title, extractDateFromVideoInfo(vr));
          continue;
        }
        if (node.lockupViewModel && node.lockupViewModel.contentId) {
          const lv = node.lockupViewModel;
          const cType = String(lv.contentType || '');
          if (!cType || cType === 'LOCKUP_CONTENT_TYPE_VIDEO') {
            const title = lv.metadata?.lockupMetadataViewModel?.title?.content || '';
            if (title) addVideo(lv.contentId, title, extractDateFromLockup(lv));
          }
          continue;
        }
        if (node.continuationItemRenderer) {
          const token =
            node.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ||
            node.continuationItemRenderer?.button?.buttonRenderer?.command?.continuationCommand?.token;
          if (typeof token === 'string' && token) {
            nextCont = token;
          }
          continue;
        }
        for (const key of Object.keys(node)) {
          const val = node[key];
          if (val && typeof val === 'object') stack.push(val);
        }
      }
      return nextCont;
    };

    const playlistUrl = `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`;
    try {
      const response = await fetchYouTubeHtml(playlistUrl, rawProxy, onProxyFailed);
      if (response.ok) {
        const html = await response.text();
        const parsed = parseYtInitialData(html);
        if (parsed) {
          playlistTitle =
            parsed?.metadata?.playlistMetadataRenderer?.title ||
            parsed?.header?.playlistHeaderRenderer?.title?.simpleText ||
            parsed?.header?.pageHeaderRenderer?.pageTitle;

          const initialCont = collectPlaylistNode(parsed);
          await fetchYouTubeContinuations({
            html,
            initialContinuation: initialCont,
            collectPage: collectPlaylistNode,
            getCount: () => videos.length,
            maxVideos,
            rawProxy,
            onProxyFailed,
          });
        }
      }
    } catch (err) {
      console.log("[playlist-extract] HTML fetch failed, trying yt-dlp:", (err as Error).message);
    }

    // Fallback 1: yt-dlp --flat-playlist (handles YouTube Music, RD mixes, and layout changes)
    if (videos.length === 0) {
      try {
        const data = await runYtDlpFlatJson(playlistUrl, { rawProxy, maxItems: maxVideos, timeoutMs: 25_000 });
        playlistTitle = playlistTitle || (typeof data?.title === "string" ? data.title : undefined);
        if (Array.isArray(data?.entries)) {
          for (const e of data.entries) {
            const id = typeof e?.id === "string" && /^[0-9A-Za-z_-]{11}$/.test(e.id) ? e.id : "";
            const title = typeof e?.title === "string" ? e.title : "";
            if (id && title && title !== "[Deleted video]" && title !== "[Private video]") {
              addVideo(id, title);
            }
          }
        }
      } catch (ytDlpErr) {
        console.log("[playlist-extract] yt-dlp fallback failed:", (ytDlpErr as Error).message);
      }
    }

    // Fallback 2: RSS feed
    if (videos.length === 0) {
      try {
        const { title: feedTitle, entries } = await fetchYouTubeRssEntries(
          `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`,
          rawProxy,
          onProxyFailed
        );
        playlistTitle = playlistTitle || feedTitle;
        for (const e of entries) {
          addVideo(e.id, e.title, e.publishedText, e.publishedTs);
        }
      } catch (rssErr) {
        console.log("[playlist-extract] RSS fallback failed:", (rssErr as Error).message);
      }
    }

    return { videos, playlistTitle };
  };

  const extractSingleVideoTitle = async (
    videoId: string,
    rawProxy?: string
  ): Promise<{ id: string; title: string; url: string }> => {
    const watchUrl = `https://youtube.com/watch?v=${videoId}`;
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`;
    try {
      const res = await fetchWithProxyFallback(oembedUrl, {
        headers: { 'User-Agent': getRandomUserAgent() },
        proxyUrl: rawProxy,
        timeoutMs: 8000,
      });
      if (res.ok) {
        const data: any = await res.json();
        if (data?.title && typeof data.title === 'string') {
          return { id: videoId, title: data.title.trim(), url: watchUrl };
        }
      }
    } catch {}

    const htmlRes = await fetchYouTubeHtml(watchUrl, rawProxy);
    if (!htmlRes.ok) {
      throw new Error(`Video not found or unavailable (HTTP ${htmlRes.status})`);
    }
    const html = await htmlRes.text();
    const ogMatch = html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);
    if (ogMatch && ogMatch[1]) {
      return { id: videoId, title: decodeHtmlEntities(ogMatch[1]).trim(), url: watchUrl };
    }
    const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
    if (titleMatch && titleMatch[1]) {
      const cleaned = decodeHtmlEntities(titleMatch[1]).replace(/\s*-\s*YouTube\s*$/i, '').trim();
      if (cleaned) return { id: videoId, title: cleaned, url: watchUrl };
    }
    throw new Error("Could not extract title for this video");
  };

  const buildChannelFetchUrl = (parsedUrl: URL): { fetchUrl: string; preferredTab: string } => {
    const out = new URL(parsedUrl.toString());
    let cleanPath = out.pathname.replace(/\/+$/, '');
    const tabMatch = cleanPath.match(/\/(videos|shorts|streams|live|playlists|releases)$/i);
    if (tabMatch) {
      const tab = tabMatch[1].toLowerCase();
      return { fetchUrl: out.toString(), preferredTab: tab === 'live' ? 'streams' : tab };
    }
    cleanPath = cleanPath.replace(/\/(featured|community|about|store|channels|podcasts)$/i, '');
    out.pathname = `${cleanPath}/videos`;
    return { fetchUrl: out.toString(), preferredTab: 'videos' };
  };

  const extractChannelViaYtDlp = async (
    targetUrl: string,
    rawProxy?: string,
    maxVideos = 1500
  ): Promise<ExtractedVideoEntry[]> => {
    try {
      const data = await runYtDlpFlatJson(targetUrl, { rawProxy, maxItems: maxVideos, timeoutMs: 25_000 });
      const entries = Array.isArray(data?.entries) ? data.entries : [];
      const result: ExtractedVideoEntry[] = [];
      const seen = new Set<string>();
      for (const e of entries) {
        const id = typeof e?.id === 'string' && /^[0-9A-Za-z_-]{11}$/.test(e.id) ? e.id : '';
        const title = typeof e?.title === 'string' ? e.title.trim() : '';
        if (!id || seen.has(id) || !title || title === '[Deleted video]' || title === '[Private video]') continue;
        seen.add(id);
        const uploadDate = typeof e?.upload_date === 'string' && /^\d{8}$/.test(e.upload_date)
          ? `${e.upload_date.slice(0, 4)}-${e.upload_date.slice(4, 6)}-${e.upload_date.slice(6, 8)}`
          : undefined;
        result.push({
          id,
          title,
          url: targetUrl.includes('/shorts') ? `https://youtube.com/shorts/${id}` : `https://youtube.com/watch?v=${id}`,
          publishedText: uploadDate,
          publishedTs: uploadDate ? Date.parse(uploadDate) : undefined,
        });
      }
      return result;
    } catch {
      return [];
    }
  };

  app.get("/api/channel-videos", async (req, res) => {
    try {
      const url = req.query.url;
      const proxyHeader = req.headers['x-youtube-proxy'];

      if (!url || typeof url !== "string") {
        return res.status(400).json({ error: "Missing or invalid URL" });
      }

      const parsedUrl = normalizeYouTubeInputUrl(url);
      if (!parsedUrl) {
        return res.status(400).json({ error: "Please enter a valid YouTube link (channel, @handle, playlist, or video)" });
      }

      const rawProxyParam = sanitizeProxyParam(proxyHeader);
      let rawProxy: string | undefined;
      if (rawProxyParam) {
        try {
          rawProxy = await assertSafePublicProxyWithDns(rawProxyParam);
        } catch {
          rawProxy = undefined;
        }
      }
      const onProxyFailed = () => { res.setHeader("X-Proxy-Failed", "true"); };
      const listId = parsedUrl.searchParams.get('list');
      const videoId = extractYouTubeVideoId(parsedUrl.toString());

      // 1. Any YouTube playlist (playlist?list=..., music.youtube.com/playlist?list=..., watch?v=...&list=..., youtu.be/...?list=...)
      if (listId) {
        const { videos, playlistTitle } = await extractPlaylistVideos(listId, rawProxy, onProxyFailed);
        if (videos.length > 0) {
          return res.json({ videos, playlistTitle, sourceType: 'playlist' });
        }
        if (!videoId) {
          return res.status(404).json({ error: "No videos found in this playlist (it may be private, empty, or unavailable)." });
        }
      }

      // 2. Single YouTube video (watch?v=..., youtu.be/..., /shorts/..., /live/..., /embed/...)
      if (videoId) {
        try {
          const video = await extractSingleVideoTitle(videoId, rawProxy);
          return res.json({ videos: [video], sourceType: 'video' });
        } catch (singleErr: any) {
          const msg = singleErr?.message || "Video not found or unavailable";
          const statusCode = /unavailable|not found|404/i.test(msg) ? 404 : 502;
          return res.status(statusCode).json({ error: msg });
        }
      }

      // 3. Any YouTube channel URL (@handle, /channel/UC..., /c/..., /user/..., /shorts, /streams, /videos, /playlists)
      const { fetchUrl, preferredTab } = buildChannelFetchUrl(parsedUrl);
      let videos: ExtractedVideoEntry[] = [];
      let parsed: any = null;

      try {
        const response = await fetchYouTubeHtml(fetchUrl, rawProxy, onProxyFailed);
        if (response.ok) {
          const html = await response.text();
          const resData = await extractChannelFromHtml(html, {
            rawProxy,
            preferredTab,
            onProxyFailed,
          });
          parsed = resData.parsed;
          videos = resData.videos;
        }
      } catch {}

      if (videos.length === 0) {
        videos = await extractChannelViaYtDlp(fetchUrl, rawProxy);
      }

      if (videos.length === 0) {
        return res.status(parsed ? 404 : 502).json({ error: "No videos found for this YouTube link." });
      }

      res.json({ videos, sourceType: 'channel' });
    } catch (error) {
      console.error("Channel/playlist extract error:", error);
      res.status(500).json({ error: "Failed to extract videos" });
    }
  });

  const extractYtDlpEntries = async (
    targetUrl: string,
    rawProxy?: string
  ): Promise<Array<{ id: string; title: string; url: string }>> => {
    const parsed = await runYtDlpFlatJson(targetUrl, { rawProxy, maxItems: 50, timeoutMs: 15_000 });
    if (Array.isArray(parsed?.entries) && parsed.entries.length > 0) {
      return parsed.entries
        .filter((e: any) => e && (e.title || e.id))
        .map((e: any) => {
          const rawCandidate = String(e.url || e.webpage_url || targetUrl);
          const safeCandidate = isSafePublicUrl(rawCandidate)?.toString() || targetUrl;
          return {
            id: String(e.id || e.url || Math.random().toString(36).slice(2)),
            title: String(e.title || e.id || 'Audio Track').trim(),
            url: safeCandidate,
          };
        });
    }
    if (parsed?.title || parsed?.id) {
      const safePage = parsed.webpage_url ? (isSafePublicUrl(String(parsed.webpage_url))?.toString() || targetUrl) : targetUrl;
      return [{
        id: String(parsed.id || targetUrl),
        title: String(parsed.title || 'Audio Track').trim(),
        url: safePage,
      }];
    }
    throw new Error('No playable tracks found at this URL.');
  };

  app.post("/api/extract-titles", async (req, res) => {
    try {
      const rawUrls = Array.isArray(req.body?.urls) ? req.body.urls : [];
      const rawProxy = sanitizeProxyParam(req.body?.proxy);

      const cleanedInputs: string[] = Array.from(
        new Set<string>(
          rawUrls
            .filter((u: any): u is string => typeof u === 'string')
            .map((u: string) => u.trim())
            .filter(Boolean)
        )
      ).slice(0, 50);

      if (cleanedInputs.length === 0) {
        return res.status(400).json({ error: "Please provide at least one URL or song title." });
      }

      type ItemSourceType = 'video' | 'playlist' | 'channel' | 'soundcloud' | 'audius' | 'archive' | 'direct' | 'media' | 'query';
      const items: {
        id: string;
        title: string;
        url: string;
        source: string;
        sourceType: ItemSourceType;
        trackId?: string;
        trackFile?: string;
        publishedText?: string;
        publishedTs?: number;
        sourceOrder: number;
      }[] = [];
      const errors: { url: string; error: string }[] = [];
      const seenIds = new Set<string>();
      let proxyFailed = false;

      const pushItem = (
        v: {
          id: string;
          title: string;
          url: string;
          trackId?: string;
          trackFile?: string;
          publishedText?: string;
          publishedTs?: number;
        },
        source: string,
        sourceType: ItemSourceType
      ) => {
        const key = `${sourceType}:${v.id}`;
        if (!v.id || seenIds.has(key)) return;
        seenIds.add(key);
        items.push({ ...v, source, sourceType, sourceOrder: items.length });
      };

      const isBareHandle = (s: string): boolean => /^@[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(s);

      const looksLikeUrl = (s: string): boolean => {
        if (/^https?:\/\//i.test(s)) return true;
        if (isBareHandle(s)) return true;
        return /^[a-z0-9-]+(\.[a-z0-9-]+)+\//i.test(s) || /^(?:www\.|m\.|music\.)?(youtube\.com|youtu\.be|soundcloud\.com|audius\.co|archive\.org|bandcamp\.com|mixcloud\.com|dailymotion\.com|vimeo\.com|jamendo\.com)/i.test(s);
      };

      const processOne = async (input: string) => {
        // Plain song title / search query (not a URL or @handle)
        if (!looksLikeUrl(input)) {
          const cleanQuery = input.slice(0, 180);
          pushItem(
            { id: `q-${Buffer.from(cleanQuery).toString('base64url').slice(0, 24)}`, title: cleanQuery, url: '' },
            'Title Search',
            'query'
          );
          return;
        }

        const normalizedInput = isBareHandle(input) ? `https://www.youtube.com/${input}` : input;
        const parsedUrl = isSafePublicUrl(normalizedInput);
        if (!parsedUrl) {
          errors.push({ url: input, error: "Invalid or unsupported URL" });
          return;
        }

        const host = parsedUrl.hostname.toLowerCase();
        const normalizedUrl = parsedUrl.toString();

        try {
          // 1. Direct audio file URL (.mp3, .m4a, .wav, .ogg, .flac, etc.)
          if (isDirectAudioPath(parsedUrl.pathname)) {
            const rawFile = decodeURIComponent(parsedUrl.pathname.split('/').pop() || 'audio.mp3');
            const title = rawFile.replace(/\.(mp3|m4a|aac|wav|ogg|opus|flac|webm)$/i, '').replace(/[_-]+/g, ' ').trim() || 'Audio File';
            pushItem({ id: normalizedUrl, title, url: normalizedUrl }, host, 'direct');
            return;
          }

          // 2. SoundCloud track or set/playlist
          if (isSoundCloudHost(host)) {
            const entries = await extractYtDlpEntries(normalizedUrl, rawProxy);
            const label = entries.length > 1 ? 'SoundCloud Playlist' : 'SoundCloud';
            for (const e of entries) {
              pushItem({ id: e.id, title: e.title, url: e.url }, label, 'soundcloud');
            }
            return;
          }

          // 3. Audius track URL
          if (host === 'audius.co' || host.endsWith('.audius.co')) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 8000);
            try {
              const r = await nodeFetch(`https://api.audius.co/v1/tracks/resolve?url=${encodeURIComponent(normalizedUrl)}`, { signal: ctrl.signal } as any);
              if (!r.ok) {
                errors.push({ url: input, error: 'Audius track not found or unavailable.' });
                return;
              }
              const data: any = await r.json();
              const t = data?.data;
              if (t && t.id && t.title) {
                pushItem(
                  { id: String(t.id), title: String(t.title).trim(), url: normalizedUrl, trackId: String(t.id) },
                  typeof t.user?.name === 'string' ? t.user.name : 'Audius',
                  'audius'
                );
                return;
              }
              errors.push({ url: input, error: 'Could not resolve Audius track.' });
              return;
            } finally {
              clearTimeout(timer);
            }
          }

          // 4. Internet Archive item URL (archive.org/details/<id>)
          if (host === 'archive.org' || host.endsWith('.archive.org')) {
            const detailMatch = parsedUrl.pathname.match(/\/(?:details|download)\/([A-Za-z0-9._-]+)/);
            if (!detailMatch) {
              errors.push({ url: input, error: 'Use an Internet Archive item URL (archive.org/details/...).' });
              return;
            }
            const identifier = detailMatch[1];
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 8000);
            try {
              const metaRes = await nodeFetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, { signal: ctrl.signal } as any);
              if (!metaRes.ok) {
                errors.push({ url: input, error: 'Internet Archive item not found.' });
                return;
              }
              const meta: any = await metaRes.json();
              const files = Array.isArray(meta?.files) ? meta.files : [];
              const mp3s = files.filter((f: any) => f && typeof f.name === 'string' && f.name.toLowerCase().endsWith('.mp3'));
              if (mp3s.length === 0) {
                errors.push({ url: input, error: 'No MP3 files found in this Internet Archive item.' });
                return;
              }
              const itemTitle = typeof meta?.metadata?.title === 'string' ? meta.metadata.title : identifier;
              for (const f of mp3s.slice(0, 50)) {
                const trackTitle = (typeof f.title === 'string' && f.title.trim())
                  ? f.title.trim()
                  : f.name.replace(/\.mp3$/i, '').replace(/[_-]+/g, ' ').trim();
                const safePath = String(f.name).split('/').map(encodeURIComponent).join('/');
                pushItem(
                  {
                    id: `${identifier}:${f.name}`,
                    title: trackTitle,
                    url: `https://archive.org/download/${encodeURIComponent(identifier)}/${safePath}`,
                    trackId: identifier,
                    trackFile: String(f.name),
                  },
                  itemTitle,
                  'archive'
                );
              }
              return;
            } finally {
              clearTimeout(timer);
            }
          }

          // 5. YouTube (video, playlist, or channel)
          if (isYouTubeHost(host)) {
            const listId = parsedUrl.searchParams.get('list');
            const videoId = extractYouTubeVideoId(normalizedUrl);
            const isPlaylistPath = parsedUrl.pathname.startsWith('/playlist');

            if (listId && (isPlaylistPath || !videoId)) {
              const { videos, playlistTitle } = await extractPlaylistVideos(listId, rawProxy, () => {
                proxyFailed = true;
              });
              if (videos.length === 0) {
                errors.push({ url: input, error: "No videos found in this playlist (it may be private or empty)." });
                return;
              }
              const label = playlistTitle ? playlistTitle.trim() : `Playlist (${listId})`;
              for (const v of videos) pushItem(v, label, 'playlist');
              return;
            }

            if (videoId) {
              if (listId) {
                const { videos, playlistTitle } = await extractPlaylistVideos(listId, rawProxy, () => {
                  proxyFailed = true;
                });
                const label = playlistTitle ? playlistTitle.trim() : `Playlist (${listId})`;
                for (const v of videos) pushItem(v, label, 'playlist');
                if (!videos.some((v) => v.id === videoId)) {
                  const video = await extractSingleVideoTitle(videoId, rawProxy);
                  pushItem(video, "YouTube Video", 'video');
                }
              } else {
                const video = await extractSingleVideoTitle(videoId, rawProxy);
                pushItem(video, "YouTube Video", 'video');
              }
              return;
            }

            const { fetchUrl, preferredTab } = buildChannelFetchUrl(parsedUrl);
            let videos: ExtractedVideoEntry[] = [];
            try {
              const response = await fetchYouTubeHtml(fetchUrl, rawProxy, () => {
                proxyFailed = true;
              });
              if (response.ok) {
                const html = await response.text();
                const resData = await extractChannelFromHtml(html, {
                  rawProxy,
                  maxVideos: 1500,
                  preferredTab,
                  onProxyFailed: () => {
                    proxyFailed = true;
                  },
                });
                videos = resData.videos;
              }
            } catch {}
            if (videos.length === 0) {
              videos = await extractChannelViaYtDlp(fetchUrl, rawProxy, 1500);
            }
            if (videos.length === 0) {
              errors.push({ url: input, error: "No videos found on this channel." });
              return;
            }
            const channelLabel = parsedUrl.pathname.replace(/^\/+|\/videos$/g, '') || "YouTube Channel";
            for (const v of videos) pushItem(v, channelLabel, 'channel');
            return;
          }

          // 6. Other supported media platforms (Bandcamp, Mixcloud, Dailymotion, Vimeo, etc.) via yt-dlp
          if (isSupportedMediaHost(host)) {
            const entries = await extractYtDlpEntries(normalizedUrl, rawProxy);
            for (const e of entries) {
              pushItem({ id: e.id, title: e.title, url: e.url }, host, 'media');
            }
            return;
          }

          errors.push({ url: input, error: "Unsupported domain. Paste YouTube, SoundCloud, Audius, Internet Archive, Bandcamp, Mixcloud, Dailymotion, Vimeo, a direct MP3 URL, or a song title." });
        } catch (err: any) {
          errors.push({ url: input, error: err?.message || "Failed to extract titles." });
        }
      };

      let cursor = 0;
      const concurrency = Math.min(4, cleanedInputs.length);
      const runWorker = async () => {
        while (cursor < cleanedInputs.length) {
          const u = cleanedInputs[cursor++];
          await processOne(u);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => runWorker()));

      const sortOrder = typeof req.body?.sortOrder === 'string' ? req.body.sortOrder.toLowerCase() : 'newest';
      if (sortOrder === 'newest') {
        items.sort((a, b) => {
          const aTs = a.publishedTs ?? -1;
          const bTs = b.publishedTs ?? -1;
          if (aTs !== bTs) return bTs - aTs;
          return a.sourceOrder - b.sourceOrder;
        });
      } else if (sortOrder === 'oldest') {
        items.sort((a, b) => {
          const aHas = typeof a.publishedTs === 'number';
          const bHas = typeof b.publishedTs === 'number';
          if (aHas && bHas && a.publishedTs !== b.publishedTs) return a.publishedTs! - b.publishedTs!;
          if (aHas !== bHas) return aHas ? -1 : 1;
          return b.sourceOrder - a.sourceOrder;
        });
      }

      if (proxyFailed) {
        res.setHeader("X-Proxy-Failed", "true");
      }

      res.json({ items, errors });
    } catch (error) {
      console.error("Extract titles error:", error);
      res.status(500).json({ error: "Failed to extract titles." });
    }
  });

  const handleAudioRequest = async (
    _req: express.Request,
    res: express.Response,
    params: {
      url?: string;
      proxy?: string;
      cookie?: string;
      userAgent?: string;
      useAlt?: boolean;
      title?: string;
      artist?: string;
      format?: unknown;
    }
  ) => {
    try {
      const rawUrl = typeof params.url === "string" ? params.url.trim() : "";
      const proxyHeader = typeof params.proxy === "string" ? params.proxy.trim() : "";
      const cookieHeader = typeof params.cookie === "string" ? params.cookie.trim() : "";
      const uaHeader = typeof params.userAgent === "string" ? params.userAgent.trim() : "";
      const useAlt = Boolean(params.useAlt);
      const format: AudioQualityPreset = normalizeAudioFormat(params.format);
      const cleanTitle = typeof params.title === "string" ? params.title.trim() : undefined;
      const cleanArtist = typeof params.artist === "string" ? params.artist.trim() : undefined;

      if (!rawUrl) {
        return res.status(400).json({ error: "Missing or invalid URL", code: "INVALID_URL" });
      }

      let safeUrl: URL;
      try {
        safeUrl = await assertSafePublicUrlWithDns(rawUrl);
      } catch {
        return res.status(400).json({ error: "Invalid or restricted URL.", code: "INVALID_URL" });
      }

      if (proxyHeader) {
        try {
          await assertSafePublicProxyWithDns(proxyHeader);
        } catch {
          return res.status(400).json({ error: "Invalid proxy URL format.", code: "INVALID_PROXY" });
        }
      }

      const url = safeUrl.toString();
      const host = safeUrl.hostname.toLowerCase();
      const isYouTube = isYouTubeHost(host);
      const videoId = isYouTube ? extractYouTubeVideoId(url) : null;

      const baseOpts: ExtractorOptions = {
        proxy: proxyHeader || undefined,
        cookie: cookieHeader || undefined,
        userAgent: uaHeader || getRandomUserAgent(),
        format,
        title: cleanTitle && !/^YouTube Video /i.test(cleanTitle) ? cleanTitle : undefined,
        artist: cleanArtist || undefined,
        fileName: cleanTitle || videoId || "audio",
      };

      // Non-YouTube direct audio file
      if (!isYouTube && isDirectAudioPath(safeUrl.pathname)) {
        await streamHttpUrlAsMp3(url, res, {
          source: "direct",
          title: baseOpts.title || safeMp3FileName(safeUrl.pathname.split("/").pop() || "audio").replace(/\.mp3$/i, ""),
          artist: baseOpts.artist,
          fileName: baseOpts.fileName || "audio",
          format,
          agent: baseOpts.proxy ? createAgent(baseOpts.proxy) : undefined,
        });
        return;
      }

      // Non-YouTube supported media platforms (SoundCloud, Bandcamp, Mixcloud, etc.)
      if (!isYouTube) {
        const sourceLabel = host.includes("soundcloud.com") ? "soundcloud" : "media";
        await downloadWithYtDlpAsMp3(url, res, { ...baseOpts, sourceLabel });
        return;
      }

      // YouTube multi-strategy pipeline
      const buildStrategies = (runOpts: ExtractorOptions): Array<{ name: string; run: () => Promise<void> }> => {
        if (useAlt) {
          return [
            ...(videoId ? [{ name: "Innertube", run: () => downloadWithInnertubeAsMp3(videoId, res, runOpts) }] : []),
            { name: "ytdl-core", run: () => downloadWithYtdlCoreAsMp3(url, res, runOpts) },
            { name: "yt-dlp", run: () => downloadWithYtDlpAsMp3(url, res, runOpts) },
          ];
        }
        return [
          { name: "yt-dlp", run: () => downloadWithYtDlpAsMp3(url, res, runOpts) },
          ...(videoId ? [{ name: "Innertube", run: () => downloadWithInnertubeAsMp3(videoId, res, runOpts) }] : []),
          { name: "ytdl-core", run: () => downloadWithYtdlCoreAsMp3(url, res, runOpts) },
        ];
      };

      const runStrategies = async (runOpts: ExtractorOptions) => {
        let bestErr = "Failed to download audio.";
        let bestPriority = -1;
        let sawProxyError = false;

        for (const strategy of buildStrategies(runOpts)) {
          if (res.headersSent || res.destroyed) return { done: true, lastErr: bestErr, sawProxyError };
          try {
            await strategy.run();
            return { done: true, lastErr: "", sawProxyError };
          } catch (err: any) {
            const msg = err?.message || "Failed to download audio.";
            if (isProxyConnectionError(msg)) sawProxyError = true;
            const priority = getErrorPriority(msg);
            if (priority >= bestPriority) {
              bestErr = msg;
              bestPriority = priority;
            }
            console.log(`[${strategy.name}] skipped:`, classifyDownloadError(msg, Boolean(runOpts.proxy)));
            if (res.headersSent || res.destroyed) {
              if (!res.writableEnded) res.end();
              return { done: true, lastErr: bestErr, sawProxyError };
            }
            if (runOpts.proxy && sawProxyError) {
              break;
            }
          }
        }
        return { done: false, lastErr: bestErr, sawProxyError };
      };

      let result = await runStrategies(baseOpts);
      if (result.done) return;

      let finalUsedProxy = Boolean(baseOpts.proxy);
      if (baseOpts.proxy && result.sawProxyError && !res.headersSent && !res.destroyed) {
        res.setHeader("X-Proxy-Failed", "true");
        console.log(`[audio] Proxy ${normalizeProxyUrl(baseOpts.proxy)} failed, retrying directly...`);
        finalUsedProxy = false;
        result = await runStrategies({ ...baseOpts, proxy: undefined });
        if (result.done) return;
      }

      // Strict title-matched fallback across SoundCloud and Audius when YouTube blocks this video
      if (videoId && !res.headersSent && !res.destroyed) {
        try {
          const ytTitle = baseOpts.title
            ? baseOpts.title
            : ((await extractSingleVideoTitle(videoId, finalUsedProxy ? baseOpts.proxy : undefined))?.title || "").trim();

          const STOP_WORDS = new Set([
            "official", "video", "audio", "lyrics", "lyric", "hd", "4k", "mv", "music",
            "remaster", "remastered", "cover", "by", "ft", "feat", "the", "and", "yt",
            "originally", "groupe", "full", "live", "version", "visualizer", "shorts",
          ]);
          const tokenize = (s: string) =>
            s
              .toLowerCase()
              .replace(/#\S+/g, " ")
              .replace(/[^\p{L}\p{N}\s]+/gu, " ")
              .split(/\s+/)
              .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));

          const fullTokens = new Set(tokenize(ytTitle));
          const coreSegment =
            ytTitle
              .replace(/#\S+/g, " ")
              .replace(/\([^)]*\)/g, " ")
              .replace(/\[[^\]]*\]/g, " ")
              .split(/[|–—]|\s+-\s+/)[0]?.trim() || "";
          const coreTokens = new Set(tokenize(coreSegment));

          const isStrongMatch = (candidateTitle: string, candidateArtist = "") => {
            const candTokens = new Set(tokenize(`${candidateTitle} ${candidateArtist}`));
            if (candTokens.size === 0) return false;
            if (fullTokens.size > 0) {
              let sharedFull = 0;
              for (const tok of fullTokens) if (candTokens.has(tok)) sharedFull++;
              if ((sharedFull >= 2 && sharedFull / fullTokens.size >= 0.5) || (fullTokens.size === 1 && sharedFull === 1)) {
                return true;
              }
            }
            if (coreTokens.size >= 2) {
              let sharedCore = 0;
              for (const tok of coreTokens) if (candTokens.has(tok)) sharedCore++;
              if (sharedCore === coreTokens.size || (sharedCore >= 2 && sharedCore / coreTokens.size >= 0.75)) {
                return true;
              }
            }
            return false;
          };

          if (ytTitle && (fullTokens.size > 0 || coreTokens.size > 0)) {
            const queries = cleanAudioSearchQueries(ytTitle);
            for (const q of queries) {
              if (res.headersSent || res.destroyed) return;
              const scHits = await searchSoundCloudTracks(q, 5);
              for (const hit of scHits) {
                if (!hit.pageUrl || !isStrongMatch(hit.title, hit.artist)) continue;
                try {
                  await downloadWithYtDlpAsMp3(hit.pageUrl, res, {
                    ...baseOpts,
                    proxy: finalUsedProxy ? baseOpts.proxy : undefined,
                    title: hit.title,
                    artist: hit.artist,
                    fileName: ytTitle,
                    sourceLabel: "soundcloud",
                  });
                  return;
                } catch {}
              }
            }
            for (const q of queries) {
              if (res.headersSent || res.destroyed) return;
              const auHits = await searchAudiusTracks(q, 5);
              for (const hit of auHits) {
                if (!isStrongMatch(hit.title, hit.artist)) continue;
                try {
                  await streamHttpUrlAsMp3(`https://api.audius.co/v1/tracks/${hit.id}/stream`, res, {
                    source: "audius",
                    title: hit.title,
                    artist: hit.artist,
                    fileName: ytTitle,
                    format,
                  });
                  return;
                } catch {}
              }
            }
          }
        } catch {}
      }

      if (!res.headersSent) {
        const classified = classifyDownloadErrorDetails(result.lastErr, finalUsedProxy);
        res.status(classified.status).json({ error: classified.message, code: classified.code });
      } else if (!res.writableEnded) {
        res.end();
      }
    } catch (error) {
      console.error("Audio fetch error:", error);
      if (!res.headersSent) {
        const classified = classifyDownloadErrorDetails((error as Error).message, false);
        res.status(classified.status).json({ error: classified.message, code: classified.code });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };

  app.get("/api/audio", async (req, res) => {
    const rawCookieHeader = typeof req.headers["x-youtube-cookie"] === "string" ? req.headers["x-youtube-cookie"] : "";
    const cookieEncoding = typeof req.headers["x-youtube-cookie-encoding"] === "string" ? req.headers["x-youtube-cookie-encoding"].trim() : undefined;
    await handleAudioRequest(req, res, {
      url: typeof req.query.url === "string" ? req.query.url : undefined,
      format: typeof req.query.format === "string" ? req.query.format : undefined,
      proxy: typeof req.headers["x-youtube-proxy"] === "string" ? req.headers["x-youtube-proxy"] : undefined,
      cookie: decodeCookieHeader(rawCookieHeader, cookieEncoding),
      userAgent: typeof req.headers["x-youtube-user-agent"] === "string" ? req.headers["x-youtube-user-agent"] : undefined,
      useAlt: req.headers["x-use-alternative-method"] === "true",
    });
  });

  app.post("/api/audio", async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    await handleAudioRequest(req, res, {
      url: typeof body.url === "string" ? body.url : (typeof req.query.url === "string" ? req.query.url : undefined),
      proxy: typeof body.proxy === "string" ? body.proxy : undefined,
      cookie: typeof body.cookie === "string" ? body.cookie : undefined,
      userAgent: typeof body.userAgent === "string" ? body.userAgent : undefined,
      useAlt: body.useAlternativeMethod === true,
      title: typeof body.title === "string" ? body.title : undefined,
      artist: typeof body.artist === "string" ? body.artist : undefined,
      format: body.format,
    });
  });

  const cleanAudioSearchQueries = (raw: string): string[] => {
    const base = (raw || "").trim().slice(0, 200);
    if (!base) return [];
    const stripped = base
      .replace(/#\S+/g, " ")
      .replace(/\([^)]*(?:official|video|audio|lyrics|lyric|mv|hd|4k|cover|visualizer|remastered|originally)[^)]*\)/gi, " ")
      .replace(/\[[^\]]*(?:official|video|audio|lyrics|lyric|mv|hd|4k|cover|visualizer|remastered|originally)[^\]]*\]/gi, " ")
      .replace(/\.mp3$/i, "")
      .replace(/\s+/g, " ")
      .trim();

    const pipeSegment = stripped.split(/[|–—]/)[0]?.trim() || "";
    const dashSegment = pipeSegment.split(/\s+-\s+/)[0]?.trim() || "";
    const queries: string[] = [];
    for (const q of [dashSegment, pipeSegment, stripped, base]) {
      if (q && q.length >= 2 && !queries.includes(q)) {
        queries.push(q);
      }
    }
    return queries.slice(0, 3);
  };

  interface AudioSearchHit {
    source: 'audius' | 'soundcloud' | 'archive';
    id: string;
    title: string;
    artist: string;
    durationSec: number | null;
    pageUrl?: string;
    fileName?: string;
  }

  const searchAudiusTracks = async (query: string, limit = 5): Promise<AudioSearchHit[]> => {
    const apiUrl = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&limit=${limit}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      const res = await nodeFetch(apiUrl, { signal: ctrl.signal } as any);
      if (!res.ok) return [];
      const data: any = await res.json();
      const tracks = Array.isArray(data?.data) ? data.data : [];
      return tracks
        .filter((t: any) => t && typeof t.id === 'string' && /^[A-Za-z0-9]+$/.test(t.id) && typeof t.title === 'string')
        .map((t: any) => ({
          source: 'audius' as const,
          id: t.id,
          title: t.title.trim(),
          artist: typeof t.user?.name === 'string' ? t.user.name.trim() : 'Audius Artist',
          durationSec: typeof t.duration === 'number' ? t.duration : null,
          pageUrl: typeof t.permalink === 'string' ? `https://audius.co${t.permalink}` : undefined,
        }));
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  };

  const resolveArchiveMp3File = async (identifier: string): Promise<{ file: string; title?: string; creator?: string } | null> => {
    if (!/^[A-Za-z0-9._-]+$/.test(identifier)) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const metaRes = await nodeFetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, { signal: ctrl.signal } as any);
      if (!metaRes.ok) return null;
      const meta: any = await metaRes.json();
      const files = Array.isArray(meta?.files) ? meta.files : [];
      const mp3Files = files.filter((f: any) => {
        if (!f || typeof f.name !== 'string') return false;
        const lower = f.name.toLowerCase();
        if (!lower.endsWith('.mp3')) return false;
        const sizeNum = Number(f.size || 0);
        return sizeNum === 0 || (sizeNum > 20000 && sizeNum < 40 * 1024 * 1024);
      });
      if (mp3Files.length === 0) return null;
      mp3Files.sort((a: any, b: any) => Number(a.size || 0) - Number(b.size || 0));
      const picked = mp3Files[0];
      return {
        file: picked.name,
        title: typeof meta?.metadata?.title === 'string' ? meta.metadata.title : undefined,
        creator: typeof meta?.metadata?.creator === 'string' ? meta.metadata.creator : undefined,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const searchArchiveTracks = async (query: string, limit = 5): Promise<AudioSearchHit[]> => {
    const searchUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`(${query}) AND mediatype:audio`)}&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator&rows=${limit}&output=json`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      const res = await nodeFetch(searchUrl, { signal: ctrl.signal } as any);
      if (!res.ok) return [];
      const data: any = await res.json();
      const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
      const validDocs = docs
        .slice(0, limit)
        .filter((doc: any) => typeof doc?.identifier === 'string' && /^[A-Za-z0-9._-]+$/.test(doc.identifier));
      const resolvedList = await Promise.all(
        validDocs.map(async (doc: any) => {
          const resolved = await resolveArchiveMp3File(doc.identifier);
          return resolved ? { doc, resolved } : null;
        })
      );
      const hits: AudioSearchHit[] = [];
      for (const entry of resolvedList) {
        if (!entry) continue;
        const { doc, resolved } = entry;
        hits.push({
          source: 'archive',
          id: doc.identifier,
          title: (typeof doc.title === 'string' ? doc.title : resolved.title || doc.identifier).trim(),
          artist: (typeof doc.creator === 'string' ? doc.creator : resolved.creator || 'Internet Archive').trim(),
          durationSec: null,
          pageUrl: `https://archive.org/details/${encodeURIComponent(doc.identifier)}`,
          fileName: resolved.file,
        });
        if (hits.length >= 3) break;
      }
      return hits;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  };

  const searchSoundCloudTracks = async (query: string, limit = 5): Promise<AudioSearchHit[]> => {
    try {
      const parsed = await runYtDlpFlatJson(`scsearch${limit}:${query}`, { timeoutMs: 12_000 });
      const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
      return entries
        .filter((e: any) => e && e.id && e.title && !String(e.title).toLowerCase().includes('preview') && e.url && isSafePublicUrl(String(e.url)))
        .map((e: any) => ({
          source: 'soundcloud' as const,
          id: String(e.id),
          title: String(e.title).trim(),
          artist: String(e.uploader || e.channel || 'SoundCloud').trim(),
          durationSec: typeof e.duration === 'number' ? Math.round(e.duration) : null,
          pageUrl: isSafePublicUrl(String(e.url))!.toString(),
        }));
    } catch {
      return [];
    }
  };

  const streamSoundCloudAsMp3 = async (
    targetUrl: string,
    res: express.Response,
    meta: { title: string; artist?: string; fileName: string; proxy?: string; userAgent?: string; sourceLabel?: string; format?: AudioQualityPreset }
  ): Promise<void> => {
    await downloadWithYtDlpAsMp3(targetUrl, res, {
      title: meta.title,
      artist: meta.artist,
      fileName: meta.fileName,
      proxy: meta.proxy,
      userAgent: meta.userAgent || getRandomUserAgent(),
      sourceLabel: meta.sourceLabel || "soundcloud",
      format: meta.format,
    });
  };

  app.post("/api/search-mp3", async (req, res) => {
    try {
      const rawQuery = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
      if (!rawQuery) {
        return res.status(400).json({ error: 'Missing search query.' });
      }
      const queries = cleanAudioSearchQueries(rawQuery);
      const primaryQuery = queries[0] || rawQuery;

      const [audiusRes, scRes, archiveRes] = await Promise.allSettled([
        searchAudiusTracks(primaryQuery, 5),
        searchSoundCloudTracks(primaryQuery, 5),
        searchArchiveTracks(primaryQuery, 5),
      ]);

      const results: AudioSearchHit[] = [];
      if (scRes.status === 'fulfilled') results.push(...scRes.value);
      if (audiusRes.status === 'fulfilled') results.push(...audiusRes.value);
      if (archiveRes.status === 'fulfilled') results.push(...archiveRes.value);

      res.json({ query: primaryQuery, results });
    } catch (err: any) {
      console.error('search-mp3 error:', err?.message || err);
      res.status(500).json({ error: 'Failed to search MP3 sources.' });
    }
  });

  app.post("/api/fetch-mp3", async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const rawQuery = typeof body.query === "string" ? body.query.trim() : "";
      const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
      const source = typeof body.source === "string" ? body.source.trim().toLowerCase() : "auto";
      const trackId = typeof body.trackId === "string" ? body.trackId.trim() : "";
      const trackFile = typeof body.trackFile === "string" ? body.trackFile.trim() : "";
      const format = normalizeAudioFormat(body.format);
      const requestedName =
        typeof body.fileName === "string" && body.fileName.trim()
          ? body.fileName.trim()
          : (rawQuery || "audio");
      const proxyHeader = typeof body.proxy === "string" ? body.proxy.trim() : "";
      const cookieHeader = typeof body.cookie === "string" ? body.cookie.trim() : "";
      const uaHeader = typeof body.userAgent === "string" ? body.userAgent.trim() : getRandomUserAgent();

      if (!rawQuery && !rawUrl && !trackId) {
        return res.status(400).json({ error: "Provide a title, query, or track ID." });
      }
      if (proxyHeader) {
        try {
          await assertSafePublicProxyWithDns(proxyHeader);
        } catch {
          return res.status(400).json({ error: "Invalid proxy URL format." });
        }
      }

      if (source === "audius" && trackId) {
        if (!/^[A-Za-z0-9]+$/.test(trackId)) {
          return res.status(400).json({ error: "Invalid Audius track ID." });
        }
        await streamHttpUrlAsMp3(`https://api.audius.co/v1/tracks/${trackId}/stream`, res, {
          source: "audius",
          title: requestedName,
          fileName: requestedName,
          format,
        });
        return;
      }

      if (source === "archive" && trackId) {
        if (!/^[A-Za-z0-9._-]+$/.test(trackId)) {
          return res.status(400).json({ error: "Invalid Internet Archive identifier." });
        }
        let targetFile = trackFile;
        let resolvedTitle = requestedName;
        if (!targetFile) {
          const info = await resolveArchiveMp3File(trackId);
          if (!info) return res.status(404).json({ error: "No MP3 file found for this Archive item." });
          targetFile = info.file;
          resolvedTitle = info.title || resolvedTitle;
        }
        const safePath = targetFile.split("/").map(encodeURIComponent).join("/");
        await streamHttpUrlAsMp3(`https://archive.org/download/${encodeURIComponent(trackId)}/${safePath}`, res, {
          source: "archive",
          title: resolvedTitle,
          fileName: requestedName,
          format,
        });
        return;
      }

      if (source === "direct" && rawUrl) {
        const safeUrl = isSafePublicUrl(rawUrl);
        if (!safeUrl) {
          return res.status(400).json({ error: "Invalid or restricted direct audio URL." });
        }
        await streamHttpUrlAsMp3(safeUrl.toString(), res, {
          source: "direct",
          title: requestedName,
          fileName: requestedName,
          format,
          agent: proxyHeader ? createAgent(proxyHeader) : undefined,
        });
        return;
      }

      if (source === "media" && rawUrl) {
        const safeUrl = isSafePublicUrl(rawUrl);
        if (!safeUrl) {
          return res.status(400).json({ error: "Invalid or restricted media URL." });
        }
        await streamSoundCloudAsMp3(safeUrl.toString(), res, {
          title: requestedName,
          fileName: requestedName,
          proxy: proxyHeader || undefined,
          userAgent: uaHeader,
          sourceLabel: "media",
          format,
        });
        return;
      }

      if (source === "soundcloud" && rawUrl) {
        const safeUrl = isSafePublicUrl(rawUrl);
        if (safeUrl && isSoundCloudHost(safeUrl.hostname)) {
          await streamSoundCloudAsMp3(safeUrl.toString(), res, {
            title: requestedName,
            fileName: requestedName,
            proxy: proxyHeader || undefined,
            userAgent: uaHeader,
            sourceLabel: "soundcloud",
            format,
          });
          return;
        }
        if (!rawQuery) {
          return res.status(400).json({ error: "Invalid SoundCloud URL." });
        }
      }

      if (source === "auto" && rawUrl) {
        const safeUrl = isSafePublicUrl(rawUrl);
        if (safeUrl) {
          const h = safeUrl.hostname.toLowerCase();
          if (isDirectAudioPath(safeUrl.pathname)) {
            await streamHttpUrlAsMp3(safeUrl.toString(), res, {
              source: "direct",
              title: requestedName,
              fileName: requestedName,
              format,
              agent: proxyHeader ? createAgent(proxyHeader) : undefined,
            });
            return;
          }
          if (isSoundCloudHost(h)) {
            await streamSoundCloudAsMp3(safeUrl.toString(), res, {
              title: requestedName,
              fileName: requestedName,
              proxy: proxyHeader || undefined,
              userAgent: uaHeader,
              format,
            });
            return;
          }
          if (isSupportedMediaHost(h)) {
            await streamSoundCloudAsMp3(safeUrl.toString(), res, {
              title: requestedName,
              fileName: requestedName,
              proxy: proxyHeader || undefined,
              userAgent: uaHeader,
              sourceLabel: "media",
              format,
            });
            return;
          }
        }
      }

      const queries = cleanAudioSearchQueries(rawQuery);
      const isYoutubeUrl = rawUrl ? /(?:youtube\.com|youtu\.be)/i.test(rawUrl) : false;
      const order: Array<"soundcloud" | "audius" | "archive" | "youtube"> =
        source === "soundcloud" ? ["soundcloud"]
        : source === "audius" ? ["audius"]
        : source === "archive" ? ["archive"]
        : source === "youtube" ? ["youtube"]
        : isYoutubeUrl ? ["youtube", "soundcloud", "audius", "archive"] : ["soundcloud", "audius", "archive"];

      const errors: string[] = [];

      for (const src of order) {
        if (res.headersSent || res.destroyed) return;

        if (src === "youtube") {
          let targetYtUrl = "";
          if (rawUrl && /(?:youtube\.com|youtu\.be)/i.test(rawUrl)) {
            const safeYtUrl = isSafePublicUrl(rawUrl);
            if (!safeYtUrl) {
              errors.push("YouTube: Invalid URL");
              continue;
            }
            targetYtUrl = safeYtUrl.toString();
          } else if (queries.length > 0) {
            try {
              const searchData = await runYtDlpFlatJson(`ytsearch1:${queries[0]}`, {
                rawProxy: proxyHeader || undefined,
                timeoutMs: 12_000,
              });
              const top = Array.isArray(searchData?.entries) ? searchData.entries[0] : undefined;
              const candidateUrl = top?.url || (top?.id ? `https://www.youtube.com/watch?v=${top.id}` : "");
              if (candidateUrl && isSafePublicUrl(String(candidateUrl))) {
                targetYtUrl = String(candidateUrl);
              }
            } catch {}
          }

          if (!targetYtUrl) {
            errors.push("YouTube: No matching video found");
            continue;
          }

          const videoId = extractYouTubeVideoId(targetYtUrl);
          const ytOpts: ExtractorOptions = {
            proxy: proxyHeader || undefined,
            cookie: cookieHeader || undefined,
            userAgent: uaHeader,
            format,
            title: requestedName,
            fileName: requestedName,
          };
          try {
            await downloadWithYtDlpAsMp3(targetYtUrl, res, ytOpts);
            return;
          } catch (e: any) {
            if (res.headersSent || res.destroyed) return;
            if (videoId) {
              try {
                await downloadWithInnertubeAsMp3(videoId, res, ytOpts);
                return;
              } catch (ie: any) {
                if (res.headersSent || res.destroyed) return;
                errors.push(`YouTube: ${classifyDownloadError(ie?.message || e?.message || "Blocked", Boolean(proxyHeader))}`);
              }
            } else {
              errors.push(`YouTube: ${classifyDownloadError(e?.message || "Blocked", Boolean(proxyHeader))}`);
            }
          }
          continue;
        }

        if (src === "soundcloud") {
          for (const q of queries) {
            if (res.headersSent || res.destroyed) return;
            const hits = await searchSoundCloudTracks(q, 5);
            for (const hit of hits.slice(0, 3)) {
              if (!hit.pageUrl) continue;
              try {
                await streamSoundCloudAsMp3(hit.pageUrl, res, {
                  title: hit.title,
                  artist: hit.artist,
                  fileName: requestedName,
                  proxy: proxyHeader || undefined,
                  userAgent: uaHeader,
                  format,
                });
                return;
              } catch (scErr: any) {
                if (res.headersSent || res.destroyed) return;
                const msg = scErr?.message || "";
                if (!msg.toLowerCase().includes("drm")) {
                  errors.push(`SoundCloud: ${msg.split("\n")[0]}`);
                }
              }
            }
          }
          continue;
        }

        if (src === "audius") {
          for (const q of queries) {
            if (res.headersSent || res.destroyed) return;
            const hits = await searchAudiusTracks(q, 4);
            for (const hit of hits.slice(0, 2)) {
              try {
                await streamHttpUrlAsMp3(`https://api.audius.co/v1/tracks/${hit.id}/stream`, res, {
                  source: "audius",
                  title: hit.title,
                  artist: hit.artist,
                  fileName: requestedName,
                  format,
                });
                return;
              } catch (auErr: any) {
                if (res.headersSent || res.destroyed) return;
                errors.push(`Audius: ${auErr?.message || "Failed"}`);
              }
            }
          }
          continue;
        }

        if (src === "archive") {
          for (const q of queries) {
            if (res.headersSent || res.destroyed) return;
            const hits = await searchArchiveTracks(q, 4);
            for (const hit of hits.slice(0, 2)) {
              if (!hit.fileName) continue;
              try {
                const safePath = hit.fileName.split("/").map(encodeURIComponent).join("/");
                await streamHttpUrlAsMp3(`https://archive.org/download/${encodeURIComponent(hit.id)}/${safePath}`, res, {
                  source: "archive",
                  title: hit.title,
                  artist: hit.artist,
                  fileName: requestedName,
                  format,
                });
                return;
              } catch (arErr: any) {
                if (res.headersSent || res.destroyed) return;
                errors.push(`Archive: ${arErr?.message || "Failed"}`);
              }
            }
          }
          continue;
        }
      }

      if (!res.headersSent) {
        const msg =
          errors.length > 0
            ? `No playable MP3 found across selected sources. (${errors[0]})`
            : "No matching MP3 found across SoundCloud, Audius, or Internet Archive.";
        res.status(404).json({ error: msg });
      }
    } catch (err: any) {
      console.error("fetch-mp3 error:", err?.message || err);
      if (!res.headersSent) {
        const classified = classifyDownloadErrorDetails(err?.message || "Failed to fetch MP3 file.", false);
        res.status(classified.status).json({ error: classified.message, code: classified.code });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.post("/api/contact", (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim() : "";
    const subject = typeof body.subject === "string" ? body.subject.trim().slice(0, 120) : "General Inquiry";
    const message = typeof body.message === "string" ? body.message.trim() : "";

    if (!name || name.length > 120) {
      return res.status(400).json({ error: "Please enter your name (max 120 characters)." });
    }
    if (!email || email.length > 180 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }
    if (!message || message.length < 5 || message.length > 4000) {
      return res.status(400).json({ error: "Please enter a message between 5 and 4,000 characters." });
    }

    const referenceId = `SD-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    return res.json({
      ok: true,
      referenceId,
      receivedAt: new Date().toISOString(),
      subject: subject || "General Inquiry",
    });
  });

  const resolveSiteBaseUrl = (req: express.Request): string => {
    const envUrl = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
    if (envUrl && /^https?:\/\//i.test(envUrl)) return envUrl;
    const host = (req.get("host") || "localhost:3000").replace(/[^\w.:-]/g, "");
    const proto = req.protocol === "https" ? "https" : "http";
    return `${proto}://${host}`;
  };

  app.get("/robots.txt", (req, res) => {
    const baseUrl = resolveSiteBaseUrl(req);
    res.type("text/plain").setHeader("Cache-Control", "public, max-age=3600");
    res.send([
      "User-agent: *",
      "Allow: /",
      "Disallow: /api/",
      `Sitemap: ${baseUrl}/sitemap.xml`,
      "",
    ].join("\n"));
  });

  app.get("/sitemap.xml", (req, res) => {
    const baseUrl = resolveSiteBaseUrl(req);
    const routes = [
      { path: "/", priority: "1.0", changefreq: "weekly" },
      { path: "/titles", priority: "0.9", changefreq: "weekly" },
      { path: "/batch", priority: "0.9", changefreq: "weekly" },
      { path: "/contact", priority: "0.5", changefreq: "monthly" },
      { path: "/privacy", priority: "0.3", changefreq: "yearly" },
      { path: "/terms", priority: "0.3", changefreq: "yearly" },
    ];
    const lastmod = new Date().toISOString().slice(0, 10);
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${routes
      .map(
        (r) =>
          `  <url>\n    <loc>${baseUrl}${r.path}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${r.changefreq}</changefreq>\n    <priority>${r.priority}</priority>\n  </url>`
      )
      .join("\n")}\n</urlset>\n`;
    res.type("application/xml").setHeader("Cache-Control", "public, max-age=3600").send(xml);
  });

  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "API route not found." });
  });

  // Vite middleware for development (dynamically imported so production builds stay clean)
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(
      "/assets",
      express.static(path.join(distPath, "assets"), {
        maxAge: "365d",
        immutable: true,
      })
    );
    app.use(
      express.static(distPath, {
        maxAge: "1h",
        setHeaders: (res, filePath) => {
          if (filePath.endsWith("index.html")) {
            res.setHeader("Cache-Control", "no-cache");
          }
        },
      })
    );
    // Express 4 wildcard catch-all for SPA
    app.get("*", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
    void ensureYtDlpBinary();
  });
}

startServer();
