import fs from "fs";
import os from "os";
import path from "path";
import vm from "vm";
import net from "net";
import dns from "dns/promises";
import crypto from "crypto";
import { spawn, execFileSync, type ChildProcess } from "child_process";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import type express from "express";
import nodeFetch from "node-fetch";
import ytDl from "youtube-dl-exec";
import ytdl from "@distube/ytdl-core";
import { HttpsProxyAgent } from "https-proxy-agent";
import { SocksProxyAgent } from "socks-proxy-agent";
import { Innertube, UniversalCache, Log, Platform } from "youtubei.js";
import { getRandomUserAgent } from "../src/lib/userAgents";

// --- Constants ---------------------------------------------------------------

export type AudioQualityPreset = "mp3_best" | "mp3_medium" | "mp3_low";

const MP3_BITRATES: Record<AudioQualityPreset, string> = {
  mp3_best: "320k",
  mp3_medium: "192k",
  mp3_low: "128k",
};

const MAX_STDERR_BYTES = 8 * 1024;
const MAX_COOKIE_BYTES = 256 * 1024;
const MAX_TEMP_MEDIA_BYTES = 150 * 1024 * 1024;
const STREAM_IDLE_TIMEOUT_MS = 35_000;
const PROCESS_KILL_GRACE_MS = 1_500;
const MIN_VALID_AUDIO_BYTES = 1_024;
const ALLOWED_PROXY_PROTOCOLS = new Set([
  "http:",
  "https:",
  "socks:",
  "socks4:",
  "socks4a:",
  "socks5:",
  "socks5h:",
]);

// --- Innertube runtime setup -------------------------------------------------

