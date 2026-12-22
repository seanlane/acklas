import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import worker from '../src/index';

const validRow = {
  name: 'alice',
  country: 'US',
  region: 'US-UT',
  colo: 'SLC',
  time_ms: 1_700_000_000_000,
  ip: '203.x.x.x',
};

async function openFeedSocket() {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request('https://feed.test/ws', { headers: { Upgrade: 'websocket' } }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  expect(ws).toBeTruthy();
  ws!.accept();
  return ws!;
}

function nextMessage(ws: WebSocket, timeoutMs = 1000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for ws message')), timeoutMs);
    const onMessage = (event: MessageEvent) => {
      clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      try {
        resolve(JSON.parse(String(event.data)));
      } catch (err) {
        reject(err);
      }
    };
    ws.addEventListener('message', onMessage);
  });
}

function expectNoMessage(ws: WebSocket, waitMs = 50): Promise<void> {
  return new Promise((resolve, reject) => {
    const onMessage = () => {
      clearTimeout(timer);
      reject(new Error('unexpected ws message'));
    };
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMessage);
      resolve();
    }, waitMs);
    ws.addEventListener('message', onMessage);
  });
}

describe('feed-worker', () => {
  it('healthz', async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request('https://feed.test/healthz'), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });

  it('rejects publish without bearer', async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request('https://feed.test/publish', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'feed', generated_at_ms: 1 }),
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(401);
  });

  it('accepts publish with bearer and reaches the hub', async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request('https://feed.test/publish', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: `Bearer ${env.FEED_PUBLISH_TOKEN}`,
        },
        body: JSON.stringify({
          type: 'feed',
          generated_at_ms: 1_700_000_000_000,
          events: [],
          recents: [],
        }),
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });

  it('rejects non-upgrade GET /ws', async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request('https://feed.test/ws'), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(426);
  });

  it('appendClaim fans type:claim to an open socket', async () => {
    const ws = await openFeedSocket();
    const pending = nextMessage(ws);
    const result = await env.FEED_HUB.getByName('global').appendClaim(validRow);
    expect(result).toMatchObject({ ok: true });
    expect(await pending).toEqual({ type: 'claim', row: validRow });
    ws.close();
  });

  it('invalid appendClaim does not broadcast', async () => {
    const ws = await openFeedSocket();
    expect(await env.FEED_HUB.getByName('global').appendClaim({})).toEqual({
      ok: false,
      error: 'invalid row',
    });
    expect(await env.FEED_HUB.getByName('global').appendClaim({ ...validRow, name: '' })).toEqual({
      ok: false,
      error: 'invalid row',
    });
    await expectNoMessage(ws);
    ws.close();
  });

  it('Dallas publish still delivers type:feed on the same socket', async () => {
    const ws = await openFeedSocket();
    const pending = nextMessage(ws);
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request('https://feed.test/publish', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: `Bearer ${env.FEED_PUBLISH_TOKEN}`,
        },
        body: JSON.stringify({
          type: 'feed',
          generated_at_ms: 1_700_000_000_000,
          events: [],
          recents: [],
        }),
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    expect(await pending).toEqual({
      type: 'feed',
      generated_at_ms: 1_700_000_000_000,
      events: [],
      recents: [],
    });
    ws.close();
  });
});
