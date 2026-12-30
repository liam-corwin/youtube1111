import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function extractYouTubeVideoId(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(normalizeYouTubeUrl(trimmed));
    const host = parsed.hostname.toLowerCase();
    if (host === "youtu.be") {
      const candidate = parsed.pathname.split("/").filter(Boolean)[0] || "";
      if (/^[0-9A-Za-z_-]{11}$/.test(candidate)) return candidate;
    }
    if (
      host === "youtube.com" ||
      host.endsWith(".youtube.com") ||
      host === "youtube-nocookie.com" ||
      host.endsWith(".youtube-nocookie.com")
    ) {
      const vParam = parsed.searchParams.get("v");
      if (vParam && /^[0-9A-Za-z_-]{11}$/.test(vParam)) return vParam;

      const pathMatch = parsed.pathname.match(/\/(?:shorts|embed|live|v)\/([0-9A-Za-z_-]{11})(?:[/?#]|$)/);
      if (pathMatch?.[1]) return pathMatch[1];
    }
  } catch {
    // Fall back to strict ID extraction below
  }

  const fallback = trimmed.match(
    /(?:[?&]v=|youtu\.be\/|\/embed\/|\/shorts\/|\/live\/|\/v\/)([0-9A-Za-z_-]{11})(?:[&#?/]|$)/
  );
  return fallback?.[1] || null;
}

export function isValidYouTubeUrl(url: string): boolean {
  return extractYouTubeVideoId(url) !== null;
}

export function normalizeYouTubeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (/^@[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(trimmed)) {
    return `https://www.youtube.com/${trimmed}`;
  }
  return trimmed.startsWith("http://") || trimmed.startsWith("https://")
    ? trimmed
    : `https://${trimmed}`;
}

export function extractYouTubePlaylistId(url: string): string | null {
  try {
    const parsed = new URL(normalizeYouTubeUrl(url));
    const host = parsed.hostname.toLowerCase();
    if (host !== "youtube.com" && !host.endsWith(".youtube.com") && host !== "youtu.be") {
      return null;
    }
    const list = parsed.searchParams.get("list");
    return list && list.trim().length > 0 ? list.trim() : null;
  } catch {
    return null;
  }
}

export function isYouTubePlaylistUrl(url: string): boolean {
  return extractYouTubePlaylistId(url) !== null;
}

export function isYouTubeChannelUrl(url: string): boolean {
  const trimmed = url.trim();
  if (/^@[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(trimmed)) return true;
  try {
    const parsed = new URL(normalizeYouTubeUrl(trimmed));
    const host = parsed.hostname.toLowerCase();
    if (host !== "youtube.com" && !host.endsWith(".youtube.com")) return false;
    if (extractYouTubeVideoId(trimmed) || parsed.searchParams.has("list")) return false;
    const p = parsed.pathname.replace(/\/+$/, "");
    return p.length > 1 && !p.startsWith("/playlist") && !p.startsWith("/watch");
  } catch {
    return false;
  }
}

export function isYouTubeCollectionUrl(url: string): boolean {
  return isYouTubePlaylistUrl(url) || isYouTubeChannelUrl(url);
}

export function isValidYouTubeInputUrl(url: string): boolean {
  return isValidYouTubeUrl(url) || isYouTubePlaylistUrl(url) || isYouTubeChannelUrl(url);
}

export function safeLocalStorageGet(key: string, fallback = ""): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function safeLocalStorageSet(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeLocalStorageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage restriction errors
  }
}

export async function safeCopyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.left = "-9999px";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {}
  }, 10_000);
}

function isRestrictedHostForProxy(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!clean) return true;
  if (clean === "localhost" || clean.endsWith(".localhost") || clean.endsWith(".local")) return true;
  if (clean === "::1" || clean === "::" || clean.startsWith("fe80:") || clean.startsWith("fc") || clean.startsWith("fd") || clean.includes("::ffff:")) {
    return true;
  }
  const parts = clean.split(".");
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
    const [a, b] = parts.map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function normalizeAndValidateProxyUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^[a-z0-9+.-]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    const allowed = new Set(["http:", "https:", "socks:", "socks4:", "socks4a:", "socks5:", "socks5h:"]);
    if (!allowed.has(parsed.protocol)) return null;
    if (!parsed.hostname || isRestrictedHostForProxy(parsed.hostname)) return null;
    if (parsed.port) {
      const port = Number(parsed.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    } else if (!parsed.host.includes(":")) {
      // Proxies must specify an explicit port (e.g. :80, :8080, :1080)
      return null;
    }
    return candidate.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function sanitizeFileNamePart(raw: string, fallback = ""): string {
  const cleaned = (raw || "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
}

export function formatAsMp3Filename(title: string): string {
  const base = sanitizeFileNamePart(title, "audio");
  return base.toLowerCase().endsWith(".mp3") ? base : `${base}.mp3`;
}

export function generateStableId(prefix = "id"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function safeExternalHttpUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function escapeCsvCell(value: string): string {
  const str = String(value ?? "");
  const formulaSafe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${formulaSafe.replace(/"/g, '""')}"`;
}

