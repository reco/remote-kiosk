export const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

export const CAPTURE_FPS = 10;
export const HEARTBEAT_INTERVAL = 5000;
export const RECONNECT_INTERVAL = 3000;
