export const USER_AGENT_PRESETS = [
  { name: "Chrome (Windows)", value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36" },
  { name: "Chrome (MacOS)", value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36" },
  { name: "Chrome (Linux)", value: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36" },
  { name: "Firefox (Windows)", value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:129.0) Gecko/20100101 Firefox/129.0" },
  { name: "Firefox (MacOS)", value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:129.0) Gecko/20100101 Firefox/129.0" },
  { name: "Safari (MacOS)", value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15" },
  { name: "Safari (iPhone)", value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1" },
  { name: "Chrome (Android)", value: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36" },
  { name: "Edge (Windows)", value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 Edg/128.0.0.0" },
  { name: "Opera (Windows)", value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36 OPR/113.0.0.0" },
];

export const USER_AGENTS = USER_AGENT_PRESETS.map(p => p.value);

export function getRandomUserAgent(): string {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

export function ensureDefaultUserAgents(): string[] {
  if (typeof window === "undefined") return USER_AGENTS;
  try {
    const autoFlag = localStorage.getItem("yt_ua_auto_selected_v1");
    const saved = localStorage.getItem("yt_user_agents");
    if (saved && autoFlag === "1") {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
    let nextPool = [...USER_AGENTS];
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          nextPool = Array.from(new Set([...USER_AGENTS, ...parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0)]));
        }
      } catch {}
    }
    localStorage.setItem("yt_user_agents", JSON.stringify(nextPool));
    localStorage.setItem("yt_user_agent", nextPool[0]);
    localStorage.setItem("yt_ua_auto_selected_v1", "1");
    return nextPool;
  } catch {
    return USER_AGENTS;
  }
}

export function getActiveUserAgent(exclude?: string): string {
  const pool = ensureDefaultUserAgents();
  const candidates = exclude && pool.length > 1 ? pool.filter(ua => ua !== exclude) : pool;
  if (candidates.length === 0) return getRandomUserAgent();
  return candidates[Math.floor(Math.random() * candidates.length)];
}

