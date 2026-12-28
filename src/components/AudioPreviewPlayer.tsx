import React, { useState, useRef, useEffect } from "react";
import { Play, Square, Loader2 } from "lucide-react";
import toast from "react-hot-toast";
import { getProxy, markProxyFailed } from "../lib/proxy";
import { getActiveUserAgent } from "../lib/userAgents";

interface AudioPreviewPlayerProps {
  url?: string;
}

export function AudioPreviewPlayer({ url = "/api/mock-audio" }: AudioPreviewPlayerProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isAudioLoading, setIsAudioLoading] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ownedObjectUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
      }
      if (ownedObjectUrlRef.current) {
        try { URL.revokeObjectURL(ownedObjectUrlRef.current); } catch {}
        ownedObjectUrlRef.current = null;
      }
    };
  }, []);

  const handlePlayToggle = async () => {
    if (isPlaying) {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      }
      setIsPlaying(false);
    } else {
      if (!audioRef.current) {
        setIsAudioLoading(true);
        try {
          if (url.startsWith("blob:")) {
            const audio = new Audio(url);
            audio.oncanplaythrough = () => setIsAudioLoading(false);
            audio.onended = () => setIsPlaying(false);
            audioRef.current = audio;
            await audio.play();
            setIsPlaying(true);
            return;
          }

          const ytCookies = localStorage.getItem("yt_cookies") || "";
          const activeUA = getActiveUserAgent();
          const ytProxy = getProxy();
          let res: Response;
          if (url.startsWith("/api/audio?")) {
            const parsed = new URL(url, window.location.origin);
            const targetUrl = parsed.searchParams.get("url") || "";
            res = await fetch("/api/audio", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                url: targetUrl,
                proxy: ytProxy || undefined,
                cookie: ytCookies || undefined,
                userAgent: activeUA || undefined,
              }),
            });
          } else {
            res = await fetch(url);
          }
          if (res.headers.get("x-proxy-failed") === "true" && ytProxy) {
            markProxyFailed(ytProxy);
          }
          if (!res.ok) {
            const errorData = await res.json().catch(() => ({}));
            throw new Error(errorData.error || `HTTP error ${res.status}`);
          }

          const contentType = res.headers.get("content-type");
          if (contentType && !contentType.includes("audio") && !contentType.includes("octet-stream")) {
            const text = await res.text();
            if (text.includes("error")) {
              try {
                const json = JSON.parse(text);
                throw new Error(json.error || "Unknown server error");
              } catch {
                throw new Error("Invalid audio response from server");
              }
            }
            throw new Error("Received non-audio content from server");
          }

          const blob = await res.blob();
          if (blob.size < 1000) {
            throw new Error("Server returned empty audio data.");
          }
          const objectUrl = URL.createObjectURL(blob);
          ownedObjectUrlRef.current = objectUrl;
          audioRef.current = new Audio(objectUrl);
          audioRef.current.oncanplaythrough = () => setIsAudioLoading(false);
          audioRef.current.onended = () => setIsPlaying(false);

          await audioRef.current.play();
          setIsPlaying(true);
        } catch (err: any) {
          console.warn("Audio preview fetch error:", err.message);
          if (err.message.includes("bot detection")) {
            toast.error("Bot verification triggered. Try rotating User-Agent or using a working proxy.");
          } else {
            toast.error(`Audio preview failed: ${err.message}`);
          }
        } finally {
          setIsAudioLoading(false);
        }
      } else {
        setIsAudioLoading(true);
        audioRef.current.play().then(() => {
          setIsPlaying(true);
          setIsAudioLoading(false);
        }).catch(err => {
          console.warn("Audio playback error:", err?.message || err);
          setIsAudioLoading(false);
        });
      }
    }
  };

  return (
    <button
      type="button"
      onClick={handlePlayToggle}
      className={`w-8 h-8 rounded-lg border flex items-center justify-center transition-colors shrink-0 ${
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
