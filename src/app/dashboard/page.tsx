"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { io, Socket } from "socket.io-client";
import { RTC_CONFIG, QUALITY_PRESETS, DEFAULT_QUALITY_PRESET, BANDWIDTH_POLL_INTERVAL } from "@/lib/constants";

// ─── Types ──────────────────────────────────────────────────
interface Kiosk {
  deviceId: string;
  connectedAt: string;
  lastHeartbeat: string;
  status: string;
  health: {
    viewport?: { w: number; h: number };
    memory?: { used: number; total: number };
    streaming?: boolean;
    timestamp?: number;
  };
}

// ─── Main Dashboard Component ───────────────────────────────
export default function DashboardPage() {
  const [kiosks, setKiosks] = useState<Kiosk[]>([]);
  const [connected, setConnected] = useState(false);
  const [selectedKiosk, setSelectedKiosk] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [commandInput, setCommandInput] = useState("");
  const [qualityPreset, setQualityPreset] = useState(DEFAULT_QUALITY_PRESET);
  const [bandwidth, setBandwidth] = useState(0);

  const socketRef = useRef<Socket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoContainerRef = useRef<HTMLDivElement | null>(null);
  const pendingStreamRef = useRef<MediaStream | null>(null);
  const qualityPresetRef = useRef(DEFAULT_QUALITY_PRESET);
  const statsIntervalRef = useRef<NodeJS.Timeout>(undefined);
  const prevBytesRef = useRef(0);
  const prevTimestampRef = useRef(0);

  // ─── Socket Connection ──────────────────────────────────
  useEffect(() => {
    const socket = io("/dashboard");
    socketRef.current = socket;

    socket.on("connect", () => {
      setConnected(true);
      console.log("[Dashboard] Connected");
    });

    socket.on("disconnect", () => setConnected(false));

    socket.on("kiosks:update", (list: Kiosk[]) => {
      setKiosks(list);
    });

    // WebRTC signaling from kiosk
    socket.on("webrtc:answer", async ({ deviceId, answer }) => {
      if (pcRef.current && pcRef.current.signalingState === "have-local-offer") {
        await pcRef.current.setRemoteDescription(new RTCSessionDescription(answer));
        console.log("[Dashboard] Answer received, stream should start");
      }
    });

    socket.on("webrtc:candidate", async ({ deviceId, candidate }) => {
      if (pcRef.current && candidate) {
        await pcRef.current.addIceCandidate(new RTCIceCandidate(candidate));
      }
    });

    return () => {
      stopStream();
      socket.disconnect();
    };
  }, []);

  // ─── Start Stream ───────────────────────────────────────
  const startStream = async (deviceId: string) => {
    stopStream();
    setSelectedKiosk(deviceId);

    const pc = new RTCPeerConnection(RTC_CONFIG);
    pcRef.current = pc;

    // Create data channel for remote control
    const channel = pc.createDataChannel("control", { ordered: true });
    dataChannelRef.current = channel;

    channel.onopen = () => {
      console.log("[Dashboard] Data channel open");
      // Send current quality preset to kiosk
      const preset = QUALITY_PRESETS[qualityPresetRef.current];
      if (preset) {
        channel.send(JSON.stringify({
          type: "quality",
          maxBitrate: preset.maxBitrate,
          fps: preset.fps,
          scale: preset.scale,
        }));
      }
    };
    channel.onclose = () => console.log("[Dashboard] Data channel closed");

    // Receive video track
    pc.ontrack = (event) => {
      console.log("[Dashboard] Received video track");
      const stream = event.streams[0];
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => {});
      } else {
        pendingStreamRef.current = stream;
      }
      setStreaming(true);
      startBandwidthMonitor();
    };

    // ICE candidates → send to kiosk via signaling
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socketRef.current?.emit("webrtc:candidate", {
          deviceId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      console.log(`[Dashboard] WebRTC: ${pc.connectionState}`);
      if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
        stopStream();
      }
    };

    // We need to add a transceiver to receive video
    pc.addTransceiver("video", { direction: "recvonly" });

    // Create offer
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    // Send offer to kiosk via signaling server
    socketRef.current?.emit("webrtc:offer", {
      deviceId,
      offer: pc.localDescription?.toJSON(),
    });
  };

  const stopStream = () => {
    stopBandwidthMonitor();
    if (pcRef.current) {
      if (selectedKiosk) {
        socketRef.current?.emit("stream:stop", { deviceId: selectedKiosk });
      }
      pcRef.current.close();
      pcRef.current = null;
    }
    dataChannelRef.current = null;
    pendingStreamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setStreaming(false);
  };

  // ─── Bandwidth Monitoring ─────────────────────────────
  const startBandwidthMonitor = useCallback(() => {
    prevBytesRef.current = 0;
    prevTimestampRef.current = 0;
    statsIntervalRef.current = setInterval(async () => {
      const pc = pcRef.current;
      if (!pc) return;
      const stats = await pc.getStats();
      stats.forEach((report) => {
        if (report.type === "inbound-rtp" && report.kind === "video") {
          const now = report.timestamp;
          const bytes = report.bytesReceived;
          if (prevTimestampRef.current > 0) {
            const deltaMs = now - prevTimestampRef.current;
            const deltaBytes = bytes - prevBytesRef.current;
            if (deltaMs > 0) {
              const kbps = Math.round((deltaBytes * 8) / deltaMs);
              setBandwidth(kbps);
            }
          }
          prevBytesRef.current = bytes;
          prevTimestampRef.current = now;
        }
      });
    }, BANDWIDTH_POLL_INTERVAL);
  }, []);

  const stopBandwidthMonitor = useCallback(() => {
    clearInterval(statsIntervalRef.current);
    statsIntervalRef.current = undefined;
    setBandwidth(0);
    prevBytesRef.current = 0;
    prevTimestampRef.current = 0;
  }, []);

  // ─── Apply pending stream after video element mounts ───
  useEffect(() => {
    if (streaming && videoRef.current && pendingStreamRef.current) {
      videoRef.current.srcObject = pendingStreamRef.current;
      videoRef.current.play().catch(() => {});
      pendingStreamRef.current = null;
    }
  }, [streaming]);

  // ─── Remote Control ─────────────────────────────────────
  const sendInput = useCallback(
    (msg: any) => {
      if (dataChannelRef.current?.readyState === "open") {
        dataChannelRef.current.send(JSON.stringify(msg));
      }
    },
    []
  );

  // ─── Quality Control ───────────────────────────────────
  const applyQuality = useCallback((presetKey: string) => {
    const preset = QUALITY_PRESETS[presetKey];
    if (!preset) return;
    setQualityPreset(presetKey);
    qualityPresetRef.current = presetKey;
    sendInput({
      type: "quality",
      maxBitrate: preset.maxBitrate,
      fps: preset.fps,
      scale: preset.scale,
    });
  }, [sendInput]);

  const handleVideoMouseMove = (e: React.MouseEvent) => {
    const rect = videoRef.current?.getBoundingClientRect();
    if (!rect) return;
    sendInput({
      type: "mousemove",
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
    });
  };

  const handleVideoClick = (e: React.MouseEvent) => {
    const rect = videoRef.current?.getBoundingClientRect();
    if (!rect) return;
    sendInput({
      type: "click",
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
    });
  };

  const handleVideoScroll = (e: React.WheelEvent) => {
    sendInput({ type: "scroll", deltaY: e.deltaY });
  };

  // ─── Remote Commands ────────────────────────────────────
  const sendCommand = (command: string, payload?: any) => {
    if (!selectedKiosk) return;
    socketRef.current?.emit("command", { deviceId: selectedKiosk, command, payload });
  };

  // ─── Helpers ────────────────────────────────────────────
  const formatBytes = (b: number) =>
    b ? `${(b / 1024 / 1024).toFixed(1)} MB` : "—";

  const formatBandwidth = (kbps: number) =>
    kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} mbps` : `${kbps} kbps`;

  const timeSince = (iso: string) => {
    const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 5) return "just now";
    if (s < 60) return `${s}s ago`;
    return `${Math.floor(s / 60)}m ago`;
  };

  // ─── Derived State ─────────────────────────────────────
  const selectedKioskData = kiosks.find(k => k.deviceId === selectedKiosk);
  const kioskAspect = selectedKioskData?.health.viewport
    ? `${selectedKioskData.health.viewport.w} / ${selectedKioskData.health.viewport.h}`
    : "3 / 4";

  // ─── Render ─────────────────────────────────────────────
  return (
    <div className="min-h-screen flex" style={{ background: "var(--bg-primary)" }}>
      {/* ─── Sidebar: Kiosk List ──────────────────────────── */}
      <aside
        className="w-72 flex flex-col border-r"
        style={{ borderColor: "var(--border)", background: "var(--bg-secondary)" }}
      >
        {/* Header */}
        <div className="p-5 border-b" style={{ borderColor: "var(--border)" }}>
          <h1
            className="text-lg font-bold tracking-tight"
            style={{ fontFamily: "Space Grotesk, sans-serif" }}
          >
            Kiosk Remote
          </h1>
          <div className="flex items-center gap-2 mt-2 text-[10px] uppercase tracking-wider">
            <div
              className={`w-1.5 h-1.5 rounded-full ${
                connected ? "bg-[var(--accent)]" : "bg-[var(--danger)]"
              }`}
            />
            <span className="text-[var(--text-secondary)]">
              {connected ? "connected" : "disconnected"}
            </span>
          </div>
        </div>

        {/* Device List */}
        <div className="flex-1 overflow-auto p-3">
          <div className="text-[10px] uppercase tracking-wider text-[var(--text-secondary)] px-2 mb-2">
            Devices ({kiosks.length})
          </div>

          {kiosks.length === 0 && (
            <div className="text-center py-8 text-[var(--text-secondary)] text-xs">
              <div className="mb-2 text-2xl opacity-30">📱</div>
              No kiosks connected
              <div className="mt-2 text-[10px] leading-relaxed opacity-70">
                Open /kiosk?deviceId=ipad-001
                <br />
                in another tab to simulate
              </div>
            </div>
          )}

          {kiosks.map((kiosk) => (
            <button
              key={kiosk.deviceId}
              onClick={() => {
                if (selectedKiosk === kiosk.deviceId && streaming) {
                  stopStream();
                } else {
                  startStream(kiosk.deviceId);
                }
              }}
              className={`w-full text-left p-3 rounded-lg mb-1.5 transition-all ${
                selectedKiosk === kiosk.deviceId
                  ? "bg-[var(--accent)]/10 border border-[var(--accent)]/30"
                  : "hover:bg-[var(--bg-tertiary)] border border-transparent"
              }`}
            >
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-sm font-medium">{kiosk.deviceId}</span>
                <div className="w-2 h-2 rounded-full bg-[var(--accent)]" />
              </div>
              <div className="flex items-center gap-3 text-[10px] text-[var(--text-secondary)]">
                {kiosk.health.viewport && (
                  <span>{kiosk.health.viewport.w}×{kiosk.health.viewport.h}</span>
                )}
                <span>♥ {timeSince(kiosk.lastHeartbeat)}</span>
              </div>
              {kiosk.health.memory && (
                <div className="mt-1.5">
                  <div className="flex justify-between text-[9px] text-[var(--text-secondary)] mb-0.5">
                    <span>mem</span>
                    <span>{formatBytes(kiosk.health.memory.used)}</span>
                  </div>
                  <div className="h-1 rounded-full bg-[var(--bg-primary)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--accent)]"
                      style={{
                        width: `${(kiosk.health.memory.used / kiosk.health.memory.total) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </button>
          ))}
        </div>
      </aside>

      {/* ─── Main Content ────────────────────────────────── */}
      <main className="flex-1 flex flex-col">
        {!selectedKiosk ? (
          // Empty state
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="text-5xl mb-4 opacity-20">🖥</div>
              <div className="text-[var(--text-secondary)] text-sm">
                Select a kiosk to start streaming
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Toolbar */}
            <div
              className="flex items-center justify-between px-5 py-3 border-b"
              style={{ borderColor: "var(--border)" }}
            >
              <div className="flex items-center gap-3">
                <span className="text-sm font-medium">{selectedKiosk}</span>
                {streaming && (
                  <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-[var(--danger)]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--danger)] animate-pulse" />
                    live
                  </span>
                )}
                {streaming && (
                  <>
                    <div className="w-px h-4 bg-[var(--border)]" />
                    <div className="flex items-center gap-1">
                      {Object.entries(QUALITY_PRESETS).map(([key, preset]) => (
                        <button
                          key={key}
                          onClick={() => applyQuality(key)}
                          className={`px-2.5 py-1 rounded text-[10px] font-medium uppercase tracking-wider transition-all ${
                            qualityPreset === key
                              ? "bg-[var(--accent)] text-black"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)]"
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                    <div className="w-px h-4 bg-[var(--border)]" />
                    <span className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] tabular-nums">
                      <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
                      {formatBandwidth(bandwidth)}
                    </span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2">
                <ToolbarButton
                  label="Reload"
                  onClick={() => sendCommand("reload")}
                />
                <ToolbarButton
                  label={streaming ? "Stop" : "Stream"}
                  accent={!streaming}
                  danger={streaming}
                  onClick={() =>
                    streaming ? stopStream() : startStream(selectedKiosk)
                  }
                />
              </div>
            </div>

            {/* Video Stream */}
            <div
              ref={videoContainerRef}
              className="flex-1 flex items-center justify-center p-6 relative"
              style={{ background: "#050508" }}
            >
              {!streaming ? (
                <div className="text-center">
                  <div className="text-4xl mb-3 opacity-20">📡</div>
                  <div className="text-[var(--text-secondary)] text-sm mb-4">
                    Click "Stream" to start viewing
                  </div>
                  <button
                    onClick={() => startStream(selectedKiosk)}
                    className="px-6 py-2.5 rounded-lg bg-[var(--accent)] text-black text-sm font-medium hover:brightness-110 transition-all"
                  >
                    Start Stream
                  </button>
                </div>
              ) : (
                <div className="relative max-h-full rounded-lg overflow-hidden border border-[var(--border)] shadow-2xl" style={{ aspectRatio: kioskAspect }}>
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full h-full object-contain bg-black cursor-crosshair"
                    onMouseMove={handleVideoMouseMove}
                    onClick={handleVideoClick}
                    onWheel={handleVideoScroll}
                  />
                  {/* iPad frame overlay */}
                  <div className="absolute inset-0 pointer-events-none rounded-lg border-2 border-white/5" />
                </div>
              )}
            </div>

            {/* Command bar */}
            <div
              className="flex items-center gap-3 px-5 py-3 border-t"
              style={{
                borderColor: "var(--border)",
                background: "var(--bg-secondary)",
              }}
            >
              <div className="flex gap-2">
                <CommandButton
                  label="↻ Reload"
                  onClick={() => sendCommand("reload")}
                />
                <CommandButton
                  label="🏠 Home"
                  onClick={() =>
                    sendCommand("navigate", { url: `/kiosk?deviceId=${selectedKiosk}` })
                  }
                />
              </div>

              <div className="flex-1 flex items-center gap-2">
                <input
                  type="text"
                  value={commandInput}
                  onChange={(e) => setCommandInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && commandInput) {
                      if (commandInput.startsWith("http")) {
                        sendCommand("navigate", { url: commandInput });
                      } else {
                        sendCommand("evaluate", { code: commandInput });
                      }
                      setCommandInput("");
                    }
                  }}
                  placeholder="URL or JS command..."
                  className="flex-1 px-3 py-2 rounded-md text-xs bg-[var(--bg-primary)] border border-[var(--border)] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/50 focus:outline-none focus:border-[var(--accent)]/50"
                />
                <button
                  onClick={() => {
                    if (commandInput) {
                      if (commandInput.startsWith("http")) {
                        sendCommand("navigate", { url: commandInput });
                      } else {
                        sendCommand("evaluate", { code: commandInput });
                      }
                      setCommandInput("");
                    }
                  }}
                  className="px-3 py-2 rounded-md text-xs bg-[var(--bg-tertiary)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--accent)]/30 transition-all"
                >
                  Run
                </button>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

// ─── Small UI Components ──────────────────────────────────
function ToolbarButton({
  label,
  onClick,
  accent,
  danger,
}: {
  label: string;
  onClick: () => void;
  accent?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`px-4 py-1.5 rounded-md text-xs font-medium transition-all ${
        danger
          ? "bg-[rgba(239,68,68,0.1)] text-[var(--danger)] border border-[rgba(239,68,68,0.3)] hover:bg-[rgba(239,68,68,0.2)]"
          : accent
          ? "bg-[var(--accent)] text-black hover:brightness-110"
          : "bg-[var(--bg-tertiary)] text-[var(--text-secondary)] border border-[var(--border)] hover:text-[var(--text-primary)]"
      }`}
    >
      {label}
    </button>
  );
}

function CommandButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="px-3 py-1.5 rounded-md text-[11px] bg-[var(--bg-tertiary)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--accent)]/30 transition-all"
    >
      {label}
    </button>
  );
}