let innertubeConfigured = false;
export function configureInnertubeRuntime(): void {
  if (innertubeConfigured) return;
  innertubeConfigured = true;

  Platform.shim.eval = async (data: any, env: Record<string, any>) => {
    const output = typeof data?.output === "string" ? data.output : "";
    if (!output) {
      throw new Error("Empty player decipher script.");
    }
    const hasReturnProcess = /return\s+process\s*\(/.test(output);
    const code = hasReturnProcess
      ? `(function(){\n${output}\n})()`
      : `(function(){\n${output}\nreturn { sig: ${
          env?.sig
            ? 'typeof exportedVars?.sigFunction === "function" ? exportedVars.sigFunction(' +
              JSON.stringify(env.sig) +
              ") : undefined"
            : "undefined"
        }, n: ${
          env?.n
            ? 'typeof exportedVars?.nFunction === "function" ? exportedVars.nFunction(' +
              JSON.stringify(env.n) +
              ") : undefined"
            : "undefined"
        } };\n})()`;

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
}

// --- Format, URL, Header & Proxy helpers -------------------------------------

export function normalizeAudioFormat(raw?: unknown): AudioQualityPreset {
  if (typeof raw !== "string") return "mp3_medium";
  const key = raw.trim().toLowerCase();
  if (key === "mp3_best" || key === "best" || key === "320" || key === "320k") return "mp3_best";
  if (key === "mp3_low" || key === "low" || key === "128" || key === "128k") return "mp3_low";
  return "mp3_medium";
}

export function getBitrateForFormat(format?: AudioQualityPreset): string {
  return MP3_BITRATES[format || "mp3_medium"] || "192k";
}

export function normalizeProxyUrl(proxyUrl: string): string {
  const trimmed = proxyUrl.trim();
  if (!trimmed) return "";
  return trimmed.includes("://") ? trimmed : `http://${trimmed}`;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const ver = net.isIP(clean);
  if (ver === 4) {
    const parts = clean.split(".").map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
    if (a === 198 && b === 51 && parts[2] === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && parts[2] === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (ver === 6) {
    if (clean === "::" || clean === "::1") return true;
    if (clean.startsWith("fc") || clean.startsWith("fd")) return true; // Unique local
    if (clean.startsWith("fe8") || clean.startsWith("fe9") || clean.startsWith("fea") || clean.startsWith("feb")) return true; // Link-local fe80::/10
    if (clean.startsWith("ff")) return true; // Multicast
    if (clean.startsWith("::ffff:")) {
      const mapped = clean.slice("::ffff:".length);
      if (net.isIPv4(mapped)) return isPrivateOrReservedIp(mapped);
      const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateOrReservedIp(ipv4);
      }
      return true;
    }
    return false;
  }
  return false;
}

function isRestrictedHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  if (net.isIP(host)) {
    return isPrivateOrReservedIp(host);
  }
  return false;
}

export function isValidProxyUrl(proxyUrl: string): boolean {
  try {
    const parsed = new URL(normalizeProxyUrl(proxyUrl));
    if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) return false;
    if (isRestrictedHostname(parsed.hostname)) return false;
    if (parsed.port) {
      const portNum = Number(parsed.port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function assertSafePublicProxyWithDns(proxyUrl: string): Promise<string> {
  if (!isValidProxyUrl(proxyUrl)) {
    throw new Error("Invalid or restricted proxy URL format");
  }
  const normalized = normalizeProxyUrl(proxyUrl);
  const parsed = new URL(normalized);
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!net.isIP(cleanHost)) {
    try {
      const records = await dns.lookup(cleanHost, { all: true });
      if (records.some((r) => isPrivateOrReservedIp(r.address))) {
        throw new Error("Invalid or restricted proxy URL format");
      }
    } catch (err: any) {
      if (err?.message === "Invalid or restricted proxy URL format") throw err;
    }
  }
  return normalized;
}

export function sanitizeHeaderValue(raw: string, maxLen = 512): string {
  return (raw || "").replace(/[\r\n\0]+/g, " ").trim().slice(0, maxLen);
}

export function createAgent(proxyUrl: string) {
  const normalized = normalizeProxyUrl(proxyUrl);
  if (
    normalized.startsWith("socks4://") ||
    normalized.startsWith("socks4a://") ||
    normalized.startsWith("socks5://") ||
    normalized.startsWith("socks5h://") ||
    normalized.startsWith("socks://")
  ) {
    return new SocksProxyAgent(normalized);
  }
  return new HttpsProxyAgent(normalized);
}

export function isSafePublicUrl(rawUrl: string): URL | null {
  try {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (isRestrictedHostname(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function assertSafePublicUrlWithDns(rawUrl: string): Promise<URL> {
  const parsed = isSafePublicUrl(rawUrl);
  if (!parsed) {
    throw new Error("Invalid or restricted audio URL.");
  }
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!net.isIP(cleanHost)) {
    try {
      const records = await dns.lookup(cleanHost, { all: true });
      if (records.some((r) => isPrivateOrReservedIp(r.address))) {
        throw new Error("Invalid or restricted audio URL.");
      }
    } catch (err: any) {
      if (err?.message === "Invalid or restricted audio URL.") throw err;
    }
  }
  return parsed;
}

export function isYouTubeHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "youtube.com" ||
    host.endsWith(".youtube.com") ||
    host === "youtube-nocookie.com" ||
    host.endsWith(".youtube-nocookie.com") ||
    host === "youtu.be"
  );
}

export function isSoundCloudHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "soundcloud.com" || host.endsWith(".soundcloud.com") || host === "on.soundcloud.com";
}

export function isDirectAudioPath(pathname: string): boolean {
  return /\.(mp3|m4a|aac|wav|ogg|opus|flac|webm)$/i.test(pathname);
}

export function isSupportedMediaHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host.includes("bandcamp.com") ||
    host.includes("mixcloud.com") ||
    host.includes("dailymotion.com") ||
    host === "dai.ly" ||
    host.includes("vimeo.com") ||
    host.includes("jamendo.com")
  );
}

export function normalizeYouTubeInputUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^@[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(trimmed)
    ? `https://www.youtube.com/${trimmed}`
    : trimmed.startsWith("http://") || trimmed.startsWith("https://")
      ? trimmed
      : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    return isYouTubeHost(parsed.hostname) ? parsed : null;
  } catch {
    return null;
  }
}

export function extractYouTubeVideoId(url: string): string | null {
  try {
    const trimmed = url.trim();
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase();
    if (host === "youtu.be") {
      const seg = parsed.pathname.replace(/^\/+/, "").split("/")[0];
      if (/^[0-9A-Za-z_-]{11}$/.test(seg)) return seg;
    }
    if (isYouTubeHost(host)) {
      const vParam = parsed.searchParams.get("v");
      if (vParam && /^[0-9A-Za-z_-]{11}$/.test(vParam)) return vParam;
      const pathMatch = parsed.pathname.match(/\/(?:shorts|embed|live|v)\/([0-9A-Za-z_-]{11})/);
      if (pathMatch) return pathMatch[1];
    }
  } catch {}
  const match = url.match(/(?:[?&]v=|youtu\.be\/|\/embed\/|\/shorts\/|\/live\/|\/v\/)([0-9A-Za-z_-]{11})/);
  return match ? match[1] : null;
}

export function safeMp3FileName(raw: string): string {
  const cleaned = (raw || "audio")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  const base = cleaned || "audio";
  return base.toLowerCase().endsWith(".mp3") ? base : `${base}.mp3`;
}

export function encodeHeaderValue(val: string): string {
  return encodeURIComponent((val || "").slice(0, 200));
}

export function decodeCookieHeader(raw: string, encoding?: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (encoding === "uri") {
    try {
      return decodeURIComponent(trimmed).trim();
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export function extractCookieHeader(rawCookie?: string): string | undefined {
  if (!rawCookie) return undefined;
  const trimmed = rawCookie.trim();
  if (!trimmed) return undefined;

  const isNetscape = trimmed.includes("\t") || trimmed.includes("# Netscape") || trimmed.includes("\n");
  if (!isNetscape) return trimmed;

  const pairs: string[] = [];
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || (line.startsWith("#") && !line.startsWith("#HttpOnly_"))) continue;
    const cleaned = line.startsWith("#HttpOnly_") ? line.slice("#HttpOnly_".length) : line;
    const parts = cleaned.split("\t");
    if (parts.length < 7) continue;
    const domain = parts[0].toLowerCase();
    const name = parts[5].trim();
    const value = parts[6].trim();
    if (!name) continue;
    if (domain.includes("youtube.com") || domain.includes("google.com")) {
      pairs.push(`${name}=${value}`);
    }
  }
  return pairs.length > 0 ? pairs.join("; ") : undefined;
}

// --- Binary resolution (standalone yt-dlp + ffmpeg-static) -------------------

function isUsableBinary(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 100_000;
  } catch {
    return false;
  }
}

function isPythonScript(filePath: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, buf, 0, 64, 0);
    const header = buf.subarray(0, bytesRead).toString("utf8");
    return header.startsWith("#!") && header.toLowerCase().includes("python");
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function hasSystemPython3(): boolean {
  if (process.platform === "win32") return false;
  try {
    execFileSync("python3", ["--version"], { stdio: "ignore", timeout: 2000 });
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

export function resolveYtDlpBinary(): string | null {
  const exeName = process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp";
  const pythonAvailable = hasSystemPython3();

  const localBinPath = path.join(process.cwd(), "bin", exeName);
  if (isUsableYtDlpBinary(localBinPath, pythonAvailable)) return localBinPath;

  const bundledPath = (ytDl as any)?.constants?.YOUTUBE_DL_PATH;
  if (bundledPath && isUsableYtDlpBinary(bundledPath, pythonAvailable)) return bundledPath;

  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    if (isUsableYtDlpBinary(candidate, pythonAvailable)) return candidate;
  }
  return null;
}

function pickYtDlpDownloadUrl(): string {
  if (process.platform === "win32") {
    return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
  }
  if (process.platform === "darwin") {
    return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos";
  }
  // Standalone ELF binary on Linux (zero python3 dependency in deploy)
  return process.arch === "arm64"
    ? "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64"
    : "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux";
}

let ytDlpInstallPromise: Promise<string | null> | null = null;

export async function ensureYtDlpBinary(): Promise<string | null> {
  const existing = resolveYtDlpBinary();
  if (existing) return existing;
  if (ytDlpInstallPromise) return ytDlpInstallPromise;

  ytDlpInstallPromise = (async () => {
    const exeName = process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp";
    const binDir = path.join(process.cwd(), "bin");
    const targetPath = path.join(binDir, exeName);
    const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
    const downloadUrl = pickYtDlpDownloadUrl();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);

    try {
      console.log(`[yt-dlp] Installing standalone binary -> ${targetPath}`);
      fs.mkdirSync(binDir, { recursive: true });
      const res = await nodeFetch(downloadUrl, {
        redirect: "follow",
        signal: controller.signal,
      } as any);
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      await pipeline(res.body as unknown as NodeJS.ReadableStream, fs.createWriteStream(tmpPath));
      fs.renameSync(tmpPath, targetPath);
      if (process.platform !== "win32") {
        fs.chmodSync(targetPath, 0o755);
      }
      console.log(`[yt-dlp] Ready at ${targetPath}`);
      return targetPath;
    } catch (err: any) {
      safeUnlink(tmpPath);
      console.warn(`[yt-dlp] Auto-install failed: ${err?.message || err}`);
      return null;
    } finally {
      clearTimeout(timer);
      ytDlpInstallPromise = null;
    }
  })();

  return ytDlpInstallPromise;
}

export function resolveFfmpegBinary(): string | null {
  const exeName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const candidates = [
    path.join(process.cwd(), "node_modules", "ffmpeg-static", exeName),
    "/usr/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
  ];
  for (const p of candidates) {
    if (isUsableBinary(p)) return p;
  }
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    if (isUsableBinary(candidate)) return candidate;
  }
  return null;
}

