"use client";

import Link from "next/link";

export default function Home() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-8 p-8">
      <div className="text-center">
        <h1
          className="text-4xl font-bold tracking-tight mb-2"
          style={{ fontFamily: "Space Grotesk, sans-serif" }}
        >
          Kiosk Remote
        </h1>
        <p className="text-[var(--text-secondary)] text-sm">
          WebRTC-based remote kiosk management
        </p>
      </div>

      <div className="flex gap-6">
        <Link
          href="/dashboard"
          className="group relative px-8 py-4 rounded-lg border border-[var(--border)] hover:border-[var(--accent)] transition-all duration-300"
        >
          <div className="absolute inset-0 rounded-lg bg-[var(--accent)] opacity-0 group-hover:opacity-5 transition-opacity" />
          <div className="text-lg font-semibold mb-1">Dashboard</div>
          <div className="text-xs text-[var(--text-secondary)]">
            Monitor & control kiosks
          </div>
        </Link>

        <Link
          href="/kiosk?deviceId=ipad-001"
          className="group relative px-8 py-4 rounded-lg border border-[var(--border)] hover:border-[var(--accent)] transition-all duration-300"
        >
          <div className="absolute inset-0 rounded-lg bg-[var(--accent)] opacity-0 group-hover:opacity-5 transition-opacity" />
          <div className="text-lg font-semibold mb-1">Kiosk Mode</div>
          <div className="text-xs text-[var(--text-secondary)]">
            Launch as kiosk device
          </div>
        </Link>
      </div>
    </div>
  );
}
