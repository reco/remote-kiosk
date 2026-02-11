# Kiosk Remote — WebRTC iPad Management POC

Remote monitor, stream, and control iPad kiosks via WebRTC. No native code required.

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        Signaling Server                         │
│                  (Express + Socket.io + Next.js)                │
│                                                                 │
│   /kiosk namespace              /dashboard namespace            │
│   - heartbeats                  - kiosk list updates            │
│   - WebRTC signaling            - WebRTC signaling              │
│   - remote commands             - command dispatch              │
└──────────┬─────────────────────────────────┬────────────────────┘
           │ WebSocket                       │ WebSocket
           │                                 │
   ┌───────▼────────┐              ┌─────────▼──────────┐
   │   iPad Kiosk   │◄── WebRTC ──►│    Dashboard UI    │
   │   /kiosk page  │   video +    │  /dashboard page   │
   │                │   data ch    │                     │
   │ • canvas cap   │              │ • video player      │
   │ • event replay │              │ • mouse/click relay  │
   │ • health stats │              │ • command bar        │
   └────────────────┘              └──────────────────────┘
```

## Quick Start

```bash
npm install
npm run dev
```

Open two browser tabs:
1. **Kiosk**: http://localhost:3000/kiosk?deviceId=ipad-001
2. **Dashboard**: http://localhost:3000/dashboard

In the dashboard, click the kiosk device in the sidebar, then click "Stream" to start the live video feed. Move your mouse over the video to see the remote pointer. Click to interact with the kiosk app.

## How It Works

### Idle State
Each kiosk connects via WebSocket and sends heartbeats every 5 seconds with viewport size, memory usage, and status. The dashboard shows all connected kiosks in real-time.

### On-Demand Streaming
When you click "Stream" on a kiosk:
1. Dashboard creates an `RTCPeerConnection` with a data channel
2. Sends a WebRTC offer to the kiosk via the signaling server
3. Kiosk receives the offer, starts capturing its DOM via `html2canvas` into a canvas
4. Kiosk calls `canvas.captureStream()` to create a `MediaStream`
5. Kiosk adds the stream track to its `RTCPeerConnection` and sends an answer
6. WebRTC peer connection is established — video streams directly P2P

### Remote Control
The `RTCDataChannel` carries input events:
- **Mouse move**: Normalized coordinates (0-1) → scaled to kiosk viewport → remote pointer rendered
- **Click**: Same coordinate mapping → `document.elementFromPoint()` → synthetic `PointerEvent` + `MouseEvent` dispatched
- **Scroll**: `deltaY` relayed → `window.scrollBy()` on kiosk
- **Keyboard**: Key events relayed → injected into focused input elements

### Remote Commands
The WebSocket command channel supports:
- `reload` — `window.location.reload()`
- `navigate` — Navigate to a URL
- `evaluate` — Execute arbitrary JS (for debugging)

## Deployment Notes

### For Real iPad Kiosks
1. Enroll iPads in Apple Business Manager
2. Use an MDM (Jamf, Mosyle, etc.) to:
   - Enable Single App Mode locked to Safari with your kiosk URL
   - Suppress notifications and iOS update prompts
   - Enable remote restart capability
3. Deploy as a Web Clip pointing to `https://your-server.com/kiosk?deviceId=DEVICE_NAME`
4. The signaling server should be deployed behind HTTPS (required for WebRTC)

### TURN Server
For kiosks behind NAT or on different networks, you'll need a TURN server for WebRTC relay:
```js
// Add to RTC_CONFIG in src/lib/constants.ts
{
  urls: "turn:your-turn-server.com:3478",
  username: "user",
  credential: "pass"
}
```
[Coturn](https://github.com/coturn/coturn) is a good open-source TURN server.

### Scaling
- For many kiosks, consider using rooms/groups in the Socket.io namespaces
- The signaling server is lightweight — it only handles initial handshake + heartbeats
- Video streams are P2P (or via TURN), not through the server

## Project Structure

```
├── server.mjs                   # Custom Express + Socket.io server
├── src/
│   ├── app/
│   │   ├── layout.tsx           # Root layout
│   │   ├── page.tsx             # Landing page
│   │   ├── kiosk/page.tsx       # Kiosk client (runs on iPads)
│   │   └── dashboard/page.tsx   # Dashboard (remote control UI)
│   └── lib/
│       └── constants.ts         # WebRTC config, timing constants
├── next.config.ts
├── tsconfig.json
└── package.json
```