// --- Error classification ----------------------------------------------------

export function isProxyConnectionError(raw: string): boolean {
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

export interface ClassifiedError {
  message: string;
  status: number;
  code: string;
}

export function classifyDownloadErrorDetails(raw: string, usedProxy = false): ClassifiedError {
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
      return {
        message: "Proxy error: Failed to connect through the configured proxy.",
        status: 502,
        code: "PROXY_ERROR",
      };
    }
    return {
      message: "Connection timed out or dropped while fetching audio. Please try again.",
      status: 502,
      code: "UPSTREAM_NETWORK_ERROR",
    };
  }

  if (
    lower.includes("403") ||
    lower.includes("confirm you’re not a bot") ||
    lower.includes("confirm you're not a bot") ||
    lower.includes("sign in to confirm") ||
    lower.includes("login_required")
  ) {
    return {
      message: "YouTube bot detection triggered. Upload cookies.txt or add a working proxy in Settings.",
      status: 403,
      code: "BOT_CHECK",
    };
  }

  if (lower.includes("429") || lower.includes("too many requests")) {
    return {
      message: "Rate limit reached. Wait a moment or rotate your proxy and User-Agent.",
      status: 429,
      code: "RATE_LIMITED",
    };
  }

  if (
    lower.includes("video unavailable") ||
    lower.includes("private video") ||
    lower.includes("unplayable") ||
    lower.includes("age-restricted") ||
    lower.includes("has been removed")
  ) {
    return {
      message: "This video is unavailable, private, or age-restricted.",
      status: 404,
      code: "UNAVAILABLE",
    };
  }

  if (lower.includes("drm protected")) {
    return {
      message: "This audio stream is DRM protected and cannot be converted.",
      status: 403,
      code: "DRM_PROTECTED",
    };
  }

  if (lower.includes("enoent") || lower.includes("binary not found")) {
    return {
      message: "Media extractor binary (yt-dlp) is missing on the server and fallback extractors failed.",
      status: 500,
      code: "MISSING_BINARY",
    };
  }

  if (lower.includes("no such format found") || lower.includes("no downloadable audio format")) {
    return {
      message: "No downloadable audio format was returned for this link.",
      status: 404,
      code: "NO_FORMAT",
    };
  }

  if (lower.includes("no valid url to decipher")) {
    return {
      message: "YouTube returned an undecipherable stream URL. Add cookies or a working proxy in Settings.",
      status: 502,
      code: "CIPHER_ERROR",
    };
  }

  if (lower.includes("error when parsing watch.html") || lower.includes("could not parse")) {
    return {
      message: "YouTube changed its page format or blocked the request. Try again or add cookies/proxy.",
      status: 502,
      code: "PARSE_ERROR",
    };
  }

  const firstMeaningful =
    msg
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) || "Failed to download audio";

  const cleaned = firstMeaningful.replace(/^ERROR:\s*(\[[^\]]+\]\s*[^:]+:\s*)?/i, "").trim();
  return {
    message: !cleaned || cleaned.toLowerCase() === "ok"
      ? "No downloadable audio stream was returned for this video."
      : cleaned,
    status: 500,
    code: "DOWNLOAD_FAILED",
  };
}

export function classifyDownloadError(raw: string, usedProxy = false): string {
  return classifyDownloadErrorDetails(raw, usedProxy).message;
}

export function getErrorPriority(raw: string): number {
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
  if (isProxyConnectionError(lower)) return 90;
  if (
    lower.includes("video unavailable") ||
    lower.includes("private video") ||
    lower.includes("unplayable") ||
    lower.includes("age-restricted")
  ) {
    return 80;
  }
  if (lower.includes("429") || lower.includes("too many requests")) return 70;
  if (
    lower.includes("error when parsing watch.html") ||
    lower.includes("no such format found") ||
    lower.includes("no valid url to decipher")
  ) {
    return 20;
  }
  if (lower.includes("enoent") || lower.includes("binary not found")) return 10;
  return 50;
}

// --- Low-level safe process, file, and backpressure helpers ------------------

function safeUnlink(filePath: string | null | undefined): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {}
}

function appendBounded(current: string, chunk: Buffer | string): string {
  const next = current + chunk.toString();
  if (next.length <= MAX_STDERR_BYTES) return next;
  return next.slice(next.length - MAX_STDERR_BYTES);
}

export function terminateProcess(proc: ChildProcess | null): void {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  try {
    proc.kill("SIGTERM");
  } catch {
    return;
  }
  const killTimer = setTimeout(() => {
    try {
      if (proc.exitCode === null) proc.kill("SIGKILL");
    } catch {}
  }, PROCESS_KILL_GRACE_MS);
  if (typeof killTimer.unref === "function") killTimer.unref();
}

