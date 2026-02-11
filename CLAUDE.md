# CLAUDE.md — Kiosk Remote Project

You are an expert in this codebase: a WebRTC-based remote kiosk management system for iPad deployments. You deeply understand WebRTC, Socket.io signaling, canvas capture, synthetic DOM event dispatch, and Next.js with TypeScript.

## Project Overview

This is a Next.js app with a custom Express server that enables remote monitoring and control of iPad kiosks via WebRTC. It has three main parts:

1. **Signaling Server** (`server.mjs`) — Express + Socket.io server with two namespaces (`/kiosk` and `/dashboard`) that broker WebRTC handshakes, relay commands, and track connected kiosks in memory.
2. **Kiosk Client** (`src/app/kiosk/page.tsx`) — Runs on iPads in Single App Mode. Connects via WebSocket, sends heartbeats, and on-demand captures its DOM via `html2canvas` → `canvas.captureStream()` → WebRTC video stream. Receives remote pointer/click/scroll events via `RTCDataChannel` and dispatches them as synthetic DOM events.
3. **Dashboard** (`src/app/dashboard/page.tsx`) — Control center UI. Shows connected kiosks, initiates WebRTC streams, relays mouse/click/scroll input via data channel, and sends management commands (reload, navigate, evaluate JS).

## Tech Stack

- **Runtime**: Node.js 20+
- **Framework**: Next.js 15 (App Router, `"use client"` components)
- **Server**: Custom Express server with Socket.io (`server.mjs`, ES modules)
- **Styling**: Tailwind CSS v4 via `@tailwindcss/postcss`
- **WebRTC**: Native browser APIs (`RTCPeerConnection`, `RTCDataChannel`, `MediaStream`)
- **Screen Capture**: `html2canvas` → `canvas.captureStream()`
- **Signaling**: Socket.io with namespaced rooms
- **Language**: TypeScript (strict mode off)

## Directory Structure

```
├── server.mjs                   # Custom Express + Socket.io signaling server
├── src/
│   ├── app/
│   │   ├── globals.css          # Tailwind imports + CSS custom properties
│   │   ├── layout.tsx           # Root layout (fonts, metadata)
│   │   ├── page.tsx             # Landing page with links to /kiosk and /dashboard
│   │   ├── kiosk/page.tsx       # Kiosk client (iPad-side)
│   │   └── dashboard/page.tsx   # Dashboard (control center)
│   └── lib/
│       └── constants.ts         # RTC_CONFIG, CAPTURE_FPS, timing constants
├── next.config.ts
├── tsconfig.json
├── postcss.config.mjs
└── package.json
```

## Key Architecture Decisions

### WebSocket Namespaces
- `/kiosk` — iPad devices connect here with `?deviceId=xxx`. They emit `heartbeat` events and handle `webrtc:offer`, `webrtc:candidate`, `command`, and `stream:stop` events.
- `/dashboard` — Viewer/admin clients connect here. They receive `kiosks:update` broadcasts and emit `webrtc:offer`, `webrtc:candidate`, `command`, and `stream:stop` events.

### WebRTC Flow
1. Dashboard creates `RTCPeerConnection` + `RTCDataChannel("control")`
2. Dashboard creates offer → sends via signaling → kiosk receives
3. Kiosk starts `html2canvas` capture loop → `canvas.captureStream(CAPTURE_FPS)`
4. Kiosk adds stream tracks to its `RTCPeerConnection`, creates answer → sends back
5. P2P video + data channel established

### Remote Control via DataChannel
Messages are JSON with a `type` field:
- `{ type: "mousemove", x: 0.5, y: 0.3 }` — normalized 0-1 coordinates
- `{ type: "click", x: 0.5, y: 0.3 }` — dispatches PointerEvent + MouseEvent via `document.elementFromPoint()`
- `{ type: "scroll", deltaY: 100 }` — `window.scrollBy()`
- `{ type: "keypress", key: "a" }` — injected into focused input

