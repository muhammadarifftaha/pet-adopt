import { connection, NextResponse } from 'next/server'

// Lightweight liveness probe for hosting platforms and uptime monitors.
export async function GET() {
  // Per request: without this the answer is built once at build and sent with a year-long
  // s-maxage, so a proxy or CDN could keep saying "ok" for a server that is down.
  await connection()
  return NextResponse.json({ ok: true })
}