function writeTempCookieFile(rawCookie?: string): { filePath: string | null; cookieHeader: string | null } {
  if (!rawCookie) return { filePath: null, cookieHeader: null };
  if (Buffer.byteLength(rawCookie, "utf8") > MAX_COOKIE_BYTES) {
    return { filePath: null, cookieHeader: null };
  }
  const trimmed = rawCookie.trim();
  if (!trimmed) return { filePath: null, cookieHeader: null };

  const looksNetscape = trimmed.includes("\t") || trimmed.includes("# Netscape") || trimmed.includes("\n");
  if (!looksNetscape) {
    return { filePath: null, cookieHeader: trimmed };
  }

  let normalized = trimmed.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.startsWith("# Netscape")) {
    normalized = `# Netscape HTTP Cookie File\n${normalized}`;
  }
  if (!normalized.endsWith("\n")) {
    normalized += "\n";
  }

  const filePath = path.join(os.tmpdir(), `yt-cookies-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.txt`);
  fs.writeFileSync(filePath, normalized, { encoding: "utf8", mode: 0o600 });
  return { filePath, cookieHeader: null };
}

function createTempMediaPath(ext = "media"): string {
  return path.join(os.tmpdir(), `dl-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`);
}

function buildFfmpegArgs(opts: {
  input: string;
  bitrate: string;
  title?: string;
  artist?: string;
}): string[] {
  const args = [
    "-hide_banner",
    "-loglevel", "error",
    "-i", opts.input,
    "-vn",
    "-map_metadata", "-1",
    "-ar", "44100",
    "-ac", "2",
    "-c:a", "libmp3lame",
    "-b:a", opts.bitrate,
    "-id3v2_version", "3",
  ];
  const cleanTitle = (opts.title || "").replace(/[\r\n\0]/g, " ").trim().slice(0, 180);
  const cleanArtist = (opts.artist || "").replace(/[\r\n\0]/g, " ").trim().slice(0, 180);
  if (cleanTitle) args.push("-metadata", `title=${cleanTitle}`);
  if (cleanArtist) args.push("-metadata", `artist=${cleanArtist}`);
  args.push("-f", "mp3", "pipe:1");
  return args;
}

function setMp3Headers(
  res: express.Response,
  meta: { fileName: string; source: string; title?: string }
): void {
  if (res.headersSent || res.destroyed) return;
  const safeName = safeMp3FileName(meta.fileName).replace(/["\r\n]/g, "");
  const asciiFallbackRaw = safeName
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/[_ ]+/g, " ")
    .trim();
  const asciiFallback = asciiFallbackRaw && asciiFallbackRaw !== ".mp3"
    ? (asciiFallbackRaw.toLowerCase().endsWith(".mp3") ? asciiFallbackRaw : `${asciiFallbackRaw}.mp3`)
    : "audio.mp3";
  const safeSource = (meta.source || "audio").replace(/[^\x20-\x7e]/g, "").slice(0, 64) || "audio";

  res.setHeader("Content-Type", "audio/mpeg");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
  );
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Audio-Source", safeSource);
  if (meta.title) {
    res.setHeader("X-Audio-Title", encodeHeaderValue(meta.title));
  }
}

async function writeChunkWithBackpressure(
  target: NodeJS.WritableStream,
  chunk: Buffer,
  isAborted: () => boolean
): Promise<boolean> {
  if (isAborted() || (target as any).destroyed || chunk.length === 0) return false;
  const ok = target.write(chunk);
  if (!ok && !isAborted() && !(target as any).destroyed) {
    await new Promise<void>((resolve) => {
      const done = () => {
        target.off("drain", done);
        target.off("close", done);
        target.off("error", done);
        resolve();
      };
      target.once("drain", done);
      target.once("close", done);
      target.once("error", done);
    });
  }
  return !isAborted() && !(target as any).destroyed;
}

// --- Unified FFmpeg conversion engine ----------------------------------------

export interface StreamOutputMeta {
  source: string;
  fileName: string;
  title?: string;
  artist?: string;
  format?: AudioQualityPreset;
  passthroughMp3?: boolean;
  onCleanup?: () => void;
}

/**
 * Unified converter: accepts any Web ReadableStream, Node Readable, or AsyncIterable,
 * optionally transcodes it to constant-bitrate MP3 via FFmpeg with real backpressure,
 * ID3v2.3 tags, idle timeout, and guaranteed cleanup.
 */
