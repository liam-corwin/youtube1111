import { Proxy } from '../types';

export function getProxy(exclude?: string): string {
  const stored = localStorage.getItem("yt_proxies");
  if (!stored) return "";
  try {
    const proxies: Proxy[] = JSON.parse(stored);
    const working = proxies.filter(p => p.enabled && p.status === 'working');
    const usable = working.length > 0 ? working : proxies.filter(p => p.enabled && p.status !== 'failed');
    const normalizedExclude = exclude?.trim();
    const candidates = normalizedExclude ? usable.filter(p => p.url.trim() !== normalizedExclude) : usable;
    if (candidates.length === 0) return "";

    let lastIndex = parseInt(localStorage.getItem("yt_last_proxy_index") || "0", 10);
    if (Number.isNaN(lastIndex)) lastIndex = 0;
    lastIndex = (lastIndex + 1) % candidates.length;
    localStorage.setItem("yt_last_proxy_index", lastIndex.toString());

    return candidates[lastIndex].url.trim();
  } catch (e) {
    return "";
  }
}

export function markProxyFailed(proxyUrl: string): void {
  const target = proxyUrl.trim();
  if (!target) return;
  const stored = localStorage.getItem("yt_proxies");
  if (!stored) return;
  try {
    const proxies: Proxy[] = JSON.parse(stored);
    const updated = proxies.map(p =>
      p.url.trim() === target ? { ...p, status: 'failed' as const, speed: undefined, country: undefined } : p
    );
    localStorage.setItem("yt_proxies", JSON.stringify(updated));
  } catch {}
}