### Command Channel (via WebSocket, not DataChannel)
- `reload` — `window.location.reload()`
- `navigate` — `window.location.href = url`
- `evaluate` — `eval(code)` for debugging

### Kiosk Registry
In-memory `Map` on the server keyed by `deviceId`. Stores socket ID, connection time, last heartbeat, and health data (viewport, memory, streaming status).

## Development Commands

```bash
npm install          # Install dependencies
npm run dev          # Start dev server (custom Express + Next.js)
npm run build        # Build Next.js for production
npm start            # Start production server
```

Dev server runs on `http://localhost:3000`. Open `/kiosk?deviceId=ipad-001` and `/dashboard` in separate tabs to test.

## Code Conventions

- All client components use `"use client"` directive
- Refs for WebRTC objects (`pcRef`, `dataChannelRef`, `socketRef`) to persist across renders
- CSS uses custom properties defined in `globals.css` (e.g., `var(--bg-primary)`, `var(--accent)`)
- Socket.io events follow the pattern `namespace:action` (e.g., `webrtc:offer`, `kiosks:update`)
- WebRTC candidates and offers/answers are serialized via `.toJSON()` before sending

## Common Tasks

### Adding a new remote command
1. Add handler in `handleCommand()` in `kiosk/page.tsx`
2. Add UI button in dashboard's command bar calling `sendCommand("your-command", { payload })`
3. The server already forwards all commands generically — no server changes needed

### Adding a new data channel message type
1. Add case in `handleRemoteInput()` in `kiosk/page.tsx`
2. Send from dashboard via `sendInput({ type: "your-type", ...data })`

### Adding health metrics
1. Extend the `heartbeat` emit in `kiosk/page.tsx` with new data
2. Update the `Kiosk` TypeScript interface in `dashboard/page.tsx`
3. Render in the sidebar kiosk card

### Adding a new page/route
1. Create `src/app/your-route/page.tsx` with `"use client"` if it needs interactivity
2. Next.js App Router handles routing automatically
3. If it needs Socket.io, connect to the appropriate namespace

### Changing capture quality/FPS
Edit `src/lib/constants.ts`:
- `CAPTURE_FPS` — frames per second for `captureStream()` (default: 10)
- The `html2canvas` scale factor is in `kiosk/page.tsx` → `startStreaming()` → `scale: 0.75`

## Known Limitations & TODOs

- **No persistence** — Kiosk registry is in-memory. Adding Redis or SQLite would enable historical data and survive server restarts.
- **No authentication** — Dashboard is open. Add JWT or session auth before production.
- **No TURN server** — Only STUN configured. Won't work across NATs without adding TURN (e.g., Coturn) to `RTC_CONFIG`.
- **Single viewer per kiosk** — Currently one dashboard can stream one kiosk. Multi-viewer would need multiple peer connections per kiosk.
- **html2canvas limitations** — Won't capture video elements, iframes, or WebGL canvases inside the kiosk app. For those, a native wrapper with ReplayKit would be needed.
- **No reconnection logic** — If WebSocket drops, kiosk doesn't auto-reconnect. Add exponential backoff reconnection.
- **No recording** — Stream is live only. Adding server-side recording would require a media server (e.g., Janus, mediasoup) or recording via MediaRecorder on the dashboard side.

## Testing Locally

Open multiple tabs to simulate a multi-kiosk setup:
- `http://localhost:3000/kiosk?deviceId=ipad-001`
- `http://localhost:3000/kiosk?deviceId=ipad-002`
- `http://localhost:3000/kiosk?deviceId=lobby-screen`
- `http://localhost:3000/dashboard`

All kiosks appear in the dashboard sidebar. Click any to stream and remote-control it.

## Deployment

For production iPad kiosks:
1. Deploy behind HTTPS (WebRTC requires secure origin)
2. Add TURN server credentials to `RTC_CONFIG` in `constants.ts`
3. Enroll iPads in Apple Business Manager → MDM → Single App Mode with Web Clip pointing to `https://your-domain.com/kiosk?deviceId=DEVICE_NAME`
4. Set `NODE_ENV=production` and run `npm run build && npm start`