export async function streamToMp3Response(
  input: any,
  res: express.Response,
  meta: StreamOutputMeta
): Promise<number> {
  const ffmpegBin = meta.passthroughMp3 ? null : resolveFfmpegBinary();
  const bitrate = getBitrateForFormat(meta.format);

  let aborted = false;
  let headersFlushed = false;
  let bytesWritten = 0;
  let preHeaderChunks: Buffer[] = [];
  let ffProc: ChildProcess | null = null;
  let ffStderr = "";
  let ffExitCode: number | null = null;
  let ffExited = false;
  let idleTimer: NodeJS.Timeout | null = null;
  let timedOut = false;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      aborted = true;
      terminateProcess(ffProc);
      meta.onCleanup?.();
    }, STREAM_IDLE_TIMEOUT_MS);
  };

  const onClientClose = () => {
    aborted = true;
    terminateProcess(ffProc);
    meta.onCleanup?.();
  };
  res.once("close", onClientClose);
  resetIdleTimer();

  const emitToResponse = async (buf: Buffer) => {
    if (aborted || res.destroyed || buf.length === 0) return;
    bytesWritten += buf.length;
    resetIdleTimer();

    if (!headersFlushed) {
      preHeaderChunks.push(buf);
      if (bytesWritten < MIN_VALID_AUDIO_BYTES) {
        return;
      }
      headersFlushed = true;
      setMp3Headers(res, { fileName: meta.fileName, source: meta.source, title: meta.title });
      const combined = Buffer.concat(preHeaderChunks);
      preHeaderChunks = [];
      await writeChunkWithBackpressure(res, combined, () => aborted || res.destroyed);
      return;
    }

    await writeChunkWithBackpressure(res, buf, () => aborted || res.destroyed);
  };

  let ffStdoutDone: Promise<void> | null = null;
  let ffExitPromise: Promise<void> | null = null;

  try {
    if (ffmpegBin) {
      ffProc = spawn(
        ffmpegBin,
        buildFfmpegArgs({
          input: "pipe:0",
          bitrate,
          title: meta.title,
          artist: meta.artist,
        }),
        { shell: false, stdio: ["pipe", "pipe", "pipe"] }
      );

      ffProc.stdin?.on("error", () => {});
      ffProc.stderr?.on("data", (chunk: Buffer) => {
        ffStderr = appendBounded(ffStderr, chunk);
      });

      ffStdoutDone = (async () => {
        if (!ffProc?.stdout) return;
        for await (const chunk of ffProc.stdout) {
          if (aborted || res.destroyed) break;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          await emitToResponse(buf);
        }
      })();

      ffExitPromise = new Promise<void>((resolve, reject) => {
        ffProc!.on("error", (err) => {
          ffExited = true;
          reject(err);
        });
        ffProc!.on("close", (code) => {
          ffExitCode = code;
          ffExited = true;
          resolve();
        });
      });
    }

    const shouldStopInput = () =>
      aborted ||
      res.destroyed ||
      (ffProc !== null && (ffExited || Boolean(ffProc.stdin?.destroyed) || Boolean(ffProc.stdin?.writableEnded)));

    const pushInputChunk = async (chunk: any) => {
      if (shouldStopInput()) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (buf.length === 0) return;
      resetIdleTimer();
      if (ffProc && ffProc.stdin && !ffProc.stdin.destroyed && !ffProc.stdin.writableEnded) {
        await writeChunkWithBackpressure(
          ffProc.stdin,
          buf,
          () => aborted || res.destroyed || ffExited || Boolean(ffProc?.stdin?.destroyed)
        );
      } else if (!ffProc) {
        await emitToResponse(buf);
      }
    };

    if (input && typeof input.getReader === "function") {
      const reader = input.getReader();
      try {
        while (!shouldStopInput()) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) await pushInputChunk(value);
        }
      } finally {
        try {
          if (aborted || ffExited) await reader.cancel();
        } catch {}
        try { reader.releaseLock(); } catch {}
      }
    } else if (input && typeof input[Symbol.asyncIterator] === "function") {
      for await (const chunk of input) {
        if (shouldStopInput()) break;
        await pushInputChunk(chunk);
      }
    } else {
      throw new Error("Unsupported audio stream returned by extractor.");
    }

    if (ffProc?.stdin && !ffProc.stdin.destroyed) {
      ffProc.stdin.end();
    }
    if (ffExitPromise) await ffExitPromise;
    if (ffStdoutDone) await ffStdoutDone;

    if (timedOut) {
      throw new Error("Audio stream timed out while downloading/converting.");
    }

    if (!aborted && bytesWritten < MIN_VALID_AUDIO_BYTES) {
      const reason = ffStderr.trim();
      throw new Error(reason || (ffExitCode && ffExitCode !== 0 ? `FFmpeg exited with code ${ffExitCode}` : "Audio stream returned empty data."));
    }

    if (!aborted && !res.writableEnded) {
      res.end();
    }
    return bytesWritten;
  } finally {
    preHeaderChunks = [];
    if (idleTimer) clearTimeout(idleTimer);
    res.off("close", onClientClose);
    terminateProcess(ffProc);
    meta.onCleanup?.();
  }
}

/**
 * Converts a local file on disk to MP3 and streams it to the response.
 * Used as fallback when a source container (e.g. MP4/M4A with trailing moov atom) cannot be piped via stdin.
 */
async function transcodeFileToMp3Response(
  filePath: string,
  res: express.Response,
  meta: StreamOutputMeta
): Promise<number> {
  const ffmpegBin = resolveFfmpegBinary();
  if (!ffmpegBin) {
    // Pass raw file if FFmpeg is unavailable
    const stream = fs.createReadStream(filePath);
    return streamToMp3Response(stream, res, { ...meta, passthroughMp3: true });
  }

  const bitrate = getBitrateForFormat(meta.format);
  let aborted = false;
  let headersFlushed = false;
  let bytesWritten = 0;
  let preHeaderChunks: Buffer[] = [];
  let stderrOut = "";
  let ffProc: ChildProcess | null = null;
  let idleTimer: NodeJS.Timeout | null = null;
  let timedOut = false;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      aborted = true;
      terminateProcess(ffProc);
    }, STREAM_IDLE_TIMEOUT_MS);
  };

  const onClose = () => {
    aborted = true;
    terminateProcess(ffProc);
  };
  res.once("close", onClose);
  resetIdleTimer();

  try {
    ffProc = spawn(
      ffmpegBin,
      buildFfmpegArgs({ input: filePath, bitrate, title: meta.title, artist: meta.artist }),
      { shell: false, stdio: ["ignore", "pipe", "pipe"] }
    );
    ffProc.stderr?.on("data", (chunk: Buffer) => {
      stderrOut = appendBounded(stderrOut, chunk);
    });

    const exitPromise = new Promise<number | null>((resolve, reject) => {
      ffProc!.on("error", reject);
      ffProc!.on("close", (code) => resolve(code));
    });

    if (ffProc.stdout) {
      for await (const chunk of ffProc.stdout) {
        if (aborted || res.destroyed) break;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (buf.length === 0) continue;
        bytesWritten += buf.length;
        resetIdleTimer();

        if (!headersFlushed) {
          preHeaderChunks.push(buf);
          if (bytesWritten < MIN_VALID_AUDIO_BYTES) continue;
          headersFlushed = true;
          setMp3Headers(res, { fileName: meta.fileName, source: meta.source, title: meta.title });
          const combined = Buffer.concat(preHeaderChunks);
          preHeaderChunks = [];
          await writeChunkWithBackpressure(res, combined, () => aborted || res.destroyed);
          continue;
        }

        await writeChunkWithBackpressure(res, buf, () => aborted || res.destroyed);
      }
    }

    const code = await exitPromise;
    if (timedOut) {
      throw new Error("MP3 conversion timed out.");
    }
    if (!aborted && bytesWritten < MIN_VALID_AUDIO_BYTES) {
      throw new Error(stderrOut.trim() || `FFmpeg exited with code ${code}`);
    }
    if (!aborted && !res.writableEnded) {
      res.end();
    }
    return bytesWritten;
  } finally {
    preHeaderChunks = [];
    if (idleTimer) clearTimeout(idleTimer);
    res.off("close", onClose);
    terminateProcess(ffProc);
  }
}

// --- Extractor 1: Direct HTTP(S) audio URL -> MP3 ----------------------------

