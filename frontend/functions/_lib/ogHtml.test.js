import { describe, it, expect } from 'vitest';
import {
  applyOgTags,
  claimWorkerOrigin,
  escapeHtml,
  isOgBot,
  territoryOg,
  factionOg,
} from './ogHtml.js';

describe('ogHtml', () => {
  it('escapes HTML', () => {
    expect(escapeHtml(`a<"&>'`)).toBe('a&lt;&quot;&amp;&gt;&#39;');
  });

  it('detects preview bots', () => {
    expect(isOgBot('Slackbot-LinkExpanding 1.0')).toBe(true);
    expect(isOgBot('Mozilla/5.0 Chrome/120')).toBe(false);
  });

  it('builds user / territory cards', () => {
    expect(factionOg('https://acklas.com', 'alice').title).toBe('alice · ACKLas');
    expect(factionOg('https://acklas.com', '').title).toBe('Faction · ACKLas');
    expect(territoryOg('https://acklas.com', 'SLC').title).toBe('SLC · ACKLas');
    expect(factionOg('https://acklas.com', 'alice').image).toBe(
      'https://acklas.com/og-v2.jpg',
    );
    expect(claimWorkerOrigin('https://acklas.com')).toBe('https://acklas.com');
    expect(claimWorkerOrigin('https://www.acklas.com')).toBe('https://acklas.com');
    expect(claimWorkerOrigin('https://dev.acklas.com')).toBe('https://dev.acklas.com');
    expect(territoryOg('https://acklas.com', 'SLC').url).toBe(
      'https://acklas.com/territory?id=SLC',
    );
    expect(factionOg('https://acklas.com', '').description).toBe(
      'A territory game played with internet routing.',
    );
    expect(factionOg('https://acklas.com', '').image).toBe('https://acklas.com/og-v2.jpg');
  });

  it('rewrites title and og tags in index html', () => {
    const html = `<!doctype html><html><head>
<title>Chart · ACKLas</title>
<meta name="description" content="old" />
<meta property="og:title" content="Chart · ACKLas" />
<meta property="og:image" content="https://acklas.com/og.jpg" />
</head><body></body></html>`;
    const out = applyOgTags(html, {
      title: 'alice · ACKLas',
      description: 'alice on acklas',
      url: 'https://acklas.com/faction?name=alice',
      image: 'https://acklas.com/og-v2.jpg',
    });
    expect(out).toContain('<title>alice · ACKLas</title>');
    expect(out).toContain('property="og:title" content="alice · ACKLas"');
    expect(out).toContain('property="og:url" content="https://acklas.com/faction?name=alice"');
    expect(out).toContain('name="description" content="alice on acklas"');
    expect(out).toContain('property="og:image" content="https://acklas.com/og-v2.jpg"');
    expect(out).toContain('name="twitter:image" content="https://acklas.com/og-v2.jpg"');
    expect(out).not.toContain('og.jpg');
  });
});
