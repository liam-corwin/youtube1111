export type AudioFormat = "mp3_best" | "mp3_medium" | "mp3_low";

export type ProcessingStatus = "idle" | "fetching_metadata" | "converting" | "tagging" | "completed" | "error";

export interface QueueItem {
  id: string;
  originalUrl: string;
  videoId: string | null;
  status: ProcessingStatus;
  progress: number;
  metadata?: {
    title: string;
    author: string;
    thumbnail: string;
  };
  blobUrl?: string;
  audioSource?: string;
  format?: AudioFormat;
  error?: string;
}

export interface HistoryItem {
  id: string;
  channelUrl: string;
  timestamp: number;
  videoCount: number;
}

export interface Proxy {
  id: string;
  url: string;
  enabled: boolean;
  status?: 'working' | 'failed';
  speed?: number;
  country?: string;
}
