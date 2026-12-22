import { DurableObject } from 'cloudflare:workers';

export type FeedPublishBody = {
  type: 'feed';
  generated_at_ms: number;
  events?: unknown[];
  recents?: unknown[];
};

/** Live claim row broadcast to sockets. Fields match snapshot recents. */
export type ClaimRow = {
  name: string;
  country: string | null;
  region: string | null;
  colo: string | null;
  time_ms: number;
  ip: string;
};

function isPlaceField(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/** Accept only the six locked recents fields. Extra keys are ignored, not forwarded. */
export function parseClaimRow(row: unknown): ClaimRow | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  if (typeof r.name !== 'string' || r.name.length === 0) return null;
  if (typeof r.time_ms !== 'number' || !Number.isFinite(r.time_ms)) return null;
  if (!isPlaceField(r.country) || !isPlaceField(r.region) || !isPlaceField(r.colo)) return null;
  if (typeof r.ip !== 'string') return null;
  return {
    name: r.name,
    country: r.country,
    region: r.region,
    colo: r.colo,
    time_ms: r.time_ms,
    ip: r.ip,
  };
}

/**
 * Single global fan-out hub for chart feed deltas.
 * Uses acceptWebSocket (hibernation) so idle tabs do not burn duration GB-s.
 */
export class FeedHub extends DurableObject {
  sessions: Map<WebSocket, { id: string }>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sessions = new Map();

    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as { id?: string } | null;
      if (attachment?.id) {
        this.sessions.set(ws, { id: attachment.id });
      }
    }

    // Application ping/pong — does not wake hibernated sockets / bill duration.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request: Request): Promise<Response> {
    const upgrade = request.headers.get('Upgrade');
    if (upgrade?.toLowerCase() === 'websocket') {
      return this.acceptClient();
    }

    if (request.method === 'POST') {
      return this.publish(request);
    }

    return new Response('expected websocket upgrade or POST', { status: 400 });
  }

  private acceptClient(): Response {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const id = crypto.randomUUID();
    server.serializeAttachment({ id });
    this.sessions.set(server, { id });
    return new Response(null, { status: 101, webSocket: client });
  }

  private async publish(request: Request): Promise<Response> {
    let body: FeedPublishBody;
    try {
      body = (await request.json()) as FeedPublishBody;
    } catch {
      return Response.json({ ok: false, error: 'invalid json' }, { status: 400 });
    }
    if (body?.type !== 'feed' || !Number.isFinite(body.generated_at_ms)) {
      return Response.json({ ok: false, error: 'invalid body' }, { status: 400 });
    }

    const payload = JSON.stringify({
      type: 'feed',
      generated_at_ms: body.generated_at_ms,
      events: Array.isArray(body.events) ? body.events : [],
      recents: Array.isArray(body.recents) ? body.recents : [],
    });

    return Response.json({ ok: true, clients: this.fanout(payload) });
  }

  /**
   * Cross-script RPC from claim-worker. Broadcasts one accepted claim; does not persist.
   * v1 payload is exactly `{type:"claim", row}` — no batch frame.
   */
  async appendClaim(row: unknown): Promise<{ ok: true; clients: number } | { ok: false; error: string }> {
    const parsed = parseClaimRow(row);
    if (!parsed) {
      return { ok: false, error: 'invalid row' };
    }
    const payload = JSON.stringify({ type: 'claim', row: parsed });
    return { ok: true, clients: this.fanout(payload) };
  }

  private fanout(payload: string): number {
    let sent = 0;
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
        sent += 1;
      } catch {
        // Drop broken sockets; close handler cleans sessions.
      }
    }
    return sent;
  }

  async webSocketMessage(ws: WebSocket, _message: string | ArrayBuffer): Promise<void> {
    // Clients should rely on auto ping/pong. Ignore app messages.
    void ws;
    void _message;
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.sessions.delete(ws);
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.sessions.delete(ws);
    try {
      ws.close(1011, 'error');
    } catch {
      // already closed
    }
  }
}