export async function streamHttpUrlAsMp3(
  targetUrl: string,
  res: express.Response,
  meta: {
    source: string;
    title: string;
    artist?: string;
    fileName: string;
    format?: AudioQualityPreset;
    agent?: any;
  }
): Promise<void> {
  let currentUrl = (await assertSafePublicUrlWithDns(targetUrl)).toString();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);

  try {
    let upstream: any = null;
    for (let hops = 0; hops < 5; hops++) {
      const attemptRes = await nodeFetch(currentUrl, {
        headers: { "User-Agent": getRandomUserAgent() },
        agent: meta.agent,
        redirect: "manual",
        signal: ctrl.signal,
      } as any);

      if (attemptRes.status >= 300 && attemptRes.status < 400) {
        const location = attemptRes.headers.get("location");
        try { attemptRes.body?.destroy?.(); } catch {}
        if (!location) {
          throw new Error(`Upstream redirect missing Location (HTTP ${attemptRes.status})`);
        }
        const resolvedRedirect = new URL(location, currentUrl).toString();
        currentUrl = (await assertSafePublicUrlWithDns(resolvedRedirect)).toString();
        continue;
      }

      upstream = attemptRes;
      break;
    }
    clearTimeout(timer);

    if (!upstream) {
      throw new Error("Too many redirects while fetching audio.");
    }
    if (!upstream.ok || !upstream.body) {
      throw new Error(`Upstream audio returned HTTP ${upstream.status}`);
    }

    const finalParsed = new URL(currentUrl);
    const contentType = (upstream.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/html") || contentType.includes("application/json")) {
      throw new Error(`Upstream returned non-audio content (${contentType})`);
    }

    const isMp3Content = contentType.includes("audio/mpeg") || contentType.includes("audio/mp3");
    const isMp3Ext = /\.mp3(?:$|\?)/i.test(finalParsed.pathname + finalParsed.search);
    // Pass existing MP3 straight through unless the user specifically asked for a lower bitrate transcode
    const wantsTranscode = meta.format === "mp3_low";
    const passthroughMp3 = (isMp3Content || (isMp3Ext && !contentType.includes("mp4") && !contentType.includes("webm"))) && !wantsTranscode;

    await streamToMp3Response(upstream.body, res, {
      source: meta.source,
      fileName: meta.fileName,
      title: meta.title,
      artist: meta.artist,
      format: meta.format,
      passthroughMp3,
      onCleanup: () => {
        try { ctrl.abort(); } catch {}
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

// --- Extractor 2: yt-dlp (YouTube, SoundCloud, Bandcamp, etc.) -> MP3 --------

export interface ExtractorOptions {
  proxy?: string;
  cookie?: string;
  userAgent: string;
  format?: AudioQualityPreset;
  title?: string;
  artist?: string;
  fileName?: string;
  sourceLabel?: string;
}

function buildYtDlpArgs(
  url: string,
  opts: ExtractorOptions,
  outputTarget: string,
  cookieInfo: { filePath: string | null; cookieHeader: string | null },
  preferYouTubeHeaders: boolean
): string[] {
  const cleanUA = sanitizeHeaderValue(opts.userAgent || getRandomUserAgent(), 300);
  const args = [
    "--format", "bestaudio[ext=webm]/bestaudio[acodec=opus]/bestaudio/best",
    "--output", outputTarget,
    "--no-playlist",
    "--quiet",
    "--no-warnings",
    "--no-cache-dir",
    "--geo-bypass",
    "--socket-timeout", opts.proxy ? "10" : "15",
    "--retries", opts.proxy ? "1" : "2",
    "--user-agent", cleanUA,
  ];

  if (preferYouTubeHeaders) {
    args.push(
      "--js-runtimes", "node",
      "--add-header", "Accept-Language:en-US,en;q=0.9",
      "--add-header", "Referer:https://www.youtube.com/",
      "--add-header", "Origin:https://www.youtube.com"
    );
  }

  if (opts.proxy) {
    args.push("--proxy", normalizeProxyUrl(opts.proxy));
  }

  if (cookieInfo.filePath) {
    args.push("--cookies", cookieInfo.filePath);
  } else if (cookieInfo.cookieHeader) {
    const cleanCookie = sanitizeHeaderValue(cookieInfo.cookieHeader, 8192);
    if (cleanCookie) {
      args.push("--add-header", `Cookie:${cleanCookie}`);
    }
  }

  // Always terminate options before passing the URL
  args.push("--", url);
  return args;
}

async function runYtDlpToTempFile(
  binary: string,
  url: string,
  opts: ExtractorOptions,
  cookieInfo: { filePath: string | null; cookieHeader: string | null },
  preferYouTubeHeaders: boolean
): Promise<string> {
  const tempPath = createTempMediaPath("partaudio");
  const args = buildYtDlpArgs(url, opts, tempPath, cookieInfo, preferYouTubeHeaders);
  args.push("--no-part", "--max-filesize", String(MAX_TEMP_MEDIA_BYTES));

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(binary, args, { shell: false, stdio: ["ignore", "ignore", "pipe"] });
    let stderrOut = "";
    const timer = setTimeout(() => {
      terminateProcess(proc);
      reject(new Error("yt-dlp download timed out."));
    }, 60_000);

    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrOut = appendBounded(stderrOut, chunk);
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      try {
        const stat = fs.statSync(tempPath);
        if (stat.isFile() && stat.size >= MIN_VALID_AUDIO_BYTES) {
          return resolve();
        }
      } catch {}
      reject(new Error(stderrOut.trim() || `yt-dlp exited with code ${code} and produced no file.`));
    });
  }).catch((err) => {
    safeUnlink(tempPath);
    throw err;
  });

  return tempPath;
}

