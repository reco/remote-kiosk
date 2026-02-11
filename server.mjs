import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import next from "next";

const dev = process.env.NODE_ENV !== "production";
const hostname = "0.0.0.0";
const port = parseInt(process.env.PORT || "3000", 10);

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

// In-memory kiosk registry
const kiosks = new Map();

app.prepare().then(() => {
  const server = express();
  const httpServer = createServer(server);

  const io = new Server(httpServer, {
    cors: { origin: "*", methods: ["GET", "POST"] },
    path: "/socket.io",
  });

  // ── Kiosk namespace ──────────────────────────────────────
  const kioskNs = io.of("/kiosk");

  kioskNs.on("connection", (socket) => {
    const deviceId = socket.handshake.query.deviceId;
    console.log(`[Kiosk] Connected: ${deviceId}`);

    kiosks.set(deviceId, {
      socketId: socket.id,
      deviceId,
      connectedAt: new Date().toISOString(),
      lastHeartbeat: new Date().toISOString(),
      status: "online",
      health: {},
    });

    // Broadcast updated kiosk list to all dashboard clients
    dashNs.emit("kiosks:update", getKioskList());

    // Heartbeat from kiosk
    socket.on("heartbeat", (data) => {
      const kiosk = kiosks.get(deviceId);
      if (kiosk) {
        kiosk.lastHeartbeat = new Date().toISOString();
        kiosk.health = data || {};
        dashNs.emit("kiosks:update", getKioskList());
      }
    });

    // WebRTC signaling: kiosk sends answer/candidate to dashboard
    socket.on("webrtc:answer", ({ viewerId, answer }) => {
      dashNs.to(viewerId).emit("webrtc:answer", { deviceId, answer });
    });

    socket.on("webrtc:candidate", ({ viewerId, candidate }) => {
      dashNs.to(viewerId).emit("webrtc:candidate", { deviceId, candidate });
    });

    socket.on("disconnect", () => {
      console.log(`[Kiosk] Disconnected: ${deviceId}`);
      kiosks.delete(deviceId);
      dashNs.emit("kiosks:update", getKioskList());
    });
  });

  // ── Dashboard namespace ──────────────────────────────────
  const dashNs = io.of("/dashboard");

  dashNs.on("connection", (socket) => {
    console.log(`[Dashboard] Viewer connected: ${socket.id}`);

    // Send current kiosk list
    socket.emit("kiosks:update", getKioskList());

    // WebRTC signaling: dashboard sends offer/candidate to kiosk
    socket.on("webrtc:offer", ({ deviceId, offer }) => {
      const kiosk = kiosks.get(deviceId);
      if (kiosk) {
        kioskNs.to(kiosk.socketId).emit("webrtc:offer", {
          viewerId: socket.id,
          offer,
        });
      }
    });

    socket.on("webrtc:candidate", ({ deviceId, candidate }) => {
      const kiosk = kiosks.get(deviceId);
      if (kiosk) {
        kioskNs.to(kiosk.socketId).emit("webrtc:candidate", {
          viewerId: socket.id,
          candidate,
        });
      }
    });

    // Remote commands to kiosk
    socket.on("command", ({ deviceId, command, payload }) => {
      const kiosk = kiosks.get(deviceId);
      if (kiosk) {
        kioskNs.to(kiosk.socketId).emit("command", { command, payload });
        console.log(`[Command] ${command} → ${deviceId}`);
      }
    });

    // Stop stream request
    socket.on("stream:stop", ({ deviceId }) => {
      const kiosk = kiosks.get(deviceId);
      if (kiosk) {
        kioskNs.to(kiosk.socketId).emit("stream:stop");
      }
    });

    socket.on("disconnect", () => {
      console.log(`[Dashboard] Viewer disconnected: ${socket.id}`);
    });
  });

  // ── REST API ─────────────────────────────────────────────
  server.get("/api/kiosks", (req, res) => {
    res.json(getKioskList());
  });

  // Next.js request handler
  server.all("/{*path}", (req, res) => {
    return handle(req, res);
  });

  httpServer.listen(port, hostname, () => {
    console.log(`\n🖥  Kiosk Remote Server running on http://${hostname}:${port}`);
    console.log(`   Dashboard: http://localhost:${port}/dashboard`);
    console.log(`   Kiosk:     http://localhost:${port}/kiosk?deviceId=ipad-001\n`);
  });
});

function getKioskList() {
  return Array.from(kiosks.values()).map(({ socketId, ...rest }) => rest);
}
