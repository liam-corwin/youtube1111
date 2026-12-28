import nodeFetch from 'node-fetch';
import express from "express";
import path from "path";
import fs from "fs";
import os from "os";
import { spawn, execFileSync } from "child_process";
import { createServer as createViteServer } from "vite";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import vm from "vm";

import yts from "yt-search";
import Parser from "rss-parser";
import ytDl from 'youtube-dl-exec';
import ytdl from '@distube/ytdl-core';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { Innertube, UniversalCache, Log, Platform } from 'youtubei.js';
import { getRandomUserAgent } from './src/lib/userAgents';

Platform.shim.eval = async (data: any, env: Record<string, any>) => {
  const output = typeof data?.output === 'string' ? data.output : '';
  if (!output) {
    throw new Error('Empty player decipher script.');
  }
  const hasReturnProcess = /return\s+process\s*\(/.test(output);
  const code = hasReturnProcess
    ? `(function(){\n${output}\n})()`
    : `(function(){\n${output}\nreturn { sig: ${env?.sig ? 'typeof exportedVars?.sigFunction === "function" ? exportedVars.sigFunction(' + JSON.stringify(env.sig) + ') : undefined' : 'undefined'}, n: ${env?.n ? 'typeof exportedVars?.nFunction === "function" ? exportedVars.nFunction(' + JSON.stringify(env.n) + ') : undefined' : 'undefined'} };\n})()`;
  const sandbox = {
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    console: { log() {}, warn() {}, error() {}, info() {} },
  };
  return vm.runInNewContext(code, sandbox, { timeout: 2000 });
};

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

function isUsableBinary(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 100_000;
  } catch {
    return false;
  }
}

function isPythonScript(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, buf, 0, 64, 0);
    fs.closeSync(fd);
    const header = buf.subarray(0, bytesRead).toString('utf8');
    return header.startsWith('#!') && header.toLowerCase().includes('python');
  } catch {
    return false;
  }
}

