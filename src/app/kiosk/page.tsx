"use client";

import { useEffect, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";
import { RTC_CONFIG, CAPTURE_FPS, HEARTBEAT_INTERVAL, QUALITY_PRESETS, DEFAULT_QUALITY_PRESET } from "@/lib/constants";

// ─── Types ──────────────────────────────────────────────────
interface RemotePointer {
  x: number;
  y: number;
  visible: boolean;
  clicking: boolean;
}

// ─── Main Kiosk Component ───────────────────────────────────
export default function KioskPage() {
  const [deviceId, setDeviceId] = useState<string>("unknown");
  const [connected, setConnected] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [remotePointer, setRemotePointer] = useState<RemotePointer>({
    x: 0, y: 0, visible: false, clicking: false,
  });

  const socketRef = useRef<Socket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const captureRef = useRef<HTMLCanvasElement | null>(null);
  const appRef = useRef<HTMLDivElement | null>(null);
  const animFrameRef = useRef<number>(0);
  const renderingRef = useRef(false);
  const pointerTimeoutRef = useRef<NodeJS.Timeout>(undefined);
  const currentFpsRef = useRef(QUALITY_PRESETS[DEFAULT_QUALITY_PRESET].fps);
  const currentScaleRef = useRef(QUALITY_PRESETS[DEFAULT_QUALITY_PRESET].scale);
  const frameIntervalRef = useRef(1000 / QUALITY_PRESETS[DEFAULT_QUALITY_PRESET].fps);

  // ─── Socket Connection ──────────────────────────────────
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("deviceId") || `ipad-${Math.random().toString(36).slice(2, 6)}`;
    setDeviceId(id);

    const socket = io("/kiosk", { query: { deviceId: id } });
    socketRef.current = socket;

    socket.on("connect", () => {
      console.log(`[Kiosk] Connected as ${id}`);
      setConnected(true);
    });

    socket.on("disconnect", () => {
      setConnected(false);
      cleanupStream();
    });

    // Incoming WebRTC offer from dashboard viewer
    socket.on("webrtc:offer", async ({ viewerId, offer }) => {
      console.log(`[Kiosk] Received offer from viewer ${viewerId}`);
      await startStreaming(viewerId, offer);
    });

    // ICE candidate from viewer
    socket.on("webrtc:candidate", async ({ viewerId, candidate }) => {
      if (pcRef.current && candidate) {
        await pcRef.current.addIceCandidate(new RTCIceCandidate(candidate));
      }
    });

    // Stop stream command
    socket.on("stream:stop", () => {
      cleanupStream();
    });

    // Remote commands
    socket.on("command", ({ command, payload }) => {
      handleCommand(command, payload);
    });

    // Heartbeat
    const heartbeat = setInterval(() => {
      if (socket.connected) {
        socket.emit("heartbeat", {
          viewport: { w: window.innerWidth, h: window.innerHeight },
          memory: (performance as any).memory
            ? {
                used: (performance as any).memory.usedJSHeapSize,
                total: (performance as any).memory.totalJSHeapSize,
              }
            : null,
          streaming: !!pcRef.current,
          timestamp: Date.now(),
        });
      }
    }, HEARTBEAT_INTERVAL);

    return () => {
      clearInterval(heartbeat);
      cleanupStream();
      socket.disconnect();
    };
  }, []);

  // ─── WebRTC Stream ──────────────────────────────────────
  const startStreaming = async (viewerId: string, offer: RTCSessionDescriptionInit) => {
    cleanupStream();

    const canvas = captureRef.current;
    if (!canvas) return;

    // 1. Size the canvas
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    // 2. Create 2D context and fill background BEFORE captureStream
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.fillStyle = "#0a0a0f";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // 3. Pre-import html2canvas and render first real frame
    const { default: html2canvas } = await import("html2canvas");

    if (appRef.current) {
      try {
        const firstFrame = await html2canvas(appRef.current, {
          scale: currentScaleRef.current, logging: false, useCORS: true, backgroundColor: "#0a0a0f",
        });
        ctx.drawImage(firstFrame, 0, 0, canvas.width, canvas.height);
      } catch (err) {
        console.error("[Kiosk] First frame render failed:", err);
      }
    }

    // 4. NOW create captureStream — canvas has context + real content
    // No args = auto-capture on every canvas draw; draw loop timing controls effective FPS
    const stream = canvas.captureStream();

    // 5. Create peer connection and add tracks
    const pc = new RTCPeerConnection(RTC_CONFIG);
    pcRef.current = pc;
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));

    // 6. Start draw loop (reuses pre-imported html2canvas)
    let lastFrame = 0;

    const drawLoop = (timestamp: number) => {
      if (timestamp - lastFrame >= frameIntervalRef.current && !renderingRef.current) {
        renderingRef.current = true;
        if (appRef.current && captureRef.current) {
          html2canvas(appRef.current, {
            scale: currentScaleRef.current,
            logging: false,
            useCORS: true,
            backgroundColor: "#0a0a0f",
          })
            .then((tempCanvas) => {
              const c = captureRef.current!.getContext("2d", { willReadFrequently: true });
              if (c) {
                c.drawImage(tempCanvas, 0, 0, captureRef.current!.width, captureRef.current!.height);
              }
              renderingRef.current = false;
            })
            .catch((err) => {
              console.error("[Kiosk] html2canvas error:", err);
              renderingRef.current = false;
            });
        } else {
          renderingRef.current = false;
        }
        lastFrame = timestamp;
      }
      animFrameRef.current = requestAnimationFrame(drawLoop);
    };
    animFrameRef.current = requestAnimationFrame(drawLoop);

    // Handle data channel for remote control
    pc.ondatachannel = (event) => {
      const channel = event.channel;
      dataChannelRef.current = channel;

      channel.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          handleRemoteInput(msg);
        } catch {}
      };
    };

    // ICE candidates → send to viewer
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socketRef.current?.emit("webrtc:candidate", {
          viewerId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      console.log(`[Kiosk] WebRTC state: ${pc.connectionState}`);
      if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
        cleanupStream();
      }
    };

    // Set remote description (offer) and create answer
    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    socketRef.current?.emit("webrtc:answer", {
      viewerId,
      answer: pc.localDescription?.toJSON(),
    });

    setStreaming(true);
    console.log("[Kiosk] Streaming started");
  };

  const cleanupStream = () => {
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    renderingRef.current = false;
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    dataChannelRef.current = null;
    setStreaming(false);
    setRemotePointer((p) => ({ ...p, visible: false }));
  };

  // ─── Remote Input Handling ──────────────────────────────
  const handleRemoteInput = (msg: any) => {
    switch (msg.type) {
      case "mousemove": {
        const x = msg.x * window.innerWidth;
        const y = msg.y * window.innerHeight;
        setRemotePointer({ x, y, visible: true, clicking: false });

        // Auto-hide pointer after inactivity
        clearTimeout(pointerTimeoutRef.current);
        pointerTimeoutRef.current = setTimeout(() => {
          setRemotePointer((p) => ({ ...p, visible: false }));
        }, 3000);
        break;
      }
      case "click": {
        const cx = msg.x * window.innerWidth;
        const cy = msg.y * window.innerHeight;
        setRemotePointer({ x: cx, y: cy, visible: true, clicking: true });
        setTimeout(() => setRemotePointer((p) => ({ ...p, clicking: false })), 200);

        // Dispatch synthetic click
        const el = document.elementFromPoint(cx, cy);
        if (el) {
          el.dispatchEvent(
            new PointerEvent("pointerdown", { clientX: cx, clientY: cy, bubbles: true })
          );
          el.dispatchEvent(
            new PointerEvent("pointerup", { clientX: cx, clientY: cy, bubbles: true })
          );
          el.dispatchEvent(
            new MouseEvent("click", { clientX: cx, clientY: cy, bubbles: true })
          );
        }
        break;
      }
      case "scroll": {
        window.scrollBy({ top: msg.deltaY, behavior: "smooth" });
        break;
      }
      case "keypress": {
        const active = document.activeElement as HTMLInputElement;
        if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
          active.value += msg.key;
          active.dispatchEvent(new Event("input", { bubbles: true }));
        }
        break;
      }
      case "quality": {
        // Update capture parameters
        if (msg.fps) {
          currentFpsRef.current = msg.fps;
          frameIntervalRef.current = 1000 / msg.fps;
        }
        if (msg.scale) {
          currentScaleRef.current = msg.scale;
        }
        // Apply bitrate constraint via RTCRtpSender
        const pc = pcRef.current;
        if (pc) {
          const sender = pc.getSenders().find((s) => s.track?.kind === "video");
          if (sender) {
            const params = sender.getParameters();
            if (!params.encodings || params.encodings.length === 0) {
              params.encodings = [{}];
            }
            if (msg.maxBitrate != null) {
              params.encodings[0].maxBitrate = msg.maxBitrate;
            } else {
              delete params.encodings[0].maxBitrate;
            }
            sender.setParameters(params).catch((err) => {
              console.error("[Kiosk] Failed to set bitrate:", err);
            });
          }
        }
        console.log(`[Kiosk] Quality updated: fps=${msg.fps}, scale=${msg.scale}, bitrate=${msg.maxBitrate}`);
        break;
      }
    }
  };

  // ─── Remote Commands ────────────────────────────────────
  const handleCommand = (command: string, payload: any) => {
    switch (command) {
      case "reload":
        window.location.reload();
        break;
      case "navigate":
        if (payload?.url) window.location.href = payload.url;
        break;
      case "evaluate":
        if (payload?.code) {
          try { eval(payload.code); } catch (e) { console.error(e); }
        }
        break;
    }
  };

  // ─── Render ─────────────────────────────────────────────
  return (
    <>
      {/* Capture canvas — used by html2canvas → captureStream() for WebRTC */}
      <canvas
        ref={captureRef}
        className="fixed top-0 left-0 w-full h-full pointer-events-none"
        style={{ zIndex: -1 }}
      />

      {/* Remote pointer overlay */}
      {remotePointer.visible && (
        <div
          className="fixed z-[9999] pointer-events-none transition-all duration-75"
          style={{
            left: remotePointer.x - 10,
            top: remotePointer.y - 10,
          }}
        >
          {/* Outer ring */}
          <div
            className={`w-5 h-5 rounded-full border-2 transition-all duration-150 ${
              remotePointer.clicking
                ? "border-[var(--danger)] bg-[rgba(239,68,68,0.3)] scale-150"
                : "border-[var(--accent)] bg-[rgba(34,214,122,0.2)]"
            }`}
          />
          {/* Center dot */}
          <div
            className="absolute top-1/2 left-1/2 w-1 h-1 rounded-full bg-white -translate-x-1/2 -translate-y-1/2"
          />
        </div>
      )}

      {/* Status bar (visible for POC, hide in production) */}
      <div className="fixed top-0 left-0 right-0 z-50 flex items-center justify-between px-4 py-2 text-[10px] tracking-wider uppercase"
        style={{ background: "rgba(10,10,15,0.9)", borderBottom: "1px solid var(--border)" }}
      >
        <div className="flex items-center gap-3">
          <div className={`w-1.5 h-1.5 rounded-full ${connected ? "bg-[var(--accent)]" : "bg-[var(--danger)]"}`} />
          <span className="text-[var(--text-secondary)]">{deviceId}</span>
        </div>
        <div className="flex items-center gap-3">
          {streaming && (
            <span className="flex items-center gap-1.5 text-[var(--danger)]">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--danger)] animate-pulse" />
              streaming
            </span>
          )}
          <span className="text-[var(--text-secondary)]">
            {connected ? "connected" : "disconnected"}
          </span>
        </div>
      </div>

      {/* ─── Demo Kiosk App ─────────────────────────────── */}
      <div ref={appRef} className="min-h-screen pt-10" style={{ background: "var(--bg-primary)" }}>
        <DemoKioskApp />
      </div>
    </>
  );
}

