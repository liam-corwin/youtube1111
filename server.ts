import nodeFetch from 'node-fetch';
import express from "express";
import path from "path";
import fs from "fs";
import os from "os";
import { spawn } from "child_process";
import { createServer as createViteServer } from "vite";
import { Readable } from "stream";

import yts from "yt-search";
import Parser from "rss-parser";
import ytDl from 'youtube-dl-exec';
import ytdl from '@distube/ytdl-core';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { Innertube, UniversalCache, Log } from 'youtubei.js';
import { getRandomUserAgent } from './src/lib/userAgents';

Log.setLevel(Log.Level.NONE);

function normalizeProxyUrl(proxyUrl: string): string {
  const trimmed = proxyUrl.trim();
  if (!trimmed) return "";
  if (trimmed.includes('://')) return trimmed;
  return `http://${trimmed}`;
}

function decodeCookieHeader(raw: string, encoding?: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (encoding === 'uri') {
    try {
      return decodeURIComponent(trimmed).trim();
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function extractCookieHeader(rawCookie?: string): string | undefined {
  if (!rawCookie) return undefined;
  const trimmed = rawCookie.trim();
  if (!trimmed) return undefined;

  const isNetscape = trimmed.includes('\t') || trimmed.includes('# Netscape') || trimmed.includes('\n');
  if (!isNetscape) {
    return trimmed;
  }

  const pairs: string[] = [];
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
    const cleaned = line.startsWith('#HttpOnly_') ? line.slice('#HttpOnly_'.length) : line;
    const parts = cleaned.split('\t');
    if (parts.length < 7) continue;
    const domain = parts[0].toLowerCase();
    const name = parts[5].trim();
    const value = parts[6].trim();
    if (!name) continue;
    if (domain.includes('youtube.com') || domain.includes('google.com')) {
      pairs.push(`${name}=${value}`);
    }
  }
  return pairs.length > 0 ? pairs.join('; ') : undefined;
}

function createAgent(proxyUrl: string) {
  const normalized = normalizeProxyUrl(proxyUrl);
  if (
    normalized.startsWith('socks4://') ||
    normalized.startsWith('socks4a://') ||
    normalized.startsWith('socks5://') ||
    normalized.startsWith('socks5h://') ||
    normalized.startsWith('socks://')
  ) {
    return new SocksProxyAgent(normalized);
  }
  return new HttpsProxyAgent(normalized);
}

function resolveYtDlpBinary(): string | null {
  const bundledPath = (ytDl as any)?.constants?.YOUTUBE_DL_PATH;
  if (bundledPath && fs.existsSync(bundledPath)) {
    return bundledPath;
  }

  const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function isProxyConnectionError(raw: string): boolean {
  const lower = (raw || "").toLowerCase();
  return (
    lower.includes("tunnel connection failed") ||
    lower.includes("proxyerror") ||
    lower.includes("proxy connection") ||
    lower.includes("rejected connection") ||
    lower.includes("socks5 proxy") ||
    lower.includes("socks4 proxy") ||
    lower.includes("socks proxy") ||
    lower.includes("unable to connect to proxy") ||
    lower.includes("transporterror") ||
    lower.includes("timed out") ||
    lower.includes("connect response") ||
    lower.includes("econnreset") ||
    lower.includes("econnrefused") ||
    lower.includes("etimedout") ||
    lower.includes("enotfound") ||
    lower.includes("socket hang up") ||
    lower.includes("aborted")
  );
}

async function fetchWithProxyFallback(
  targetUrl: string,
  options: { headers?: Record<string, string>; proxyUrl?: string; timeoutMs?: number }
) {
  const attempt = async (proxy?: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
    try {
      return await nodeFetch(targetUrl, {
        headers: options.headers,
        agent: proxy ? createAgent(proxy) : undefined,
        signal: controller.signal,
      } as any);
    } finally {
      clearTimeout(timer);
    }
  };

  if (!options.proxyUrl) {
    return attempt(undefined);
  }

  try {
    return await attempt(undefined);
  } catch (directErr: any) {
    console.log(`[fetch] Direct failed for ${targetUrl} (${directErr?.message || directErr}), trying proxy...`);
    return await attempt(options.proxyUrl);
  }
}

function createProxyFetch(proxyUrl?: string, defaultUserAgent?: string, cookie?: string) {
  const agent = proxyUrl ? createAgent(proxyUrl) : undefined;

  return async (input: any, init: any = {}) => {
    const isReq = input && typeof input === 'object' && 'url' in input && 'headers' in input;
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;

    const method = (init.method || (isReq ? input.method : 'GET')).toUpperCase();
    const headersObj: Record<string, string> = {};

    const copyHeaders = (h: any) => {
      if (!h) return;
      if (typeof h.forEach === 'function') {
        h.forEach((v: string, k: string) => { headersObj[k] = v; });
      } else if (Array.isArray(h)) {
        for (const [k, v] of h) headersObj[k] = v;
      } else {
        Object.assign(headersObj, h);
      }
    };

    if (isReq) copyHeaders(input.headers);
    copyHeaders(init.headers);

    if (defaultUserAgent && !Object.keys(headersObj).some(k => k.toLowerCase() === 'user-agent')) {
      headersObj['User-Agent'] = defaultUserAgent;
    }
    if (cookie && !Object.keys(headersObj).some(k => k.toLowerCase() === 'cookie')) {
      headersObj['Cookie'] = cookie;
    }

    let body: any = undefined;
    if (method !== 'GET' && method !== 'HEAD') {
      if (init.body !== undefined && init.body !== null) {
        body = init.body;
      } else if (isReq && input.body !== null && input.body !== undefined) {
        body = Buffer.from(await input.arrayBuffer());
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    let nodeRes;
    try {
      nodeRes = await nodeFetch(url, {
        method,
        headers: headersObj,
        body,
        agent,
        signal: init.signal || controller.signal,
      } as any);
    } finally {
      clearTimeout(timer);
    }

    const resHeaders = new Headers();
    nodeRes.headers.forEach((value, key) => {
      resHeaders.append(key, value);
    });

    const isNullBodyStatus = [101, 204, 205, 304].includes(nodeRes.status);
    const webBody = !isNullBodyStatus && nodeRes.body
      ? (Readable.toWeb(nodeRes.body as any) as ReadableStream<Uint8Array>)
      : null;

    return new Response(webBody, {
      status: nodeRes.status,
      statusText: nodeRes.statusText,
      headers: resHeaders,
    });
  };
}

async function getInnertube(proxyUrl?: string, userAgent?: string, cookie?: string) {
  const options: any = {
    cache: new UniversalCache(false),
    generate_session_locally: true,
  };

  if (proxyUrl || userAgent || cookie) {
    options.fetch = createProxyFetch(proxyUrl, userAgent, cookie);
  }

  return await Innertube.create(options);
}

function classifyDownloadError(raw: string, usedProxy = false): string {
  let msg = (raw || "Failed to download audio").trim();

  if (msg.includes("The command spawned as")) {
    const parts = msg.split(/exited with(?:\s+code\s+\d+|:)/i);
    msg = (parts.length > 1 ? parts[parts.length - 1] : parts[0]).trim() || "Process failed to start";
  }

  const lower = msg.toLowerCase();
  if (isProxyConnectionError(lower)) {
    const explicitlyProxy =
      lower.includes("proxy") ||
      lower.includes("tunnel connection failed") ||
      lower.includes("socks");
    if (usedProxy || explicitlyProxy) {
      return "Proxy error: Failed to connect to YouTube through the configured proxy.";
    }
    return "Connection timed out or dropped while contacting YouTube. Please try again.";
  }

  if (
    lower.includes("403") ||
    lower.includes("confirm you’re not a bot") ||
    lower.includes("confirm you're not a bot") ||
    lower.includes("sign in to confirm") ||
    lower.includes("login_required")
  ) {
    return "YouTube bot detection triggered. Upload cookies.txt or add a working proxy in Settings.";
  }

  if (
    lower.includes("video unavailable") ||
    lower.includes("private video") ||
    lower.includes("unplayable") ||
    lower.includes("age-restricted")
  ) {
    return "This video is unavailable, private, or age-restricted.";
  }

  if (lower.includes("enoent") || lower.includes("binary not found")) {
    return "yt-dlp binary is missing on the server and fallback extractors failed.";
  }

  if (lower.includes("no such format found") || lower.includes("no downloadable audio format")) {
    return "No downloadable audio format was returned by YouTube for this video.";
  }

  if (lower.includes("no valid url to decipher")) {
    return "YouTube returned an undecipherable stream URL. Add cookies or a working proxy to bypass restrictions.";
  }

  if (lower.includes("error when parsing watch.html") || lower.includes("could not parse")) {
    return "YouTube changed its page format or blocked the request. Try again or use a working proxy/cookies.";
  }

  if (lower.includes("429") || lower.includes("too many requests")) {
    return "YouTube rate limit reached. Wait a moment or rotate your proxy and User-Agent.";
  }

  const firstMeaningful = msg
    .split('\n')
    .map(l => l.trim())
    .find(l => l.length > 0) || "Failed to download audio";

  return firstMeaningful.replace(/^ERROR:\s*(\[[^\]]+\]\s*[^:]+:\s*)?/i, '').trim();
}

function getErrorPriority(raw: string): number {
  const lower = (raw || "").toLowerCase();
  if (
    lower.includes("403") ||
    lower.includes("confirm you’re not a bot") ||
    lower.includes("confirm you're not a bot") ||
    lower.includes("sign in to confirm") ||
    lower.includes("login_required")
  ) {
    return 100;
  }
  if (isProxyConnectionError(lower)) {
    return 90;
  }
  if (
    lower.includes("video unavailable") ||
    lower.includes("private video") ||
    lower.includes("unplayable") ||
    lower.includes("age-restricted")
  ) {
    return 80;
  }
  if (lower.includes("429") || lower.includes("too many requests")) {
    return 70;
  }
  if (
    lower.includes("error when parsing watch.html") ||
    lower.includes("no such format found") ||
    lower.includes("no valid url to decipher")
  ) {
    return 20;
  }
  if (lower.includes("enoent") || lower.includes("binary not found")) {
    return 10;
  }
  return 50;
}

async function streamToResponse(stream: any, res: express.Response): Promise<number> {
  let bytesWritten = 0;
  let aborted = false;

  const onClose = () => {
    aborted = true;
  };
  res.once('close', onClose);

  try {
    const handleChunk = (chunk: any) => {
      if (aborted || res.destroyed) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (buf.length === 0) return;
      if (bytesWritten === 0 && !res.headersSent) {
        res.setHeader("Content-Type", "audio/mpeg");
        res.setHeader("Content-Disposition", `attachment; filename="audio.mp3"`);
      }
      bytesWritten += buf.length;
      res.write(buf);
    };

    if (stream && typeof stream.getReader === 'function') {
      const reader = stream.getReader();
      try {
        while (!aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) handleChunk(value);
        }
      } finally {
        try {
          if (aborted) await reader.cancel();
        } catch {}
        reader.releaseLock();
      }
    } else if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
      for await (const chunk of stream) {
        if (aborted) break;
        handleChunk(chunk);
      }
    } else {
      throw new Error("Unsupported audio stream returned by extractor.");
    }

    if (bytesWritten === 0 && !aborted) {
      throw new Error("Extractor returned empty audio data.");
    }

    if (!aborted && !res.writableEnded) {
      res.end();
    }
    return bytesWritten;
  } finally {
    res.off('close', onClose);
  }
}

async function tryYtDlp(
  url: string,
  res: express.Response,
  opts: { proxy?: string; cookie?: string; userAgent: string }
): Promise<void> {
  const binary = resolveYtDlpBinary();
  if (!binary) {
    throw new Error("yt-dlp binary not found (ENOENT)");
  }

  const args = [
    url,
    '--js-runtimes', 'node',
    '--format', 'bestaudio/best',
    '--output', '-',
    '--no-playlist',
    '--quiet',
    '--no-warnings',
    '--no-cache-dir',
    '--no-check-certificates',
    '--geo-bypass',
    '--prefer-free-formats',
    '--force-ipv4',
    '--extractor-args', 'youtube:player_client=android_vr,android,ios,tv,mweb',
    '--user-agent', opts.userAgent,
    '--add-header', 'Accept-Language:en-US,en;q=0.9',
    '--add-header', 'Referer:https://www.youtube.com/',
    '--add-header', 'Origin:https://www.youtube.com',
  ];

  if (opts.proxy) {
    args.push('--proxy', normalizeProxyUrl(opts.proxy));
    args.push('--socket-timeout', '8');
    args.push('--retries', '1');
  }

  let tempCookieFile: string | null = null;
  if (opts.cookie) {
    const looksNetscape = opts.cookie.includes('\t') || opts.cookie.includes('# Netscape') || opts.cookie.includes('\n');
    if (looksNetscape) {
      let normalizedCookies = opts.cookie.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
      if (!normalizedCookies.startsWith('# Netscape')) {
        normalizedCookies = `# Netscape HTTP Cookie File\n${normalizedCookies}`;
      }
      if (!normalizedCookies.endsWith('\n')) {
        normalizedCookies += '\n';
      }
      tempCookieFile = path.join(os.tmpdir(), `yt-cookies-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
      fs.writeFileSync(tempCookieFile, normalizedCookies, 'utf8');
      args.push('--cookies', tempCookieFile);
    } else {
      args.push('--add-header', `Cookie:${opts.cookie}`);
    }
  }

  console.log(`[yt-dlp] Downloading ${url} via proxy: ${opts.proxy ? normalizeProxyUrl(opts.proxy) : "Direct"}`);

  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(binary, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      let stderrOutput = '';
      let bytesWritten = 0;
      let clientClosed = false;

      const onClose = () => {
        clientClosed = true;
        if (!proc.killed) proc.kill();
      };
      res.once('close', onClose);

      proc.stderr?.on('data', (chunk) => {
        stderrOutput += chunk.toString();
      });

      proc.stdout?.on('data', (chunk: Buffer) => {
        if (clientClosed || res.destroyed || chunk.length === 0) return;
        if (bytesWritten === 0 && !res.headersSent) {
          res.setHeader("Content-Type", "audio/mpeg");
          res.setHeader("Content-Disposition", `attachment; filename="audio.mp3"`);
        }
        bytesWritten += chunk.length;
        res.write(chunk);
      });

      proc.on('error', (err) => {
        res.off('close', onClose);
        reject(err);
      });

      proc.on('close', (code) => {
        res.off('close', onClose);
        if (clientClosed) {
          return resolve();
        }
        if (code === 0 && bytesWritten > 0) {
          if (!res.writableEnded) res.end();
          return resolve();
        }
        if (bytesWritten > 0) {
          if (!res.writableEnded) res.end();
          return resolve();
        }
        reject(new Error(stderrOutput.trim() || `yt-dlp exited with code ${code} and produced no audio data.`));
      });
    });
  } finally {
    if (tempCookieFile) {
      try { fs.unlinkSync(tempCookieFile); } catch {}
    }
  }
}

async function tryInnertube(
  videoId: string,
  res: express.Response,
  opts: { proxy?: string; cookie?: string; userAgent: string }
): Promise<void> {
  console.log(`[Innertube] Downloading ${videoId} via proxy: ${opts.proxy ? normalizeProxyUrl(opts.proxy) : "Direct"}`);
  const yt = await getInnertube(opts.proxy, opts.userAgent, extractCookieHeader(opts.cookie));

  const clients: Array<'ANDROID' | 'IOS' | 'TV' | 'MWEB' | 'WEB'> = ['ANDROID', 'IOS', 'TV', 'MWEB', 'WEB'];
  let lastReason = "Streaming data not available";

  for (const client of clients) {
    try {
      const info = await yt.getBasicInfo(videoId, { client });
      const status = info.playability_status?.status;
      if (status === 'OK' && info.streaming_data) {
        const attempts: Array<'audio' | 'video+audio'> = ['audio', 'video+audio'];
        for (const formatType of attempts) {
          let candidate: any = null;
          try {
            candidate = info.chooseFormat({ type: formatType, quality: 'best', format: 'any' });
          } catch {}
          if (!candidate) continue;
          const hasLocator = Boolean(candidate.url || candidate.signature_cipher || candidate.cipher);
          if (!hasLocator) continue;
          try {
            const stream = await info.download({
              itag: candidate.itag,
              type: formatType,
              quality: 'best',
              format: 'any',
            });
            await streamToResponse(stream, res);
            return;
          } catch (dlErr: any) {
            lastReason = dlErr?.message || lastReason;
            if (res.headersSent || res.destroyed) return;
          }
        }
      }
      if (info.playability_status?.reason) {
        lastReason = info.playability_status.reason;
      } else if (status) {
        lastReason = status;
      }
    } catch (err: any) {
      lastReason = err?.message || lastReason;
      if (res.headersSent || res.destroyed) return;
    }
  }

  throw new Error(lastReason);
}

async function tryYtdlCore(
  url: string,
  res: express.Response,
  opts: { proxy?: string; cookie?: string; userAgent: string }
): Promise<void> {
  console.log(`[ytdl-core] Downloading ${url} via proxy: ${opts.proxy ? normalizeProxyUrl(opts.proxy) : "Direct"}`);
  const headers: Record<string, string> = {
    'User-Agent': opts.userAgent,
    'Accept-Language': 'en-US,en;q=0.9',
  };
  const cookieHeaderValue = extractCookieHeader(opts.cookie);
  if (cookieHeaderValue) {
    headers['Cookie'] = cookieHeaderValue;
  }

  let agent: any = undefined;
  if (opts.proxy) {
    const normalized = normalizeProxyUrl(opts.proxy);
    if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
      agent = ytdl.createProxyAgent({ uri: normalized });
    }
  }

  const requestOpts = {
    requestOptions: { headers },
    ...(agent ? { agent } : {}),
  };

  const info = await ytdl.getInfo(url, requestOpts);
  const allFormats = Array.isArray(info.formats) ? info.formats : [];
  const audioOnly = ytdl.filterFormats(allFormats, 'audioonly');

  let chosenFormat: any = null;
  if (audioOnly.length > 0) {
    try {
      chosenFormat = ytdl.chooseFormat(audioOnly, { quality: 'highestaudio' });
    } catch {
      chosenFormat = [...audioOnly].sort((a, b) => (b.audioBitrate || 0) - (a.audioBitrate || 0))[0];
    }
  }

  if (!chosenFormat) {
    const withAudio = allFormats.filter((f: any) => f.hasAudio && f.url);
    if (withAudio.length > 0) {
      chosenFormat = withAudio.sort((a: any, b: any) => (b.audioBitrate || 0) - (a.audioBitrate || 0))[0];
    }
  }

  if (!chosenFormat) {
    throw new Error("No downloadable audio format available for this video.");
  }

  const stream = ytdl.downloadFromInfo(info, {
    format: chosenFormat,
    ...requestOpts,
  });

  await streamToResponse(stream, res);
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '2mb' }));

  app.get("/api/test-proxy", async (req, res) => {
    try {
      const proxyUrl = req.query.url;
      if (!proxyUrl || typeof proxyUrl !== "string") {
        return res.status(400).json({ error: "Missing proxy URL" });
      }
      const normalizedProxy = normalizeProxyUrl(proxyUrl);
      try {
        const parsedProxy = new URL(normalizedProxy);
        if (!['http:', 'https:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:', 'socks:'].includes(parsedProxy.protocol)) {
          return res.status(400).json({ error: "Unsupported proxy protocol" });
        }
      } catch {
        return res.status(400).json({ error: "Invalid proxy URL format" });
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
      res.status(500).json({ error: "Proxy test failed: " + (error?.message || "Unknown error") });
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

      // Basic validation
      if (!url.includes("youtube.com") && !url.includes("youtu.be")) {
         return res.status(400).json({ error: "Not a YouTube URL" });
      }

      const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`;
      let response;
      try {
        response = await fetchWithProxyFallback(oembedUrl, {
          headers: {
            'User-Agent': getRandomUserAgent()
          },
          proxyUrl: proxyHeader && typeof proxyHeader === 'string' ? proxyHeader : undefined,
          timeoutMs: 8000,
        });
      } catch (fetchError) {
        console.error("Metadata fetch network error:", (fetchError as Error).message);
        // Fallback to mock data if network error (e.g. proxy failure)
        let videoId = "";
        if (url.includes('v=')) videoId = url.split('v=')[1].split('&')[0];
        else if (url.includes('youtu.be/')) videoId = url.split('youtu.be/')[1].split(/[?#]/)[0];

        return res.json({
          title: "Audio Track",
          author_name: "YouTube",
          thumbnail_url: videoId ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg` : ""
        });
      }
      
      if (!response.ok) {
        let videoId = "";
        if (url.includes('v=')) videoId = url.split('v=')[1].split('&')[0];
        else if (url.includes('youtu.be/')) videoId = url.split('youtu.be/')[1].split(/[?#]/)[0];
        else if (url.includes('/shorts/')) videoId = url.split('/shorts/')[1].split(/[?#]/)[0];

        return res.json({
          title: videoId ? `YouTube Video ${videoId}` : "Audio Track",
          author_name: "YouTube",
          thumbnail_url: videoId ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg` : ""
        });
      }

      const data = await response.json();
      res.json(data);
    } catch (error) {
      console.error("Metadata fetch error:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  app.get("/api/channel-videos", async (req, res) => {
    try {
      const url = req.query.url;
      const proxyHeader = req.headers['x-youtube-proxy'];

      if (!url || typeof url !== "string") {
        return res.status(400).json({ error: "Missing or invalid URL" });
      }

      // Validate YouTube channel URL to prevent SSRF
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url.startsWith('http') ? url : `https://${url}`);
        const host = parsedUrl.hostname.toLowerCase();
        if (host !== 'youtube.com' && !host.endsWith('.youtube.com')) {
          return res.status(400).json({ error: "Please enter a valid YouTube channel URL" });
        }
      } catch {
        return res.status(400).json({ error: "Invalid channel URL format" });
      }

      // Format URL to ensure it points to the videos tab
      let cleanPath = parsedUrl.pathname.replace(/\/+$/, '');
      if (!cleanPath.endsWith('/videos')) {
        cleanPath = `${cleanPath}/videos`;
      }
      parsedUrl.pathname = cleanPath;
      const fetchUrl = parsedUrl.toString();

      const desktopUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
      const channelHeaders: Record<string, string> = {
        'User-Agent': desktopUA,
        'Accept-Language': 'en-US,en;q=0.9',
        'Cookie': 'CONSENT=YES+cb.20210328-17-p0.en+FX+667',
      };

      const rawProxy = proxyHeader && typeof proxyHeader === 'string' ? proxyHeader.trim() : undefined;
      let response;
      const directCtrl = new AbortController();
      const directTimer = setTimeout(() => directCtrl.abort(), 12000);
      try {
        response = await nodeFetch(fetchUrl, {
          headers: channelHeaders,
          signal: directCtrl.signal,
        } as any);
      } catch (directErr: any) {
        if (!rawProxy) throw directErr;
        console.log(`[channel-videos] Direct failed (${directErr?.message || directErr}), trying proxy...`);
        const proxyCtrl = new AbortController();
        const proxyTimer = setTimeout(() => proxyCtrl.abort(), 5000);
        try {
          response = await nodeFetch(fetchUrl, {
            headers: channelHeaders,
            agent: createAgent(rawProxy),
            signal: proxyCtrl.signal,
          } as any);
        } catch (proxyErr) {
          res.setHeader("X-Proxy-Failed", "true");
          throw proxyErr;
        } finally {
          clearTimeout(proxyTimer);
        }
      } finally {
        clearTimeout(directTimer);
      }
      
      if (!response.ok) {
        return res.status(404).json({ error: "Channel not found or failed to fetch" });
      }

      const html = await response.text();
      let parsed: any = null;
      const rawJsonMatch =
        html.match(/var ytInitialData = ({.*?});/) ||
        html.match(/window\["ytInitialData"\]\s*=\s*(\{.+?\});/) ||
        html.match(/ytInitialData\s*=\s*(\{.+?\});\s*(?:<\/script>|var\s)/);

      if (rawJsonMatch) {
        try {
          parsed = JSON.parse(rawJsonMatch[1]);
        } catch {}
      }

      if (!parsed) {
        const escapedMatch = html.match(/ytInitialData\s*=\s*'((?:\\.|[^'])+)'/);
        if (escapedMatch) {
          try {
            const decoded = escapedMatch[1]
              .replace(/\\x([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
              .replace(/\\'/g, "'")
              .replace(/\\\\/g, "\\");
            parsed = JSON.parse(decoded);
          } catch {}
        }
      }
      
      const videos: {id: string, title: string, url: string}[] = [];
      
      if (parsed) {
        const tabs = parsed.contents?.twoColumnBrowseResultsRenderer?.tabs;
        const videosTab = tabs?.find((t: any) => t.tabRenderer?.title === 'Videos' || t.tabRenderer?.selected);
        const items = videosTab?.tabRenderer?.content?.richGridRenderer?.contents;

        if (items) {
            items.forEach((i: any) => {
                // Old format
                const videoRenderer = i.richItemRenderer?.content?.videoRenderer;
                if (videoRenderer && videoRenderer.videoId) {
                    videos.push({
                        id: videoRenderer.videoId,
                        title: videoRenderer.title?.runs?.[0]?.text || "Unknown Title",
                        url: `https://youtube.com/watch?v=${videoRenderer.videoId}`
                    });
                }
                
                // New format
                const lockupViewModel = i.richItemRenderer?.content?.lockupViewModel;
                if (lockupViewModel) {
                    const videoId = lockupViewModel.contentId; 
                    const title = lockupViewModel.metadata?.lockupMetadataViewModel?.title?.content;
                    if (videoId && title && lockupViewModel.contentType === "LOCKUP_CONTENT_TYPE_VIDEO") {
                        videos.push({
                            id: videoId,
                            title: title,
                            url: `https://youtube.com/watch?v=${videoId}`
                        });
                    }
                }
            });
        }
      }

      // Fallback: parse YouTube RSS feed via channel_id if HTML JSON parsing produced no videos
      if (videos.length === 0) {
        const channelIdMatch =
          html.match(/"externalId":"(UC[0-9A-Za-z_-]{22})"/) ||
          html.match(/channel_id=(UC[0-9A-Za-z_-]{22})/) ||
          html.match(/"channelId":"(UC[0-9A-Za-z_-]{22})"/);
        if (channelIdMatch) {
          try {
            const parser = new Parser();
            const feed = await parser.parseURL(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelIdMatch[1]}`);
            for (const entry of feed.items || []) {
              const link = entry.link || "";
              const idMatch = link.match(/v=([0-9A-Za-z_-]{11})/) || (entry.id || "").match(/yt:video:([0-9A-Za-z_-]{11})/);
              if (idMatch) {
                videos.push({
                  id: idMatch[1],
                  title: entry.title || "Unknown Title",
                  url: `https://youtube.com/watch?v=${idMatch[1]}`,
                });
              }
            }
          } catch (rssErr) {
            console.warn("RSS fallback failed:", (rssErr as Error).message);
          }
        }
      }

      if (!parsed && videos.length === 0) {
        return res.status(500).json({ error: "Could not parse channel data" });
      }

      res.json({ videos });
    } catch (error) {
      console.error("Channel extract error:", error);
      res.status(500).json({ error: "Failed to extract channel videos" });
    }
  });

  const handleAudioRequest = async (
    req: express.Request,
    res: express.Response,
    params: {
      url?: string;
      proxy?: string;
      cookie?: string;
      userAgent?: string;
      useAlt?: boolean;
    }
  ) => {
    try {
      const url = typeof params.url === 'string' ? params.url.trim() : '';
      const proxyHeader = typeof params.proxy === 'string' ? params.proxy.trim() : '';
      const cookieHeader = typeof params.cookie === 'string' ? params.cookie.trim() : '';
      const uaHeader = typeof params.userAgent === 'string' ? params.userAgent.trim() : '';
      const useAlt = Boolean(params.useAlt);

      if (!url) {
        return res.status(400).json({ error: "Missing or invalid URL" });
      }

      const videoIdMatch = url.match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/)([0-9A-Za-z_-]{11})/);
      const videoId = videoIdMatch ? videoIdMatch[1] : null;
      const opts = {
        proxy: proxyHeader || undefined,
        cookie: cookieHeader || undefined,
        userAgent: uaHeader || getRandomUserAgent(),
      };

      const buildStrategies = (runOpts: typeof opts): Array<{ name: string; run: () => Promise<void> }> => {
        const list: Array<{ name: string; run: () => Promise<void> }> = [];
        if (useAlt) {
          if (videoId) list.push({ name: 'Innertube', run: () => tryInnertube(videoId, res, runOpts) });
          list.push({ name: 'ytdl-core', run: () => tryYtdlCore(url, res, runOpts) });
          list.push({ name: 'yt-dlp', run: () => tryYtDlp(url, res, runOpts) });
        } else {
          list.push({ name: 'yt-dlp', run: () => tryYtDlp(url, res, runOpts) });
          if (videoId) list.push({ name: 'Innertube', run: () => tryInnertube(videoId, res, runOpts) });
          list.push({ name: 'ytdl-core', run: () => tryYtdlCore(url, res, runOpts) });
        }
        return list;
      };

      const runStrategies = async (runOpts: typeof opts) => {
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

      let result = await runStrategies(opts);
      if (result.done) return;

      let finalUsedProxy = Boolean(opts.proxy);
      // If the configured proxy failed to connect, notify client and fall back to a direct connection
      if (opts.proxy && result.sawProxyError && !res.headersSent && !res.destroyed) {
        res.setHeader("X-Proxy-Failed", "true");
        console.log(`[audio] Proxy ${normalizeProxyUrl(opts.proxy)} failed, retrying directly...`);
        finalUsedProxy = false;
        result = await runStrategies({ ...opts, proxy: undefined });
        if (result.done) return;
      }

      if (!res.headersSent) {
        res.status(500).json({ error: classifyDownloadError(result.lastErr, finalUsedProxy) });
      } else if (!res.writableEnded) {
        res.end();
      }
    } catch (error) {
      console.error("Audio fetch error:", error);
      if (!res.headersSent) {
        res.status(500).json({ error: classifyDownloadError((error as Error).message, false) });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };

  app.get("/api/audio", async (req, res) => {
    const rawCookieHeader = typeof req.headers['x-youtube-cookie'] === 'string' ? req.headers['x-youtube-cookie'] : '';
    const cookieEncoding = typeof req.headers['x-youtube-cookie-encoding'] === 'string' ? req.headers['x-youtube-cookie-encoding'].trim() : undefined;
    await handleAudioRequest(req, res, {
      url: typeof req.query.url === 'string' ? req.query.url : undefined,
      proxy: typeof req.headers['x-youtube-proxy'] === 'string' ? req.headers['x-youtube-proxy'] : undefined,
      cookie: decodeCookieHeader(rawCookieHeader, cookieEncoding),
      userAgent: typeof req.headers['x-youtube-user-agent'] === 'string' ? req.headers['x-youtube-user-agent'] : undefined,
      useAlt: req.headers['x-use-alternative-method'] === 'true',
    });
  });

  app.post("/api/audio", async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    await handleAudioRequest(req, res, {
      url: typeof body.url === 'string' ? body.url : (typeof req.query.url === 'string' ? req.query.url : undefined),
      proxy: typeof body.proxy === 'string' ? body.proxy : undefined,
      cookie: typeof body.cookie === 'string' ? body.cookie : undefined,
      userAgent: typeof body.userAgent === 'string' ? body.userAgent : undefined,
      useAlt: body.useAlternativeMethod === true,
    });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    // Express 4 wildcard catch-all for SPA
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
