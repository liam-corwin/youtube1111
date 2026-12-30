import { useState, useRef, useEffect } from "react";
import { Play, Square, Loader2 } from "lucide-react";
import toast from "react-hot-toast";
import { getProxy, markProxyFailed } from "../lib/proxy";
import { getActiveUserAgent } from "../lib/userAgents";
import { safeLocalStorageGet } from "../lib/utils";

interface AudioPreviewPlayerProps {
  url?: string;
}

export function AudioPreviewPlayer({ url = "" }: AudioPreviewPlayerProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isAudioLoading, setIsAudioLoading] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ownedObjectUrlRef = useRef<string | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  const cleanupAudio = () => {
    fetchAbortRef.current?.abort();
    fetchAbortRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.oncanplaythrough = null;
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.src = "";
      audioRef.current = null;
    }
    if (ownedObjectUrlRef.current) {
      try { URL.revokeObjectURL(ownedObjectUrlRef.current); } catch {}
      ownedObjectUrlRef.current = null;
    }
    if (isMountedRef.current) {
      setIsPlaying(false);
      setIsAudioLoading(false);
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    cleanupAudio();
    return () => {
      isMountedRef.current = false;
      cleanupAudio();
    };
  }, [url]);

  const handlePlayToggle = async () => {
    if (isAudioLoading) return;
    if (!url) {
      toast.error("No audio source available to preview.");
      return;
    }

    if (isPlaying) {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      }
      setIsPlaying(false);
      return;
    }

    if (!audioRef.current) {
      setIsAudioLoading(true);
      try {
        if (url.startsWith("blob:")) {
          const audio = new Audio(url);
          audio.oncanplaythrough = () => setIsAudioLoading(false);
          audio.onended = () => setIsPlaying(false);
          audio.onerror = () => {
            setIsPlaying(false);
            setIsAudioLoading(false);
            audioRef.current = null;
          };
          audioRef.current = audio;
          await audio.play();
          if (isMountedRef.current) setIsPlaying(true);
          return;
        }

        const ytCookies = safeLocalStorageGet("yt_cookies");
        const activeUA = getActiveUserAgent();
        const ytProxy = getProxy();
        const ctrl = new AbortController();
        fetchAbortRef.current = ctrl;
        let res: Response;
        if (url.startsWith("/api/audio?")) {
          const parsed = new URL(url, window.location.origin);
          const targetUrl = parsed.searchParams.get("url") || "";
          res = await fetch("/api/audio", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: ctrl.signal,
            body: JSON.stringify({
              url: targetUrl,
              proxy: ytProxy || undefined,
              cookie: ytCookies || undefined,
              userAgent: activeUA || undefined,
            }),
          });
        } else {
          res = await fetch(url, { signal: ctrl.signal });
        }
        if (!isMountedRef.current) return;
        if (res.headers.get("x-proxy-failed") === "true" && ytProxy) {
          markProxyFailed(ytProxy);
        }
        if (!res.ok) {
          const errorData = await res.json().catch(() => ({}));
          throw new Error(errorData.error || `HTTP error ${res.status}`);
        }

        const contentType = res.headers.get("content-type") || "";
        if (contentType && !contentType.includes("audio") && !contentType.includes("octet-stream")) {
          const text = await res.text();
          let parsedError = "";
          try {
            const json = JSON.parse(text);
            if (typeof json?.error === "string" && json.error.trim()) {
              parsedError = json.error.trim();
            }
          } catch {}
          if (parsedError) {
            throw new Error(parsedError);
          }
          if (text.toLowerCase().includes("error")) {
            throw new Error("Invalid audio response from server.");
          }
          throw new Error("Received non-audio content from server.");
        }

        const blob = await res.blob();
        if (blob.size < 1024) {
          throw new Error("Server returned empty audio data.");
        }
        const objectUrl = URL.createObjectURL(blob);
        ownedObjectUrlRef.current = objectUrl;
        const audio = new Audio(objectUrl);
        audio.oncanplaythrough = () => setIsAudioLoading(false);
        audio.onended = () => setIsPlaying(false);
        audio.onerror = () => {
          setIsPlaying(false);
          setIsAudioLoading(false);
          audioRef.current = null;
        };
        audioRef.current = audio;

        await audio.play();
        if (isMountedRef.current) setIsPlaying(true);
      } catch (err: any) {
        if (err?.name === "AbortError" || !isMountedRef.current) return;
        audioRef.current = null;
        console.warn("Audio preview fetch error:", err?.message || err);
        const msg = err?.message || "Playback blocked or failed.";
        if (msg.toLowerCase().includes("bot detection")) {
          toast.error("Bot verification triggered. Try rotating User-Agent or using a working proxy.");
        } else {
          toast.error(`Audio preview failed: ${msg}`);
        }
      } finally {
        if (isMountedRef.current) setIsAudioLoading(false);
      }
    } else {
      setIsAudioLoading(true);
      audioRef.current.play().then(() => {
        if (!isMountedRef.current) return;
        setIsPlaying(true);
        setIsAudioLoading(false);
      }).catch(err => {
        if (!isMountedRef.current) return;
        console.warn("Audio playback error:", err?.message || err);
        audioRef.current = null;
        setIsPlaying(false);
        setIsAudioLoading(false);
        toast.error("Audio preview failed to resume.");
      });
    }
  };

  return (
    <button
      type="button"
      onClick={handlePlayToggle}
      disabled={!url || isAudioLoading}
      aria-label={isPlaying ? "Stop audio preview" : "Play audio preview"}
      className={`w-8 h-8 rounded-lg border flex items-center justify-center transition-colors shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
        isPlaying
          ? "bg-[#E04F26] border-[#E04F26] text-white"
          : "bg-[#F6F6F4] dark:bg-[#1B202A] border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:text-[#E04F26] hover:border-[#E04F26]"
      }`}
      title={isPlaying ? "Stop Preview" : "Play Preview"}
    >
      {isAudioLoading ? (
         <Loader2 className="w-4 h-4 animate-spin" />
      ) : isPlaying ? (
         <Square className="w-3.5 h-3.5 fill-current" />
      ) : (
         <Play className="w-3.5 h-3.5 fill-current" />
      )}
    </button>
  );
}
