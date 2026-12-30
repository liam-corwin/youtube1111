/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Suspense, lazy, useEffect, useState, type MouseEvent } from "react";
import { ChannelExtractor } from "./components/ChannelExtractor";
import { ensureDefaultUserAgents } from "./lib/userAgents";
import { Settings, Sun, Moon, AudioWaveform, Loader2 } from "lucide-react";
import { Toaster } from "react-hot-toast";
import { safeLocalStorageGet, safeLocalStorageSet } from "./lib/utils";

const BatchProcessor = lazy(() =>
  import("./components/BatchProcessor").then((m) => ({ default: m.BatchProcessor }))
);
const TitleExtractor = lazy(() =>
  import("./components/TitleExtractor").then((m) => ({ default: m.TitleExtractor }))
);
const HistoryView = lazy(() =>
  import("./components/HistoryView").then((m) => ({ default: m.HistoryView }))
);
const PrivacyPolicy = lazy(() =>
  import("./components/PrivacyPolicy").then((m) => ({ default: m.PrivacyPolicy }))
);
const TermsOfService = lazy(() =>
  import("./components/TermsOfService").then((m) => ({ default: m.TermsOfService }))
);
const ContactSupport = lazy(() =>
  import("./components/ContactSupport").then((m) => ({ default: m.ContactSupport }))
);
const SettingsPage = lazy(() =>
  import("./components/SettingsPage").then((m) => ({ default: m.SettingsPage }))
);

type AppTab = "extractor" | "titles" | "batch" | "history" | "privacy" | "terms" | "contact" | "settings";

const TAB_ROUTES: Record<AppTab, { path: string; title: string; description: string; noIndex?: boolean }> = {
  extractor: {
    path: "/",
    title: "SoundDock — Batch Audio Extraction & MP3 Studio",
    description:
      "Extract YouTube channels, playlists, and multi-source audio links and convert tracks to tagged MP3 files in bulk with SoundDock.",
  },
  titles: {
    path: "/titles",
    title: "Title Fetcher & Multi-Source Audio Lookup | SoundDock",
    description:
      "Fetch titles from YouTube, SoundCloud, Audius, Internet Archive, Bandcamp, and direct links, then export lists or download MP3s.",
  },
  batch: {
    path: "/batch",
    title: "Batch MP3 Studio & ZIP Converter | SoundDock",
    description:
      "Convert batches of up to 100 YouTube video, playlist, and channel links into tagged MP3 files packaged into a ZIP archive.",
  },
  history: {
    path: "/history",
    title: "Extraction History | SoundDock",
    description: "Review your recent local channel and playlist link extractions in SoundDock.",
    noIndex: true,
  },
  settings: {
    path: "/settings",
    title: "Studio Settings & Proxy Rotation | SoundDock",
    description: "Configure local cookies, browser User-Agent rotation, and proxies in SoundDock.",
    noIndex: true,
  },
  privacy: {
    path: "/privacy",
    title: "Privacy Policy | SoundDock",
    description: "Learn how SoundDock handles temporary media URLs and local browser preferences without server-side accounts.",
  },
  terms: {
    path: "/terms",
    title: "Terms of Service | SoundDock",
    description: "Review SoundDock's terms of service, acceptable use, and copyright responsibilities.",
  },
  contact: {
    path: "/contact",
    title: "Contact Support | SoundDock",
    description: "Reach the SoundDock support team with bug reports, feature requests, or general questions.",
  },
};

function tabFromPathname(pathname: string): AppTab {
  const clean = pathname.replace(/\/+$/, "") || "/";
  const match = (Object.entries(TAB_ROUTES) as Array<[AppTab, (typeof TAB_ROUTES)[AppTab]]>).find(
    ([, meta]) => meta.path === clean
  );
  return match ? match[0] : "extractor";
}

