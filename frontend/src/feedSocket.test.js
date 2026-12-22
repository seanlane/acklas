import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { connectFeedSocket } from './feedSocket';

describe('connectFeedSocket', () => {
  let instances;

  beforeEach(() => {
    instances = [];
    vi.stubGlobal(
      'WebSocket',
      class FakeWS {
        static OPEN = 1;
        constructor(url) {
          this.url = url;
          this.listeners = {};
          instances.push(this);
        }
        addEventListener(type, fn) {
          (this.listeners[type] ??= []).push(fn);
        }
        close() {
          this.closed = true;
        }
        emit(type, ev) {
          for (const fn of this.listeners[type] || []) fn(ev);
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('no-ops when url empty', () => {
    const onFeed = vi.fn();
    const dispose = connectFeedSocket('', onFeed);
    expect(instances).toHaveLength(0);
    dispose();
  });

  it('parses feed messages', () => {
    const onFeed = vi.fn();
    const dispose = connectFeedSocket('wss://feed.test/ws', onFeed);
    expect(instances).toHaveLength(1);
    instances[0].emit('message', {
      data: JSON.stringify({
        type: 'feed',
        generated_at_ms: 42,
        events: [{ kind: 'flip' }],
        recents: [{ name: 'a' }],
      }),
    });
    expect(onFeed).toHaveBeenCalledWith({
      generated_at_ms: 42,
      events: [{ kind: 'flip' }],
      recents: [{ name: 'a' }],
    });
    dispose();
  });

  it('ignores non-feed payloads', () => {
    const onFeed = vi.fn();
    const dispose = connectFeedSocket('wss://feed.test/ws', onFeed);
    instances[0].emit('message', { data: JSON.stringify({ type: 'pong' }) });
    expect(onFeed).not.toHaveBeenCalled();
    dispose();
  });

  it('delivers type:claim rows to onClaim', () => {
    const onFeed = vi.fn();
    const onClaim = vi.fn();
    const dispose = connectFeedSocket('wss://feed.test/ws', onFeed, onClaim);
    instances[0].emit('message', {
      data: JSON.stringify({
        type: 'claim',
        row: {
          name: 'alice',
          country: 'US',
          region: 'US-UT',
          colo: 'SLC',
          time_ms: 42,
          ip: '203.x.x.x',
        },
      }),
    });
    expect(onClaim).toHaveBeenCalledWith({
      name: 'alice',
      country: 'US',
      region: 'US-UT',
      colo: 'SLC',
      time_ms: 42,
      ip: '203.x.x.x',
    });
    expect(onFeed).not.toHaveBeenCalled();
    dispose();
  });

  it('delivers each valid type:claims row and skips bad ones', () => {
    const onClaim = vi.fn();
    const dispose = connectFeedSocket('wss://feed.test/ws', vi.fn(), onClaim);
    instances[0].emit('message', {
      data: JSON.stringify({
        type: 'claims',
        rows: [
          { name: 'alice', country: 'US', region: 'US-UT', colo: 'SLC', time_ms: 1, ip: '' },
          { name: '', time_ms: 2 },
          { country: 'US', time_ms: 3 },
          { name: 'bob', country: null, region: null, colo: 'SJC', time_ms: 4, ip: '1.x.x.x' },
        ],
      }),
    });
    expect(onClaim).toHaveBeenCalledTimes(2);
    expect(onClaim.mock.calls[0][0].name).toBe('alice');
    expect(onClaim.mock.calls[1][0].name).toBe('bob');
    dispose();
  });

  it('ignores type:claims with missing rows and malformed claims', () => {
    const onClaim = vi.fn();
    const dispose = connectFeedSocket('wss://feed.test/ws', vi.fn(), onClaim);
    instances[0].emit('message', { data: JSON.stringify({ type: 'claims' }) });
    instances[0].emit('message', { data: JSON.stringify({ type: 'claim', row: { name: 'x' } }) });
    expect(onClaim).not.toHaveBeenCalled();
    dispose();
  });
});