function hasSystemPython3(): boolean {
  if (process.platform === 'win32') return false;
  try {
    execFileSync('python3', ['--version'], { stdio: 'ignore', timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

function isUsableYtDlpBinary(filePath: string, pythonAvailable: boolean): boolean {
  if (!isUsableBinary(filePath)) return false;
  if (!pythonAvailable && isPythonScript(filePath)) return false;
  return true;
}

function resolveYtDlpBinary(): string | null {
  const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const pythonAvailable = hasSystemPython3();

  const localBinPath = path.join(process.cwd(), 'bin', exeName);
  if (isUsableYtDlpBinary(localBinPath, pythonAvailable)) {
    return localBinPath;
  }

  const bundledPath = (ytDl as any)?.constants?.YOUTUBE_DL_PATH;
  if (bundledPath && isUsableYtDlpBinary(bundledPath, pythonAvailable)) {
    return bundledPath;
  }

  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    if (isUsableYtDlpBinary(candidate, pythonAvailable)) {
      return candidate;
    }
  }

  return null;
}

let ytDlpInstallPromise: Promise<string | null> | null = null;

function pickYtDlpDownloadUrl(): string {
  if (process.platform === 'win32') {
    return 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
  }
  if (process.platform === 'darwin') {
    return 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos';
  }
  // Always download standalone compiled binary on Linux (zero python3 dependency in deploy)
  return process.arch === 'arm64'
    ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64'
    : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux';
}

async function ensureYtDlpBinary(): Promise<string | null> {
  const existing = resolveYtDlpBinary();
  if (existing) return existing;

  if (ytDlpInstallPromise) return ytDlpInstallPromise;

  ytDlpInstallPromise = (async () => {
    const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
    const binDir = path.join(process.cwd(), 'bin');
    const targetPath = path.join(binDir, exeName);
    const tmpPath = `${targetPath}.tmp-${process.pid}`;
    const downloadUrl = pickYtDlpDownloadUrl();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);

    try {
      console.log(`[yt-dlp] Installing from ${downloadUrl} -> ${targetPath}`);
      fs.mkdirSync(binDir, { recursive: true });
      const res = await nodeFetch(downloadUrl, {
        redirect: 'follow',
        signal: controller.signal,
      } as any);
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      await pipeline(res.body as unknown as NodeJS.ReadableStream, fs.createWriteStream(tmpPath));
      fs.renameSync(tmpPath, targetPath);
      if (process.platform !== 'win32') {
        fs.chmodSync(targetPath, 0o755);
      }
      console.log(`[yt-dlp] Installed successfully at ${targetPath}`);
      return targetPath;
    } catch (err: any) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      console.warn(`[yt-dlp] Auto-install failed: ${err?.message || err}`);
      return null;
    } finally {
      clearTimeout(timer);
      ytDlpInstallPromise = null;
    }
  })();

  return ytDlpInstallPromise;
}

function resolveFfmpegBinary(): string | null {
  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates = [
    path.join(process.cwd(), 'node_modules', 'ffmpeg-static', exeName),
    '/usr/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
  ];
  for (const p of candidates) {
    if (isUsableBinary(p)) return p;
  }
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    if (isUsableBinary(candidate)) return candidate;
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
    lower.includes("eproto") ||
    lower.includes("ssl routines") ||
    lower.includes("ssl alert") ||
    lower.includes("ssl3_read_bytes") ||
    lower.includes("handshake") ||
    lower.includes("socket hang up") ||
    lower.includes("aborted")
  );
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

  if (!options.proxyUrl) {
    return attempt(undefined);
  }

  try {
    return await attempt(undefined);
  } catch (directErr: any) {
    console.log(`[fetch] Direct failed for ${targetUrl} (${directErr?.message || directErr}), trying proxy...`);
    try {
      return await attempt(options.proxyUrl);
    } catch (proxyErr) {
      options.onProxyFailed?.();
      throw proxyErr;
    }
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

  const cleaned = firstMeaningful.replace(/^ERROR:\s*(\[[^\]]+\]\s*[^:]+:\s*)?/i, '').trim();
  if (!cleaned || cleaned.toLowerCase() === 'ok') {
    return "YouTube did not return a downloadable audio stream for this video.";
  }
  return cleaned;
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
  const ffmpegBin = resolveFfmpegBinary();
  let ffProc: ReturnType<typeof spawn> | null = null;
  let ffDone: Promise<void> | null = null;

  const onClose = () => {
    aborted = true;
    try { if (ffProc && !ffProc.killed) ffProc.kill(); } catch {}
  };
  res.once('close', onClose);

  const writeOut = (buf: Buffer) => {
    if (aborted || res.destroyed || buf.length === 0) return;
    if (bytesWritten === 0 && !res.headersSent) {
      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Content-Disposition", `attachment; filename="audio.mp3"`);
    }
    bytesWritten += buf.length;
    res.write(buf);
  };

  if (ffmpegBin) {
    ffProc = spawn(
      ffmpegBin,
      ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-ar', '44100', '-ac', '2', '-b:a', '192k', '-f', 'mp3', 'pipe:1'],
      { shell: false, stdio: ['pipe', 'pipe', 'pipe'] }
    );
    ffProc.stdin?.on('error', () => {});
    ffProc.stdout?.on('data', writeOut);
    ffDone = new Promise<void>((resolve, reject) => {
      ffProc!.on('error', reject);
      ffProc!.on('close', () => resolve());
    });
  }

  try {
    const handleChunk = (chunk: any) => {
      if (aborted || res.destroyed) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (buf.length === 0) return;
      if (ffProc && ffProc.stdin && !ffProc.stdin.destroyed) {
        ffProc.stdin.write(buf);
      } else {
        writeOut(buf);
      }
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

    if (ffProc && ffProc.stdin && !ffProc.stdin.destroyed) {
      ffProc.stdin.end();
    }
    if (ffDone) {
      await ffDone;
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
    try { if (ffProc && !ffProc.killed) ffProc.kill(); } catch {}
  }
}

async function tryYtDlp(
  url: string,
  res: express.Response,
  opts: { proxy?: string; cookie?: string; userAgent: string }
): Promise<void> {
  const binary = resolveYtDlpBinary() || (await ensureYtDlpBinary());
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

  const ffmpegBin = resolveFfmpegBinary();

  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(binary, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      let ffProc: ReturnType<typeof spawn> | null = null;
      let stderrOutput = '';
      let bytesWritten = 0;
      let clientClosed = false;
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        res.off('close', onClose);
        if (err) reject(err);
        else resolve();
      };

      const onClose = () => {
        clientClosed = true;
        try { if (!proc.killed) proc.kill(); } catch {}
        try { if (ffProc && !ffProc.killed) ffProc.kill(); } catch {}
      };
      res.once('close', onClose);

      proc.stderr?.on('data', (chunk) => {
        stderrOutput += chunk.toString();
      });

      const writeChunk = (chunk: Buffer) => {
        if (clientClosed || res.destroyed || chunk.length === 0) return;
        if (bytesWritten === 0 && !res.headersSent) {
          res.setHeader("Content-Type", "audio/mpeg");
          res.setHeader("Content-Disposition", `attachment; filename="audio.mp3"`);
          res.setHeader("X-Audio-Source", "youtube");
        }
        bytesWritten += chunk.length;
        res.write(chunk);
      };

      if (ffmpegBin) {
        ffProc = spawn(
          ffmpegBin,
          ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-ar', '44100', '-ac', '2', '-b:a', '192k', '-f', 'mp3', 'pipe:1'],
          { shell: false, stdio: ['pipe', 'pipe', 'pipe'] }
        );
        proc.stdout?.pipe(ffProc.stdin!);
        ffProc.stdin?.on('error', () => {});
        ffProc.stdout?.on('data', writeChunk);
        ffProc.on('error', (err) => finish(err));
        ffProc.on('close', () => {
          if (clientClosed) return finish();
          if (bytesWritten > 0) {
            if (!res.writableEnded) res.end();
            return finish();
          }
          finish(new Error(stderrOutput.trim() || `yt-dlp produced no MP3 data.`));
        });
      } else {
        proc.stdout?.on('data', writeChunk);
        proc.on('close', (code) => {
          if (clientClosed) return finish();
          if (bytesWritten > 0 && (code === 0 || bytesWritten > 5000)) {
            if (!res.writableEnded) res.end();
            return finish();
          }
          finish(new Error(stderrOutput.trim() || `yt-dlp exited with code ${code} and produced no audio data.`));
        });
      }

      proc.on('error', (err) => {
        try { if (ffProc && !ffProc.killed) ffProc.kill(); } catch {}
        finish(err);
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
  const agent = opts.proxy ? createAgent(opts.proxy) : undefined;
  const cookieHeaderValue = extractCookieHeader(opts.cookie);

  for (const client of clients) {
    try {
      const info = await yt.getBasicInfo(videoId, { client });
      const status = info.playability_status?.status;
      if (status === 'OK' && info.streaming_data) {
        const adaptive = Array.isArray(info.streaming_data.adaptive_formats)
          ? info.streaming_data.adaptive_formats
          : [];
        const muxed = Array.isArray(info.streaming_data.formats)
          ? info.streaming_data.formats
          : [];

        const scoreFormat = (f: any, isAudioOnly: boolean) => {
          const directBonus = f.url ? 1_000_000_000 : 0;
          const audioOnlyBonus = isAudioOnly ? 100_000_000 : 0;
          const bitrate = Number(f.bitrate || f.average_bitrate || 0);
          return directBonus + audioOnlyBonus + bitrate;
        };

        const candidates: Array<{ format: any; type: 'audio' | 'video+audio'; score: number }> = [];
        for (const f of adaptive) {
          if (f?.has_audio && !f?.has_video && (f.url || f.signature_cipher || f.cipher)) {
            candidates.push({ format: f, type: 'audio', score: scoreFormat(f, true) });
          }
        }
        for (const f of muxed) {
          if (f?.has_audio && (f.url || f.signature_cipher || f.cipher)) {
            candidates.push({ format: f, type: 'video+audio', score: scoreFormat(f, false) });
          }
        }
        candidates.sort((a, b) => b.score - a.score);

        for (const { format, type } of candidates) {
          if (format.url) {
            try {
              const directHeaders: Record<string, string> = {
                'User-Agent': opts.userAgent,
                'Accept-Language': 'en-US,en;q=0.9',
                'Referer': 'https://www.youtube.com/',
              };
              if (cookieHeaderValue) directHeaders['Cookie'] = cookieHeaderValue;
              const ctrl = new AbortController();
              const timer = setTimeout(() => ctrl.abort(), 12000);
              try {
                const directRes = await nodeFetch(format.url, {
                  headers: directHeaders,
                  agent,
                  signal: ctrl.signal,
                } as any);
                if (directRes.ok && directRes.body) {
                  await streamToResponse(directRes.body, res);
                  return;
                }
                lastReason = `Audio stream request failed (HTTP ${directRes.status})`;
              } finally {
                clearTimeout(timer);
              }
            } catch (fetchErr: any) {
              lastReason = fetchErr?.message || lastReason;
              if (res.headersSent || res.destroyed) return;
            }
          }

          try {
            const stream = await info.download({
              itag: format.itag,
              type,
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

        if (lastReason === "Streaming data not available") {
          lastReason = "No downloadable audio format was returned by YouTube for this video.";
        }
        continue;
      }

      if (info.playability_status?.reason) {
        lastReason = info.playability_status.reason;
      } else if (status && status !== 'OK') {
        lastReason = status;
      }
    } catch (err: any) {
      lastReason = err?.message || lastReason;
      if (res.headersSent || res.destroyed) return;
    }
  }

  throw new Error(lastReason && lastReason !== 'OK' ? lastReason : "No downloadable audio format was returned by YouTube for this video.");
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
          pushUnique({
            id: vr.videoId,
            title: vr.title?.runs?.[0]?.text || vr.title?.simpleText || "Unknown Title",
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
        let continuation = collectItems(items);
        const apiKey = (html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || [])[1];
        const clientVersion = (html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || '2.20261222.00.00';

        if (continuation && apiKey && videos.length < maxVideos) {
          const startedAt = Date.now();
          let pages = 1;
          while (continuation && pages < 50 && videos.length < maxVideos && Date.now() - startedAt < 25000) {
            try {
              const contRes = await fetchWithProxyFallback(
                `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(apiKey)}`,
                {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': getRandomUserAgent(),
                    'Accept-Language': 'en-US,en;q=0.9',
                  },
                  body: JSON.stringify({
                    context: {
                      client: {
                        clientName: 'WEB',
                        clientVersion,
                        hl: 'en',
                        gl: 'US',
                      },
                    },
                    continuation,
                  }),
                  proxyUrl: options?.rawProxy,
                  timeoutMs: 6000,
                  onProxyFailed: options?.onProxyFailed,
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
              const prevCount = videos.length;
              continuation = collectItems(nextItems);
              if (videos.length === prevCount && !continuation) break;
              pages++;
            } catch {
              break;
            }
          }
        }
      }
    }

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
              const iso = entry.isoDate || entry.pubDate || '';
              const ts = iso ? Date.parse(iso) : NaN;
              const formattedDate = !Number.isNaN(ts) ? new Date(ts).toISOString().slice(0, 10) : '';
              pushUnique({
                id: idMatch[1],
                title: entry.title || "Unknown Title",
                url: `https://youtube.com/watch?v=${idMatch[1]}`,
                publishedText: formattedDate || undefined,
                publishedTs: !Number.isNaN(ts) ? ts : undefined,
              });
            }
          }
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
          const title = vr.title?.runs?.[0]?.text || vr.title?.simpleText || '';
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

          let continuation = collectPlaylistNode(parsed);
          const apiKey = (html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || [])[1];
          const clientVersion = (html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || '2.20261222.00.00';

          if (continuation && apiKey && videos.length < maxVideos) {
            const startedAt = Date.now();
            let pages = 1;
            while (continuation && pages < 50 && videos.length < maxVideos && Date.now() - startedAt < 25000) {
              try {
                const contRes = await fetchWithProxyFallback(
                  `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(apiKey)}`,
                  {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      'User-Agent': getRandomUserAgent(),
                      'Accept-Language': 'en-US,en;q=0.9',
                    },
                    body: JSON.stringify({
                      context: {
                        client: {
                          clientName: 'WEB',
                          clientVersion,
                          hl: 'en',
                          gl: 'US',
                        },
                      },
                      continuation,
                    }),
                    proxyUrl: rawProxy,
                    timeoutMs: 6000,
                    onProxyFailed,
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
                const prevCount = videos.length;
                continuation = collectPlaylistNode(nextItems);
                if (videos.length === prevCount && !continuation) break;
                pages++;
              } catch {
                break;
              }
            }
          }
        }
      }
    } catch (err) {
      console.log("[playlist-extract] HTML fetch failed, trying yt-dlp:", (err as Error).message);
    }

    // Fallback 1: yt-dlp --flat-playlist (handles YouTube Music, RD mixes, and layout changes)
    if (videos.length === 0) {
      try {
        const binary = resolveYtDlpBinary() || (await ensureYtDlpBinary());
        if (binary) {
          const args = [
            playlistUrl,
            '--dump-single-json',
            '--flat-playlist',
            '--no-warnings',
            '--quiet',
            '--no-cache-dir',
            '--socket-timeout', '10',
            '--playlist-end', String(maxVideos),
          ];
          if (rawProxy) args.push('--proxy', normalizeProxyUrl(rawProxy));

          const data: any = await new Promise((resolve, reject) => {
            const proc = spawn(binary, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
            let out = '';
            let errOut = '';
            const timer = setTimeout(() => {
              try { proc.kill(); } catch {}
              reject(new Error('Playlist extraction timed out.'));
            }, 25000);
            proc.stdout?.on('data', (c: Buffer) => { out += c.toString(); });
            proc.stderr?.on('data', (c: Buffer) => { errOut += c.toString(); });
            proc.on('error', (e) => { clearTimeout(timer); reject(e); });
            proc.on('close', () => {
              clearTimeout(timer);
              try {
                resolve(JSON.parse(out));
              } catch {
                reject(new Error(errOut.trim().split('\n')[0] || 'Could not parse playlist JSON.'));
              }
            });
          });

          playlistTitle = playlistTitle || (typeof data?.title === 'string' ? data.title : undefined);
          if (Array.isArray(data?.entries)) {
            for (const e of data.entries) {
              const id = typeof e?.id === 'string' && /^[0-9A-Za-z_-]{11}$/.test(e.id) ? e.id : '';
              const title = typeof e?.title === 'string' ? e.title : '';
              if (id && title && title !== '[Deleted video]' && title !== '[Private video]') {
                addVideo(id, title);
              }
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
        const parser = new Parser();
        const feed = await parser.parseURL(`https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`);
        playlistTitle = playlistTitle || feed.title;
        for (const entry of feed.items || []) {
          const link = entry.link || "";
          const idMatch = link.match(/v=([0-9A-Za-z_-]{11})/) || (entry.id || "").match(/yt:video:([0-9A-Za-z_-]{11})/);
          if (idMatch) {
            const iso = entry.isoDate || entry.pubDate || '';
            const ts = iso ? Date.parse(iso) : NaN;
            const formattedDate = !Number.isNaN(ts) ? new Date(ts).toISOString().slice(0, 10) : '';
            addVideo(
              idMatch[1],
              entry.title || `YouTube Video ${idMatch[1]}`,
              formattedDate || undefined,
              !Number.isNaN(ts) ? ts : undefined
            );
          }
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

  const extractVideoIdFromUrl = (parsedUrl: URL): string | null => {
    const host = parsedUrl.hostname.toLowerCase();
    if (host === 'youtu.be') {
      const seg = parsedUrl.pathname.replace(/^\/+/, '').split('/')[0];
      return /^[0-9A-Za-z_-]{11}$/.test(seg) ? seg : null;
    }
    const vParam = parsedUrl.searchParams.get('v');
    if (vParam && /^[0-9A-Za-z_-]{11}$/.test(vParam)) return vParam;
    const pathMatch = parsedUrl.pathname.match(/\/(?:shorts|embed|live|v)\/([0-9A-Za-z_-]{11})/);
    return pathMatch ? pathMatch[1] : null;
  };

  const normalizeYouTubeInputUrl = (raw: string): URL | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const candidate = /^@[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(trimmed)
      ? `https://www.youtube.com/${trimmed}`
      : trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? trimmed
        : `https://${trimmed}`;
    try {
      const parsed = new URL(candidate);
      const host = parsed.hostname.toLowerCase();
      if (host !== 'youtube.com' && !host.endsWith('.youtube.com') && host !== 'youtu.be') {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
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
    const binary = resolveYtDlpBinary() || (await ensureYtDlpBinary());
    if (!binary) return [];
    const args = [
      targetUrl,
      '--dump-single-json',
      '--flat-playlist',
      '--no-warnings',
      '--quiet',
      '--no-cache-dir',
      '--socket-timeout', '10',
      '--playlist-end', String(maxVideos),
    ];
    if (rawProxy) args.push('--proxy', normalizeProxyUrl(rawProxy));

    try {
      const data: any = await new Promise((resolve, reject) => {
        const proc = spawn(binary, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let errOut = '';
        const timer = setTimeout(() => {
          try { proc.kill(); } catch {}
          reject(new Error('Channel extraction timed out.'));
        }, 25000);
        proc.stdout?.on('data', (c: Buffer) => { out += c.toString(); });
        proc.stderr?.on('data', (c: Buffer) => { errOut += c.toString(); });
        proc.on('error', (e) => { clearTimeout(timer); reject(e); });
        proc.on('close', () => {
          clearTimeout(timer);
          try {
            resolve(JSON.parse(out));
          } catch {
            reject(new Error(errOut.trim().split('\n')[0] || 'Could not parse channel JSON.'));
          }
        });
      });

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

      const rawProxy = proxyHeader && typeof proxyHeader === 'string' ? proxyHeader.trim() : undefined;
      const onProxyFailed = () => { res.setHeader("X-Proxy-Failed", "true"); };
      const listId = parsedUrl.searchParams.get('list');
      const videoId = extractVideoIdFromUrl(parsedUrl);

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
        const video = await extractSingleVideoTitle(videoId, rawProxy);
        return res.json({ videos: [video], sourceType: 'video' });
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
        return res.status(parsed ? 404 : 500).json({ error: "No videos found for this YouTube link." });
      }

      res.json({ videos, sourceType: 'channel' });
    } catch (error) {
      console.error("Channel/playlist extract error:", error);
      res.status(500).json({ error: "Failed to extract videos" });
    }
  });

  const isSafePublicUrl = (rawUrl: string): URL | null => {
    try {
      const parsed = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      const host = parsed.hostname.toLowerCase();
      if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
      if (host === '0.0.0.0' || host === '::1' || host === '[::1]') return null;
      if (host.startsWith('[fc') || host.startsWith('[fd') || host.startsWith('[fe80')) return null;
      if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return null;
      if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return null;
      return parsed;
    } catch {
      return null;
    }
  };

  const isDirectAudioPath = (pathname: string): boolean => {
    return /\.(mp3|m4a|aac|wav|ogg|opus|flac|webm)$/i.test(pathname);
  };

  const extractYtDlpEntries = async (
    targetUrl: string,
    rawProxy?: string
  ): Promise<Array<{ id: string; title: string; url: string }>> => {
    const binary = resolveYtDlpBinary() || (await ensureYtDlpBinary());
    if (!binary) {
      throw new Error('Media extractor binary (yt-dlp) is missing on the server.');
    }
    const args = [
      targetUrl,
      '--dump-single-json',
      '--flat-playlist',
      '--no-warnings',
      '--quiet',
      '--no-cache-dir',
      '--socket-timeout', '10',
      '--playlist-end', '50',
    ];
    if (rawProxy) args.push('--proxy', normalizeProxyUrl(rawProxy));

    return await new Promise((resolve, reject) => {
      const proc = spawn(binary, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let errOut = '';
      const timer = setTimeout(() => {
        try { proc.kill(); } catch {}
        reject(new Error('Extraction timed out.'));
      }, 15000);
      proc.stdout?.on('data', (c: Buffer) => { out += c.toString(); });
      proc.stderr?.on('data', (c: Buffer) => { errOut += c.toString(); });
      proc.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.on('close', () => {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(out);
          if (Array.isArray(parsed?.entries) && parsed.entries.length > 0) {
            const list = parsed.entries
              .filter((e: any) => e && (e.title || e.id))
              .map((e: any) => ({
                id: String(e.id || e.url || Math.random().toString(36).slice(2)),
                title: String(e.title || e.id || 'Audio Track').trim(),
                url: String(e.url || e.webpage_url || targetUrl),
              }));
            return resolve(list);
          }
          if (parsed?.title || parsed?.id) {
            return resolve([{
              id: String(parsed.id || targetUrl),
              title: String(parsed.title || 'Audio Track').trim(),
              url: String(parsed.webpage_url || targetUrl),
            }]);
          }
          reject(new Error(errOut.trim().split('\n')[0] || 'No playable tracks found at this URL.'));
        } catch {
          reject(new Error(errOut.trim().split('\n')[0] || 'Could not parse metadata from URL.'));
        }
      });
    });
  };

  app.post("/api/extract-titles", async (req, res) => {
    try {
      const rawUrls = Array.isArray(req.body?.urls) ? req.body.urls : [];
      const rawProxy = typeof req.body?.proxy === 'string' ? req.body.proxy.trim() : undefined;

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
        return /^[a-z0-9-]+(\.[a-z0-9-]+)+\//i.test(s) || /^(?:www\.|m\.|music\.)?(youtube\.com|youtu\.be|soundcloud\.com|audius\.co|archive\.org|bandcamp\.com|mixcloud\.com|dailymotion\.com|vimeo\.com)/i.test(s);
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
          if (host === 'soundcloud.com' || host.endsWith('.soundcloud.com') || host === 'on.soundcloud.com') {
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
          if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') {
            const listId = parsedUrl.searchParams.get('list');
            const videoId = extractVideoIdFromUrl(parsedUrl);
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
              const video = await extractSingleVideoTitle(videoId, rawProxy);
              pushItem(video, "YouTube Video", 'video');
              if (listId) {
                const { videos, playlistTitle } = await extractPlaylistVideos(listId, rawProxy, () => {
                  proxyFailed = true;
                });
                const label = playlistTitle ? playlistTitle.trim() : `Playlist (${listId})`;
                for (const v of videos) pushItem(v, label, 'playlist');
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
          const supportedMedia =
            host.includes('bandcamp.com') ||
            host.includes('mixcloud.com') ||
            host.includes('dailymotion.com') ||
            host === 'dai.ly' ||
            host.includes('vimeo.com') ||
            host.includes('jamendo.com');
          if (supportedMedia) {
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
    req: express.Request,
    res: express.Response,
    params: {
      url?: string;
      proxy?: string;
      cookie?: string;
      userAgent?: string;
      useAlt?: boolean;
      title?: string;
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

      // If YouTube blocked/failed this video, attempt a strict title-matched fallback
      // across SoundCloud (yt-dlp + ffmpeg), Audius, and Internet Archive so users still get a real MP3.
      if (videoId && !res.headersSent && !res.destroyed) {
        try {
          const passedTitle = typeof params.title === 'string' ? params.title.trim() : '';
          const ytTitle = passedTitle && !/^YouTube Video /i.test(passedTitle)
            ? passedTitle
            : ((await extractSingleVideoTitle(videoId, finalUsedProxy ? opts.proxy : undefined))?.title || '').trim();

          const STOP_WORDS = new Set([
            'official', 'video', 'audio', 'lyrics', 'lyric', 'hd', '4k', 'mv', 'music',
            'remaster', 'remastered', 'cover', 'by', 'ft', 'feat', 'the', 'and', 'yt',
            'originally', 'groupe', 'full', 'live', 'version', 'visualizer', 'shorts',
          ]);
          const tokenize = (s: string) =>
            s
              .toLowerCase()
              .replace(/#\S+/g, ' ')
              .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
              .split(/\s+/)
              .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));

          const fullTokens = new Set(tokenize(ytTitle));
          const coreSegment = ytTitle
            .replace(/#\S+/g, ' ')
            .replace(/\([^)]*\)/g, ' ')
            .replace(/\[[^\]]*\]/g, ' ')
            .split(/[|–—]|\s+-\s+/)[0]?.trim() || '';
          const coreTokens = new Set(tokenize(coreSegment));

          const isStrongMatch = (candidateTitle: string, candidateArtist = '') => {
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
                  await streamSoundCloudAsMp3(hit.pageUrl, res, {
                    title: hit.title,
                    fileName: ytTitle,
                    proxy: finalUsedProxy ? opts.proxy : undefined,
                    userAgent: opts.userAgent,
                    sourceLabel: 'soundcloud',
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
                  await streamUrlAsMp3(`https://api.audius.co/v1/tracks/${hit.id}/stream`, res, {
                    source: 'audius',
                    title: hit.title,
                    fileName: ytTitle,
                  });
                  return;
                } catch {}
              }
            }
          }
        } catch {}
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
      title: typeof body.title === 'string' ? body.title : undefined,
    });
  });



  const cleanAudioSearchQueries = (raw: string): string[] => {
    const base = (raw || '').trim().slice(0, 200);
    if (!base) return [];
    const stripped = base
      .replace(/#\S+/g, ' ')
      .replace(/\([^)]*(?:official|video|audio|lyrics|lyric|mv|hd|4k|cover|visualizer|remastered|originally)[^)]*\)/gi, ' ')
      .replace(/\[[^\]]*(?:official|video|audio|lyrics|lyric|mv|hd|4k|cover|visualizer|remastered|originally)[^\]]*\]/gi, ' ')
      .replace(/\.mp3$/i, '')
      .replace(/\s+/g, ' ')
      .trim();

    const pipeSegment = stripped.split(/[|–—]/)[0]?.trim() || '';
    const dashSegment = pipeSegment.split(/\s+-\s+/)[0]?.trim() || '';
    const queries: string[] = [];
    for (const q of [dashSegment, pipeSegment, stripped, base]) {
      if (q && q.length >= 2 && !queries.includes(q)) {
        queries.push(q);
      }
    }
    return queries.slice(0, 3);
  };

  const safeMp3FileName = (raw: string): string => {
    const cleaned = (raw || 'audio')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    const base = cleaned || 'audio';
    return base.toLowerCase().endsWith('.mp3') ? base : `${base}.mp3`;
  };

  const encodeHeaderValue = (val: string): string => {
    return encodeURIComponent((val || '').slice(0, 200));
  };

  const streamUrlAsMp3 = async (
    targetUrl: string,
    res: express.Response,
    meta: { source: string; title: string; fileName: string; agent?: any }
  ): Promise<void> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const upstream = await nodeFetch(targetUrl, {
        headers: { 'User-Agent': getRandomUserAgent() },
        agent: meta.agent,
        signal: ctrl.signal,
      } as any);
      clearTimeout(timer);

      if (!upstream.ok || !upstream.body) {
        throw new Error(`Upstream audio returned HTTP ${upstream.status}`);
      }

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html') || contentType.includes('application/json')) {
        throw new Error(`Upstream returned non-audio content (${contentType})`);
      }

      const alreadyMp3 =
        contentType.includes('audio/mpeg') ||
        contentType.includes('audio/mp3') ||
        /\.mp3(?:$|\?)/i.test(targetUrl);
      const ffmpegBin = alreadyMp3 ? null : resolveFfmpegBinary();

      let bytesWritten = 0;
      let aborted = false;
      let ffProc: ReturnType<typeof spawn> | null = null;
      let ffDone: Promise<void> | null = null;
      const onClose = () => {
        aborted = true;
        try { if (ffProc && !ffProc.killed) ffProc.kill(); } catch {}
      };
      res.once('close', onClose);

      const writeOut = (buf: Buffer) => {
        if (aborted || res.destroyed || buf.length === 0) return;
        if (bytesWritten === 0 && !res.headersSent) {
          res.setHeader('Content-Type', 'audio/mpeg');
          res.setHeader('Content-Disposition', `attachment; filename="${safeMp3FileName(meta.fileName).replace(/"/g, '')}"`);
          res.setHeader('X-Audio-Source', meta.source);
          res.setHeader('X-Audio-Title', encodeHeaderValue(meta.title));
        }
        bytesWritten += buf.length;
        res.write(buf);
      };

      if (ffmpegBin) {
        ffProc = spawn(
          ffmpegBin,
          ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-ar', '44100', '-ac', '2', '-b:a', '192k', '-f', 'mp3', 'pipe:1'],
          { shell: false, stdio: ['pipe', 'pipe', 'pipe'] }
        );
        ffProc.stdin?.on('error', () => {});
        ffProc.stdout?.on('data', writeOut);
        ffDone = new Promise<void>((resolve, reject) => {
          ffProc!.on('error', reject);
          ffProc!.on('close', () => resolve());
        });
      }

      try {
        for await (const chunk of upstream.body as any) {
          if (aborted || res.destroyed) break;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (buf.length === 0) continue;
          if (ffProc && ffProc.stdin && !ffProc.stdin.destroyed) {
            ffProc.stdin.write(buf);
          } else {
            writeOut(buf);
          }
        }
        if (ffProc && ffProc.stdin && !ffProc.stdin.destroyed) {
          ffProc.stdin.end();
        }
        if (ffDone) {
          await ffDone;
        }
        if (bytesWritten === 0 && !aborted) {
          throw new Error('Upstream audio stream was empty.');
        }
        if (!aborted && !res.writableEnded) res.end();
      } finally {
        res.off('close', onClose);
        try { if (ffProc && !ffProc.killed) ffProc.kill(); } catch {}
      }
    } finally {
      clearTimeout(timer);
    }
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
      const hits: AudioSearchHit[] = [];
      for (const doc of docs.slice(0, limit)) {
        const id = typeof doc?.identifier === 'string' ? doc.identifier : '';
        if (!id || !/^[A-Za-z0-9._-]+$/.test(id)) continue;
        const resolved = await resolveArchiveMp3File(id);
        if (!resolved) continue;
        hits.push({
          source: 'archive',
          id,
          title: (typeof doc.title === 'string' ? doc.title : resolved.title || id).trim(),
          artist: (typeof doc.creator === 'string' ? doc.creator : resolved.creator || 'Internet Archive').trim(),
          durationSec: null,
          pageUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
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
    const binary = resolveYtDlpBinary() || (await ensureYtDlpBinary());
    if (!binary) return [];
    const args = [
      `scsearch${limit}:${query}`,
      '--dump-single-json',
      '--flat-playlist',
      '--no-warnings',
      '--quiet',
      '--no-cache-dir',
      '--socket-timeout', '8',
    ];
    return await new Promise<AudioSearchHit[]>((resolve) => {
      const proc = spawn(binary, args, { shell: false, stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      const timer = setTimeout(() => {
        try { proc.kill(); } catch {}
        resolve([]);
      }, 12000);
      proc.stdout?.on('data', (chunk: Buffer) => {
        out += chunk.toString();
      });
      proc.on('error', () => {
        clearTimeout(timer);
        resolve([]);
      });
      proc.on('close', () => {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(out);
          const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
          const hits: AudioSearchHit[] = entries
            .filter((e: any) => e && e.id && e.title && !String(e.title).toLowerCase().includes('preview') && e.url)
            .map((e: any) => ({
              source: 'soundcloud' as const,
              id: String(e.id),
              title: String(e.title).trim(),
              artist: String(e.uploader || e.channel || 'SoundCloud').trim(),
              durationSec: typeof e.duration === 'number' ? Math.round(e.duration) : null,
              pageUrl: String(e.url),
            }));
          resolve(hits);
        } catch {
          resolve([]);
        }
      });
    });
  };

  const streamSoundCloudAsMp3 = async (
    targetUrl: string,
    res: express.Response,
    meta: { title: string; fileName: string; proxy?: string; userAgent?: string; sourceLabel?: string }
  ): Promise<void> => {
    const binary = resolveYtDlpBinary() || (await ensureYtDlpBinary());
    if (!binary) {
      throw new Error('yt-dlp binary is not available on the server.');
    }

    const ytArgs = [
      targetUrl,
      '--format', 'bestaudio/best',
      '--output', '-',
      '--no-playlist',
      '--quiet',
      '--no-warnings',
      '--no-cache-dir',
      '--socket-timeout', '10',
      '--retries', '1',
      '--user-agent', meta.userAgent || getRandomUserAgent(),
    ];
    if (meta.proxy) {
      ytArgs.push('--proxy', normalizeProxyUrl(meta.proxy));
    }

    const ffmpegBin = resolveFfmpegBinary();

    await new Promise<void>((resolve, reject) => {
      const ytProc = spawn(binary, ytArgs, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      let ffProc: ReturnType<typeof spawn> | null = null;
      let stderrOut = '';
      let bytesWritten = 0;
      let clientClosed = false;
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        res.off('close', onClose);
        if (err) reject(err);
        else resolve();
      };

      const onClose = () => {
        clientClosed = true;
        try { if (!ytProc.killed) ytProc.kill(); } catch {}
        try { if (ffProc && !ffProc.killed) ffProc.kill(); } catch {}
      };
      res.once('close', onClose);

      ytProc.stderr?.on('data', (chunk: Buffer) => {
        stderrOut += chunk.toString();
      });

      const writeChunk = (chunk: Buffer) => {
        if (clientClosed || res.destroyed || chunk.length === 0) return;
        if (bytesWritten === 0 && !res.headersSent) {
          res.setHeader('Content-Type', 'audio/mpeg');
          res.setHeader('Content-Disposition', `attachment; filename="${safeMp3FileName(meta.fileName).replace(/"/g, '')}"`);
          res.setHeader('X-Audio-Source', meta.sourceLabel || 'soundcloud');
          res.setHeader('X-Audio-Title', encodeHeaderValue(meta.title));
        }
        bytesWritten += chunk.length;
        res.write(chunk);
      };

      if (ffmpegBin) {
        ffProc = spawn(
          ffmpegBin,
          ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-ar', '44100', '-ac', '2', '-b:a', '192k', '-f', 'mp3', 'pipe:1'],
          { shell: false, stdio: ['pipe', 'pipe', 'pipe'] }
        );
        ytProc.stdout?.pipe(ffProc.stdin!);
        ffProc.stdin?.on('error', () => {});
        ffProc.stdout?.on('data', writeChunk);
        ffProc.on('error', (err) => finish(err));
        ffProc.on('close', () => {
          if (clientClosed) return finish();
          if (bytesWritten > 0) {
            if (!res.writableEnded) res.end();
            return finish();
          }
          finish(new Error(stderrOut.trim() || 'SoundCloud stream produced no MP3 data.'));
        });
      } else {
        ytProc.stdout?.on('data', writeChunk);
        ytProc.on('close', (code) => {
          if (clientClosed) return finish();
          if (bytesWritten > 0 && (code === 0 || bytesWritten > 5000)) {
            if (!res.writableEnded) res.end();
            return finish();
          }
          finish(new Error(stderrOut.trim() || 'SoundCloud stream produced no audio data.'));
        });
      }

      ytProc.on('error', (err) => {
        try { if (ffProc && !ffProc.killed) ffProc.kill(); } catch {}
        finish(err);
      });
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
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const rawQuery = typeof body.query === 'string' ? body.query.trim() : '';
      const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
      const source = typeof body.source === 'string' ? body.source.trim().toLowerCase() : 'auto';
      const trackId = typeof body.trackId === 'string' ? body.trackId.trim() : '';
      const trackFile = typeof body.trackFile === 'string' ? body.trackFile.trim() : '';
      const requestedName = typeof body.fileName === 'string' && body.fileName.trim() ? body.fileName.trim() : (rawQuery || 'audio');
      const proxyHeader = typeof body.proxy === 'string' ? body.proxy.trim() : '';
      const cookieHeader = typeof body.cookie === 'string' ? body.cookie.trim() : '';
      const uaHeader = typeof body.userAgent === 'string' ? body.userAgent.trim() : getRandomUserAgent();

      if (!rawQuery && !rawUrl && !trackId) {
        return res.status(400).json({ error: 'Provide a title, query, or track ID.' });
      }

      // Direct exact-track download mode (when user selects a search result)
      if (source === 'audius' && trackId) {
        if (!/^[A-Za-z0-9]+$/.test(trackId)) {
          return res.status(400).json({ error: 'Invalid Audius track ID.' });
        }
        await streamUrlAsMp3(`https://api.audius.co/v1/tracks/${trackId}/stream`, res, {
          source: 'audius',
          title: requestedName,
          fileName: requestedName,
        });
        return;
      }

      if (source === 'archive' && trackId) {
        if (!/^[A-Za-z0-9._-]+$/.test(trackId)) {
          return res.status(400).json({ error: 'Invalid Internet Archive identifier.' });
        }
        let targetFile = trackFile;
        let resolvedTitle = requestedName;
        if (!targetFile) {
          const info = await resolveArchiveMp3File(trackId);
          if (!info) return res.status(404).json({ error: 'No MP3 file found for this Archive item.' });
          targetFile = info.file;
          resolvedTitle = info.title || resolvedTitle;
        }
        const safePath = targetFile.split('/').map(encodeURIComponent).join('/');
        await streamUrlAsMp3(`https://archive.org/download/${encodeURIComponent(trackId)}/${safePath}`, res, {
          source: 'archive',
          title: resolvedTitle,
          fileName: requestedName,
        });
        return;
      }

      if (source === 'direct' && rawUrl) {
        const safeUrl = isSafePublicUrl(rawUrl);
        if (!safeUrl) {
          return res.status(400).json({ error: 'Invalid or restricted direct audio URL.' });
        }
        await streamUrlAsMp3(safeUrl.toString(), res, {
          source: 'direct',
          title: requestedName,
          fileName: requestedName,
          agent: proxyHeader ? createAgent(proxyHeader) : undefined,
        });
        return;
      }

      if (source === 'media' && rawUrl) {
        const safeUrl = isSafePublicUrl(rawUrl);
        if (!safeUrl) {
          return res.status(400).json({ error: 'Invalid or restricted media URL.' });
        }
        await streamSoundCloudAsMp3(safeUrl.toString(), res, {
          title: requestedName,
          fileName: requestedName,
          proxy: proxyHeader || undefined,
          userAgent: uaHeader,
          sourceLabel: 'media',
        });
        return;
      }

      if (source === 'soundcloud' && rawUrl) {
        const safeUrl = isSafePublicUrl(rawUrl);
        if (!safeUrl || !(safeUrl.hostname.toLowerCase() === 'soundcloud.com' || safeUrl.hostname.toLowerCase().endsWith('.soundcloud.com') || safeUrl.hostname.toLowerCase() === 'on.soundcloud.com')) {
          return res.status(400).json({ error: 'Invalid SoundCloud URL.' });
        }
        await streamSoundCloudAsMp3(safeUrl.toString(), res, {
          title: requestedName,
          fileName: requestedName,
          proxy: proxyHeader || undefined,
          userAgent: uaHeader,
          sourceLabel: 'soundcloud',
        });
        return;
      }

      // Auto-detect exact direct URL source when source === 'auto'
      if (source === 'auto' && rawUrl) {
        const safeUrl = isSafePublicUrl(rawUrl);
        if (safeUrl) {
          const h = safeUrl.hostname.toLowerCase();
          if (isDirectAudioPath(safeUrl.pathname)) {
            await streamUrlAsMp3(safeUrl.toString(), res, {
              source: 'direct',
              title: requestedName,
              fileName: requestedName,
              agent: proxyHeader ? createAgent(proxyHeader) : undefined,
            });
            return;
          }
          if (h === 'soundcloud.com' || h.endsWith('.soundcloud.com') || h === 'on.soundcloud.com') {
            await streamSoundCloudAsMp3(safeUrl.toString(), res, {
              title: requestedName,
              fileName: requestedName,
              proxy: proxyHeader || undefined,
              userAgent: uaHeader,
            });
            return;
          }
          if (
            h.includes('bandcamp.com') ||
            h.includes('mixcloud.com') ||
            h.includes('dailymotion.com') ||
            h === 'dai.ly' ||
            h.includes('vimeo.com') ||
            h.includes('jamendo.com')
          ) {
            await streamSoundCloudAsMp3(safeUrl.toString(), res, {
              title: requestedName,
              fileName: requestedName,
              proxy: proxyHeader || undefined,
              userAgent: uaHeader,
              sourceLabel: 'media',
            });
            return;
          }
        }
      }

      // Multi-source automatic (or single-source) search + direct MP3 stream
      const queries = cleanAudioSearchQueries(rawQuery);
      const isYoutubeUrl = rawUrl ? /(?:youtube\.com|youtu\.be)/i.test(rawUrl) : false;
      const order: Array<'soundcloud' | 'audius' | 'archive' | 'youtube'> =
        source === 'soundcloud' ? ['soundcloud']
        : source === 'audius' ? ['audius']
        : source === 'archive' ? ['archive']
        : source === 'youtube' ? ['youtube']
        : isYoutubeUrl ? ['youtube', 'soundcloud', 'audius', 'archive'] : ['soundcloud', 'audius', 'archive'];

      const errors: string[] = [];

      for (const src of order) {
        if (res.headersSent || res.destroyed) return;

        if (src === 'youtube' && rawUrl) {
          try {
            const videoIdMatch = rawUrl.match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/)([0-9A-Za-z_-]{11})/);
            const videoId = videoIdMatch ? videoIdMatch[1] : null;
            const ytOpts = {
              proxy: proxyHeader || undefined,
              cookie: cookieHeader || undefined,
              userAgent: uaHeader,
            };
            try {
              await tryYtDlp(rawUrl, res, ytOpts);
              return;
            } catch (e: any) {
              if (res.headersSent || res.destroyed) return;
              if (videoId) {
                try {
                  await tryInnertube(videoId, res, ytOpts);
                  return;
                } catch (ie: any) {
                  if (res.headersSent || res.destroyed) return;
                  errors.push(`YouTube: ${classifyDownloadError(ie?.message || e?.message || 'Blocked', Boolean(proxyHeader))}`);
                }
              } else {
                errors.push(`YouTube: ${classifyDownloadError(e?.message || 'Blocked', Boolean(proxyHeader))}`);
              }
            }
          } catch (ytErr: any) {
            errors.push(`YouTube: ${ytErr?.message || 'Failed'}`);
          }
          continue;
        }

        if (src === 'soundcloud') {
          for (const q of queries) {
            if (res.headersSent || res.destroyed) return;
            const hits = await searchSoundCloudTracks(q, 5);
            for (const hit of hits.slice(0, 3)) {
              if (!hit.pageUrl) continue;
              try {
                await streamSoundCloudAsMp3(hit.pageUrl, res, {
                  title: hit.title,
                  fileName: requestedName,
                  proxy: proxyHeader || undefined,
                  userAgent: uaHeader,
                });
                return;
              } catch (scErr: any) {
                if (res.headersSent || res.destroyed) return;
                const msg = scErr?.message || '';
                if (!msg.toLowerCase().includes('drm')) {
                  errors.push(`SoundCloud: ${msg.split('\n')[0]}`);
                }
              }
            }
          }
          continue;
        }

        if (src === 'audius') {
          for (const q of queries) {
            if (res.headersSent || res.destroyed) return;
            const hits = await searchAudiusTracks(q, 4);
            for (const hit of hits.slice(0, 2)) {
              try {
                await streamUrlAsMp3(`https://api.audius.co/v1/tracks/${hit.id}/stream`, res, {
                  source: 'audius',
                  title: hit.title,
                  fileName: requestedName,
                });
                return;
              } catch (auErr: any) {
                if (res.headersSent || res.destroyed) return;
                errors.push(`Audius: ${auErr?.message || 'Failed'}`);
              }
            }
          }
          continue;
        }

        if (src === 'archive') {
          for (const q of queries) {
            if (res.headersSent || res.destroyed) return;
            const hits = await searchArchiveTracks(q, 4);
            for (const hit of hits.slice(0, 2)) {
              if (!hit.fileName) continue;
              try {
                const safePath = hit.fileName.split('/').map(encodeURIComponent).join('/');
                await streamUrlAsMp3(`https://archive.org/download/${encodeURIComponent(hit.id)}/${safePath}`, res, {
                  source: 'archive',
                  title: hit.title,
                  fileName: requestedName,
                });
                return;
              } catch (arErr: any) {
                if (res.headersSent || res.destroyed) return;
                errors.push(`Archive: ${arErr?.message || 'Failed'}`);
              }
            }
          }
          continue;
        }
      }

      if (!res.headersSent) {
        const msg = errors.length > 0
          ? `No playable MP3 found across selected sources. (${errors[0]})`
          : 'No matching MP3 found across SoundCloud, Audius, or Internet Archive.';
        res.status(404).json({ error: msg });
      }
    } catch (err: any) {
      console.error('fetch-mp3 error:', err?.message || err);
      if (!res.headersSent) {
        res.status(500).json({ error: err?.message || 'Failed to fetch MP3 file.' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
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
    void ensureYtDlpBinary();
  });
}

startServer();