function TabFallback() {
  return (
    <div className="w-full py-16 flex items-center justify-center text-zinc-500 dark:text-zinc-400 text-sm gap-2">
      <Loader2 className="w-4 h-4 animate-spin text-[#E04F26]" />
      Loading workspace...
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>(() => {
    if (typeof window === "undefined") return "extractor";
    return tabFromPathname(window.location.pathname);
  });
  const [batchInput, setBatchInput] = useState("");
  const [isDark, setIsDark] = useState<boolean>(() => {
    return safeLocalStorageGet("sounddock_theme") === "dark";
  });

  useEffect(() => {
    ensureDefaultUserAgents();
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setActiveTab(tabFromPathname(window.location.pathname));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const meta = TAB_ROUTES[activeTab];
    document.title = meta.title;

    const canonicalUrl = `${window.location.origin}${meta.path}`;
    const setMetaTag = (attr: "name" | "property", key: string, content: string) => {
      let el = document.head.querySelector(`meta[${attr}="${key}"]`);
      if (!el) {
        el = document.createElement("meta");
        el.setAttribute(attr, key);
        document.head.appendChild(el);
      }
      el.setAttribute("content", content);
    };

    setMetaTag("name", "description", meta.description);
    setMetaTag("name", "robots", meta.noIndex ? "noindex, follow" : "index, follow");
    setMetaTag("property", "og:title", meta.title);
    setMetaTag("property", "og:description", meta.description);
    setMetaTag("property", "og:url", canonicalUrl);
    setMetaTag("name", "twitter:title", meta.title);
    setMetaTag("name", "twitter:description", meta.description);

    let canonicalEl = document.head.querySelector('link[rel="canonical"]');
    if (!canonicalEl) {
      canonicalEl = document.createElement("link");
      canonicalEl.setAttribute("rel", "canonical");
      document.head.appendChild(canonicalEl);
    }
    canonicalEl.setAttribute("href", canonicalUrl);
  }, [activeTab]);

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add("dark");
      safeLocalStorageSet("sounddock_theme", "dark");
    } else {
      root.classList.remove("dark");
      safeLocalStorageSet("sounddock_theme", "light");
    }
  }, [isDark]);

  const navigate = (tab: AppTab, e?: MouseEvent<HTMLAnchorElement>) => {
    if (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
    }
    setActiveTab(tab);
    const nextPath = TAB_ROUTES[tab].path;
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, "", nextPath);
    }
  };

  const handleSendToBatch = (urls: string[]) => {
    setBatchInput((prev) => {
      const existing = prev.split("\n").map((l) => l.trim()).filter(Boolean);
      const combined = Array.from(new Set([...existing, ...urls]));
      return combined.join("\n");
    });
    navigate("batch");
  };

  const navItems: Array<{ id: AppTab; label: string }> = [
    { id: "extractor", label: "Channels" },
    { id: "titles", label: "Title Fetcher" },
    { id: "batch", label: "Batch Studio" },
    { id: "history", label: "History" },
  ];

  return (
    <div className="min-h-screen w-full flex flex-col bg-[#F6F6F4] dark:bg-[#0D1015] text-[#14181F] dark:text-[#EEF2F6]">
      <Toaster
        position="bottom-right"
        toastOptions={{
          className:
            "text-sm font-medium !bg-white dark:!bg-[#171B23] !text-[#14181F] dark:!text-[#EEF2F6] !border !border-zinc-200 dark:!border-zinc-800 !shadow-lg",
        }}
      />

      {/* Top Navigation Bar (3-zone single-row contract) */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#13171E]/95 backdrop-blur-sm border-b border-zinc-200/80 dark:border-zinc-800/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-3 sm:gap-8">
          {/* Zone 1: Brand Wordmark */}
          <a
            href={TAB_ROUTES.extractor.path}
            onClick={(e) => navigate("extractor", e)}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E04F26] rounded-md"
          >
            <span className="w-8 h-8 rounded-lg bg-[#14181F] dark:bg-[#E04F26] text-[#E04F26] dark:text-white flex items-center justify-center shrink-0">
              <AudioWaveform className="w-4 h-4" />
            </span>
            <span className="font-display text-lg font-bold tracking-tight text-[#14181F] dark:text-white">
              SoundDock
            </span>
          </a>

          {/* Zone 2: Primary Text Navigation Links */}
          <nav className="hidden md:flex items-center gap-7" aria-label="Primary workspace navigation">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <a
                  key={item.id}
                  href={TAB_ROUTES[item.id].path}
                  onClick={(e) => navigate(item.id, e)}
                  aria-current={active ? "page" : undefined}
                  className={`relative py-5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:text-[#E04F26] ${
                    active
                      ? "text-[#14181F] dark:text-white font-semibold"
                      : "text-zinc-500 dark:text-zinc-400 hover:text-[#14181F] dark:hover:text-white"
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 bg-[#E04F26]" aria-hidden="true" />
                  )}
                </a>
              );
            })}
          </nav>

          {/* Zone 3: Single Workspace Utility Action */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsDark((prev) => !prev)}
              className="p-2 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-[#14181F] dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
              title={isDark ? "Light mode" : "Dark mode"}
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <a
              href={TAB_ROUTES.settings.path}
              onClick={(e) => navigate("settings", e)}
              aria-current={activeTab === "settings" ? "page" : undefined}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 border ${
                activeTab === "settings"
                  ? "bg-[#E04F26] text-white border-[#E04F26]"
                  : "bg-white dark:bg-[#1B202A] text-[#14181F] dark:text-zinc-200 border-zinc-200 dark:border-zinc-700 hover:border-zinc-300 dark:hover:border-zinc-600"
              }`}
            >
              <Settings className="w-3.5 h-3.5" />
              Settings
            </a>
          </div>
        </div>

        {/* Mobile Secondary Navigation Strip */}
        <nav
          className="md:hidden flex items-center gap-1 px-4 pb-2.5 overflow-x-auto border-t border-zinc-100 dark:border-zinc-800/70 pt-2"
          aria-label="Mobile workspace navigation"
        >
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <a
                key={item.id}
                href={TAB_ROUTES[item.id].path}
                onClick={(e) => navigate(item.id, e)}
                aria-current={active ? "page" : undefined}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? "bg-[#E04F26] text-white"
                    : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                }`}
              >
                {item.label}
              </a>
            );
          })}
        </nav>
      </header>

      {/* Main Studio Workspace */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-8 py-6 sm:py-8">
        {activeTab === "extractor" && <ChannelExtractor onSendToBatch={handleSendToBatch} />}
        {activeTab !== "extractor" && (
          <Suspense fallback={<TabFallback />}>
            {activeTab === "batch" && (
              <BatchProcessor
                inputText={batchInput}
                setInputText={setBatchInput}
                onOpenSettings={() => navigate("settings")}
              />
            )}
            {activeTab === "titles" && <TitleExtractor onSendToBatch={handleSendToBatch} />}
            {activeTab === "history" && <HistoryView />}
            {activeTab === "privacy" && <PrivacyPolicy />}
            {activeTab === "terms" && <TermsOfService />}
            {activeTab === "contact" && <ContactSupport />}
            {activeTab === "settings" && <SettingsPage />}
          </Suspense>
        )}
      </main>

      {/* Minimal Editorial Studio Footer */}
      <footer className="w-full mt-auto border-t border-zinc-200 dark:border-zinc-800/90 bg-white dark:bg-[#13171E]">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 py-8">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 pb-6 text-sm">
            <div>
              <h3 className="font-display font-semibold text-[#14181F] dark:text-white mb-2">SoundDock</h3>
              <p className="text-zinc-600 dark:text-zinc-400 leading-relaxed text-xs sm:text-sm">
                Batch channel link extractor and MP3 mastering desk for creators, researchers, and audio archivists.
              </p>
            </div>
            <div>
              <h3 className="font-display font-semibold text-[#14181F] dark:text-white mb-2">Zero Server Storage</h3>
              <p className="text-zinc-600 dark:text-zinc-400 leading-relaxed text-xs sm:text-sm">
                No account sign-in required. Streams convert cleanly on demand and browser settings stay local on your device.
              </p>
            </div>
            <div>
              <h3 className="font-display font-semibold text-[#14181F] dark:text-white mb-2">Resources</h3>
              <ul className="flex flex-wrap md:flex-col gap-x-5 gap-y-2 text-xs sm:text-sm text-zinc-600 dark:text-zinc-400">
                <li>
                  <a
                    href={TAB_ROUTES.privacy.path}
                    onClick={(e) => navigate("privacy", e)}
                    className="hover:text-[#E04F26] transition-colors"
                  >
                    Privacy Policy
                  </a>
                </li>
                <li>
                  <a
                    href={TAB_ROUTES.terms.path}
                    onClick={(e) => navigate("terms", e)}
                    className="hover:text-[#E04F26] transition-colors"
                  >
                    Terms of Service
                  </a>
                </li>
                <li>
                  <a
                    href={TAB_ROUTES.contact.path}
                    onClick={(e) => navigate("contact", e)}
                    className="hover:text-[#E04F26] transition-colors"
                  >
                    Contact Support
                  </a>
                </li>
              </ul>
            </div>
          </div>

          <div className="pt-5 border-t border-zinc-200/70 dark:border-zinc-800/80 text-xs text-zinc-500 dark:text-zinc-400 flex flex-col sm:flex-row justify-between items-center gap-2">
            <p>&copy; {new Date().getFullYear()} SoundDock. Not affiliated with Google LLC or YouTube.</p>
            <p>MP3 Audio Workspace</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