// ─── Demo Kiosk App (replace with your actual web app) ────
function DemoKioskApp() {
  const [activeTab, setActiveTab] = useState("menu");
  const [cart, setCart] = useState<string[]>([]);
  const [notification, setNotification] = useState("");

  const menuItems = [
    { id: "1", name: "Espresso", price: "$4.50", emoji: "☕" },
    { id: "2", name: "Cappuccino", price: "$5.50", emoji: "🥛" },
    { id: "3", name: "Matcha Latte", price: "$6.00", emoji: "🍵" },
    { id: "4", name: "Cold Brew", price: "$5.00", emoji: "🧊" },
    { id: "5", name: "Croissant", price: "$3.50", emoji: "🥐" },
    { id: "6", name: "Avocado Toast", price: "$8.00", emoji: "🥑" },
  ];

  const addToCart = (name: string) => {
    setCart((c) => [...c, name]);
    setNotification(`Added ${name}`);
    setTimeout(() => setNotification(""), 2000);
  };

  return (
    <div className="max-w-md mx-auto px-6 py-8">
      {/* Header */}
      <div className="text-center mb-8">
        <h1
          className="text-3xl font-bold mb-1"
          style={{ fontFamily: "Space Grotesk, sans-serif" }}
        >
          ☕ Brew Station
        </h1>
        <p className="text-sm text-[var(--text-secondary)]">Self-service kiosk</p>
      </div>

      {/* Tab bar */}
      <div className="flex gap-2 mb-6">
        {["menu", "cart", "info"].map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`flex-1 py-2.5 rounded-lg text-xs uppercase tracking-wider font-medium transition-all ${
              activeTab === tab
                ? "bg-[var(--accent)] text-black"
                : "bg-[var(--bg-tertiary)] text-[var(--text-secondary)] hover:bg-[var(--border)]"
            }`}
          >
            {tab} {tab === "cart" && cart.length > 0 ? `(${cart.length})` : ""}
          </button>
        ))}
      </div>

      {/* Notification */}
      {notification && (
        <div className="mb-4 py-2 px-4 rounded-lg bg-[rgba(34,214,122,0.1)] border border-[rgba(34,214,122,0.3)] text-[var(--accent)] text-sm text-center">
          {notification}
        </div>
      )}

      {/* Content */}
      {activeTab === "menu" && (
        <div className="grid grid-cols-2 gap-3">
          {menuItems.map((item) => (
            <button
              key={item.id}
              onClick={() => addToCart(item.name)}
              className="p-4 rounded-xl border border-[var(--border)] hover:border-[var(--accent)] bg-[var(--bg-secondary)] transition-all active:scale-95 text-left"
            >
              <div className="text-2xl mb-2">{item.emoji}</div>
              <div className="text-sm font-medium">{item.name}</div>
              <div className="text-xs text-[var(--accent)] mt-1">{item.price}</div>
            </button>
          ))}
        </div>
      )}

      {activeTab === "cart" && (
        <div className="space-y-3">
          {cart.length === 0 ? (
            <div className="text-center py-12 text-[var(--text-secondary)] text-sm">
              Cart is empty
            </div>
          ) : (
            <>
              {cart.map((item, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between py-3 px-4 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)]"
                >
                  <span className="text-sm">{item}</span>
                  <button
                    onClick={() => setCart((c) => c.filter((_, idx) => idx !== i))}
                    className="text-xs text-[var(--danger)] hover:brightness-125"
                  >
                    remove
                  </button>
                </div>
              ))}
              <button className="w-full py-3 rounded-lg bg-[var(--accent)] text-black font-medium text-sm hover:brightness-110 transition-all">
                Place Order ({cart.length} items)
              </button>
            </>
          )}
        </div>
      )}

      {activeTab === "info" && (
        <div className="space-y-4 text-sm text-[var(--text-secondary)]">
          <div className="p-4 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)]">
            <div className="font-medium text-[var(--text-primary)] mb-2">About</div>
            <p>This is a demo kiosk app for testing remote management via WebRTC.</p>
          </div>
          <div className="p-4 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)]">
            <div className="font-medium text-[var(--text-primary)] mb-2">Device Info</div>
            <p>Screen: {typeof window !== "undefined" ? `${window.innerWidth}×${window.innerHeight}` : "—"}</p>
            <p>UA: {typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 60) + "…" : "—"}</p>
          </div>
        </div>
      )}
    </div>
  );
}