export async function downloadWithYtDlpAsMp3(
  url: string,
  res: express.Response,
  opts: ExtractorOptions
): Promise<void> {
  const binary = resolveYtDlpBinary() || (await ensureYtDlpBinary());
  if (!binary) {
    throw new Error("yt-dlp binary not found (ENOENT)");
  }

  const parsedUrl = await assertSafePublicUrlWithDns(url).catch(() => null);
  if (!parsedUrl) {
    throw new Error("Invalid or restricted URL.");
  }
  if (opts.proxy) {
    await assertSafePublicProxyWithDns(opts.proxy);
  }

  const host = parsedUrl.hostname.toLowerCase();
  const isYouTube = host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be";
  const sourceLabel = opts.sourceLabel || (isYouTube ? "youtube" : "media");
  const cookieInfo = writeTempCookieFile(opts.cookie);
  const fileName = opts.fileName || opts.title || "audio";

  console.log(`[yt-dlp] Downloading (${sourceLabel}) ${parsedUrl.toString()} via ${opts.proxy ? normalizeProxyUrl(opts.proxy) : "Direct"}`);

  try {
    const args = buildYtDlpArgs(parsedUrl.toString(), opts, "-", cookieInfo, isYouTube);
    const ytProc = spawn(binary, args, { shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let ytStderr = "";
    let ytExitCode: number | null = null;
    ytProc.stderr?.on("data", (chunk: Buffer) => {
      ytStderr = appendBounded(ytStderr, chunk);
    });
    const ytExit = new Promise<void>((resolve) => {
      ytProc.on("close", (code) => {
        ytExitCode = code;
        resolve();
      });
      ytProc.on("error", () => resolve());
    });

    try {
      await streamToMp3Response(ytProc.stdout, res, {
        source: sourceLabel,
        fileName,
        title: opts.title,
        artist: opts.artist,
        format: opts.format,
        onCleanup: () => terminateProcess(ytProc),
      });
      await ytExit;
      return;
    } catch (streamErr: any) {
      terminateProcess(ytProc);
      await ytExit;

      if (res.headersSent || res.destroyed) return;

      const combinedErr = `${ytStderr}\n${streamErr?.message || ""}`.toLowerCase();
      const shouldRetryViaTempFile =
        !isProxyConnectionError(combinedErr) &&
        !combinedErr.includes("sign in to confirm") &&
        !combinedErr.includes("confirm you") &&
        !combinedErr.includes("unavailable") &&
        !combinedErr.includes("private video") &&
        !combinedErr.includes("drm protected") &&
        (
          combinedErr.includes("moov atom") ||
          combinedErr.includes("invalid data found") ||
          combinedErr.includes("ffmpeg exited") ||
          combinedErr.includes("empty data")
        );

      if (!shouldRetryViaTempFile) {
        const msg = ytStderr.trim() || streamErr?.message || `yt-dlp exited with code ${ytExitCode}`;
        throw new Error(msg);
      }

      // Fallback: download to temp file then transcode cleanly (handles unseekable MP4/M4A containers)
      console.log(`[yt-dlp] Pipe conversion failed, retrying via temp file for ${parsedUrl.toString()}`);
      const tempPath = await runYtDlpToTempFile(binary, parsedUrl.toString(), opts, cookieInfo, isYouTube);
      try {
        await transcodeFileToMp3Response(tempPath, res, {
          source: sourceLabel,
          fileName,
          title: opts.title,
          artist: opts.artist,
          format: opts.format,
        });
      } finally {
        safeUnlink(tempPath);
      }
    }
  } finally {
    safeUnlink(cookieInfo.filePath);
  }
}

// --- Extractor 3: Innertube (youtubei.js) -> MP3 -----------------------------

function createProxyFetch(proxyUrl?: string, defaultUserAgent?: string, cookie?: string) {
  const agent = proxyUrl ? createAgent(proxyUrl) : undefined;

  return async (input: any, init: any = {}) => {
    const isReq = input && typeof input === "object" && "url" in input && "headers" in input;
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init.method || (isReq ? input.method : "GET")).toUpperCase();
    const headersObj: Record<string, string> = {};

    const copyHeaders = (h: any) => {
      if (!h) return;
      if (typeof h.forEach === "function") {
        h.forEach((v: string, k: string) => { headersObj[k] = v; });
      } else if (Array.isArray(h)) {
        for (const [k, v] of h) headersObj[k] = v;
      } else {
        Object.assign(headersObj, h);
      }
    };
    if (isReq) copyHeaders(input.headers);
    copyHeaders(init.headers);

    if (defaultUserAgent && !Object.keys(headersObj).some((k) => k.toLowerCase() === "user-agent")) {
      headersObj["User-Agent"] = sanitizeHeaderValue(defaultUserAgent, 300);
    }
    if (cookie && !Object.keys(headersObj).some((k) => k.toLowerCase() === "cookie")) {
      const cleanCookie = sanitizeHeaderValue(cookie, 8192);
      if (cleanCookie) headersObj["Cookie"] = cleanCookie;
    }

    let body: any = undefined;
    if (method !== "GET" && method !== "HEAD") {
      if (init.body !== undefined && init.body !== null) body = init.body;
      else if (isReq && input.body !== null && input.body !== undefined) {
        body = Buffer.from(await input.arrayBuffer());
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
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
    nodeRes.headers.forEach((value, key) => resHeaders.append(key, value));
    const isNullBodyStatus = [101, 204, 205, 304].includes(nodeRes.status);
    const webBody =
      !isNullBodyStatus && nodeRes.body
        ? (Readable.toWeb(nodeRes.body as any) as ReadableStream<Uint8Array>)
        : null;

    return new Response(webBody, {
      status: nodeRes.status,
      statusText: nodeRes.statusText,
      headers: resHeaders,
    });
  };
}

export async function downloadWithInnertubeAsMp3(
  videoId: string,
  res: express.Response,
  opts: ExtractorOptions
): Promise<void> {
  configureInnertubeRuntime();
  console.log(`[Innertube] Downloading ${videoId} via ${opts.proxy ? normalizeProxyUrl(opts.proxy) : "Direct"}`);

  const cookieHeaderValue = extractCookieHeader(opts.cookie);
  const ytOptions: any = {
    cache: new UniversalCache(false),
    generate_session_locally: true,
  };
  if (opts.proxy || opts.userAgent || cookieHeaderValue) {
    ytOptions.fetch = createProxyFetch(opts.proxy, opts.userAgent, cookieHeaderValue);
  }

  const yt = await Innertube.create(ytOptions);
  const agent = opts.proxy ? createAgent(opts.proxy) : undefined;
  const clients: Array<"ANDROID" | "IOS" | "TV" | "MWEB" | "WEB"> = ["ANDROID", "IOS", "TV", "MWEB", "WEB"];
  let lastReason = "Streaming data not available";

  for (const client of clients) {
    try {
      const info = await yt.getBasicInfo(videoId, { client });
      const status = info.playability_status?.status;
      if (status !== "OK" || !info.streaming_data) {
        if (info.playability_status?.reason) lastReason = info.playability_status.reason;
        else if (status && status !== "OK") lastReason = status;
        continue;
      }

      const title = opts.title || info.basic_info?.title || undefined;
      const artist = opts.artist || info.basic_info?.author || undefined;
      const fileName = opts.fileName || title || videoId;

      const adaptive = Array.isArray(info.streaming_data.adaptive_formats) ? info.streaming_data.adaptive_formats : [];
      const muxed = Array.isArray(info.streaming_data.formats) ? info.streaming_data.formats : [];

      const scoreFormat = (f: any, isAudioOnly: boolean) => {
        const directBonus = f.url ? 1_000_000_000 : 0;
        const audioOnlyBonus = isAudioOnly ? 100_000_000 : 0;
        const webmBonus = String(f.mime_type || "").includes("webm") ? 50_000_000 : 0;
        return directBonus + audioOnlyBonus + webmBonus + Number(f.bitrate || f.average_bitrate || 0);
      };

      const candidates: Array<{ format: any; type: "audio" | "video+audio"; score: number }> = [];
      for (const f of adaptive) {
        if (f?.has_audio && !f?.has_video && (f.url || f.signature_cipher || f.cipher)) {
          candidates.push({ format: f, type: "audio", score: scoreFormat(f, true) });
        }
      }
      for (const f of muxed) {
        if (f?.has_audio && (f.url || f.signature_cipher || f.cipher)) {
          candidates.push({ format: f, type: "video+audio", score: scoreFormat(f, false) });
        }
      }
      candidates.sort((a, b) => b.score - a.score);

      for (const { format, type } of candidates) {
        if (format.url) {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 12_000);
          try {
            const directHeaders: Record<string, string> = {
              "User-Agent": sanitizeHeaderValue(opts.userAgent, 300),
              "Accept-Language": "en-US,en;q=0.9",
              "Referer": "https://www.youtube.com/",
            };
            const cleanDirectCookie = cookieHeaderValue ? sanitizeHeaderValue(cookieHeaderValue, 8192) : "";
            if (cleanDirectCookie) directHeaders["Cookie"] = cleanDirectCookie;
            const directRes = await nodeFetch(format.url, {
              headers: directHeaders,
              agent,
              signal: ctrl.signal,
            } as any);
            clearTimeout(timer);
            if (directRes.ok && directRes.body) {
              await streamToMp3Response(directRes.body, res, {
                source: "youtube",
                fileName,
                title,
                artist,
                format: opts.format,
                onCleanup: () => { try { ctrl.abort(); } catch {} },
              });
              return;
            }
            lastReason = `Audio stream request failed (HTTP ${directRes.status})`;
          } catch (err: any) {
            lastReason = err?.message || lastReason;
            if (res.headersSent || res.destroyed) return;
          } finally {
            clearTimeout(timer);
          }
        }

        try {
          const stream = await info.download({
            itag: format.itag,
            type,
            quality: "best",
            format: "any",
          });
          await streamToMp3Response(stream, res, {
            source: "youtube",
            fileName,
            title,
            artist,
            format: opts.format,
          });
          return;
        } catch (err: any) {
          lastReason = err?.message || lastReason;
          if (res.headersSent || res.destroyed) return;
        }
      }
    } catch (err: any) {
      lastReason = err?.message || lastReason;
      if (res.headersSent || res.destroyed) return;
    }
  }

  throw new Error(
    lastReason && lastReason !== "OK"
      ? lastReason
      : "No downloadable audio format was returned by YouTube for this video."
  );
}

// --- Extractor 4: ytdl-core -> MP3 -------------------------------------------

export async function downloadWithYtdlCoreAsMp3(
  url: string,
  res: express.Response,
  opts: ExtractorOptions
): Promise<void> {
  console.log(`[ytdl-core] Downloading ${url} via ${opts.proxy ? normalizeProxyUrl(opts.proxy) : "Direct"}`);
  const headers: Record<string, string> = {
    "User-Agent": sanitizeHeaderValue(opts.userAgent, 300),
    "Accept-Language": "en-US,en;q=0.9",
  };
  const cookieHeaderValue = extractCookieHeader(opts.cookie);
  const cleanCookie = cookieHeaderValue ? sanitizeHeaderValue(cookieHeaderValue, 8192) : "";
  if (cleanCookie) headers["Cookie"] = cleanCookie;

  let agent: any = undefined;
  if (opts.proxy) {
    const normalized = normalizeProxyUrl(opts.proxy);
    if (normalized.startsWith("http://") || normalized.startsWith("https://")) {
      agent = ytdl.createProxyAgent({ uri: normalized });
    }
  }

  const requestOpts = {
    requestOptions: { headers },
    ...(agent ? { agent } : {}),
  };

  const info = await ytdl.getInfo(url, requestOpts);
  const allFormats = Array.isArray(info.formats) ? info.formats : [];
  const audioOnly = ytdl.filterFormats(allFormats, "audioonly");

  let chosenFormat: any = null;
  if (audioOnly.length > 0) {
    // Prefer WebM/Opus for clean pipe conversion
    const webmAudio = audioOnly.filter((f: any) => String(f.container || "").toLowerCase() === "webm");
    const pool = webmAudio.length > 0 ? webmAudio : audioOnly;
    try {
      chosenFormat = ytdl.chooseFormat(pool, { quality: "highestaudio" });
    } catch {
      chosenFormat = [...pool].sort((a, b) => (b.audioBitrate || 0) - (a.audioBitrate || 0))[0];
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

  const title = opts.title || info.videoDetails?.title || undefined;
  const artist = opts.artist || info.videoDetails?.author?.name || undefined;
  const fileName = opts.fileName || title || "audio";
  const stream = ytdl.downloadFromInfo(info, { format: chosenFormat, ...requestOpts });

  await streamToMp3Response(stream, res, {
    source: "youtube",
    fileName,
    title,
    artist,
    format: opts.format,
    onCleanup: () => {
      try { stream.destroy(); } catch {}
    },
  });
}

// --- Initialize Innertube runtime at module load -----------------------------
configureInnertubeRuntime();
