import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function extractYouTubeVideoId(url: string): string | null {
  const regExp = /^.*((youtu.be\/)|(v\/)|(\/u\/\w\/)|(embed\/)|(shorts\/)|(live\/)|(watch\?))\??v?=?([^#&?]*).*/;
  const match = url.match(regExp);
  return (match && match[9] && match[9].length === 11) ? match[9] : null;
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
