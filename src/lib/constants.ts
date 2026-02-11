export const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

export const CAPTURE_FPS = 10;
export const HEARTBEAT_INTERVAL = 5000;
export const RECONNECT_INTERVAL = 3000;

export interface QualityPreset {
  label: string;
  maxBitrate: number | null; // bps, null = unlimited
  fps: number;
  scale: number; // html2canvas scale factor
}

export const QUALITY_PRESETS: Record<string, QualityPreset> = {
  low: { label: "Low", maxBitrate: 250_000, fps: 5, scale: 0.5 },
  medium: { label: "Medium", maxBitrate: 500_000, fps: 10, scale: 0.75 },
  high: { label: "High", maxBitrate: 1_000_000, fps: 15, scale: 0.75 },
  max: { label: "Max", maxBitrate: null, fps: 30, scale: 1.0 },
};

export const DEFAULT_QUALITY_PRESET = "medium";
export const BANDWIDTH_POLL_INTERVAL = 2000;
