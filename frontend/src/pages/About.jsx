// src/pages/About.jsx
import React from 'react';
import { claimPathUrl } from '../claimFormats';
import config from '../config';

const CLAIM_HOST = (config.claimWorkerBaseUrl || 'https://acklas.com').replace(/\/+$/, '');
const CLAIM_REQUEST_URL = claimPathUrl(CLAIM_HOST);
const CLAIM_REQUEST_GIF_URL = claimPathUrl(CLAIM_HOST, undefined, 'gif');

const TOC = [
  { id: 's1', label: 'How to play' },
  { id: 's2', label: 'How scoring works' },
  { id: 's3', label: 'Reading the chart' },
  { id: 's4', label: 'Questions' },
  { id: 's5', label: 'System design' },
  { id: 's6', label: 'Data and credits' },
];

const About = () => {
  return (
    <div className="about-sheet">
      <style>{`
        .about-sheet{max-width:1080px;margin:0 auto;display:grid;grid-template-columns:200px minmax(0,1fr);border-left:1.5px solid var(--rule);border-right:1.5px solid var(--rule);min-height:calc(100vh - var(--hdr))}
        /* Divider on .main so the rule runs the full content height (toc is sticky + short). */
        .about-sheet .toc{position:sticky;top:var(--hdr);align-self:start;padding:14px 12px;font-size:12px}
        .about-sheet .main{border-left:1.5px solid var(--rule);min-width:0}
        .about-sheet .toc .k{font-size:10px;font-weight:700;letter-spacing:.04em;color:var(--muted);margin-bottom:8px;text-transform:uppercase}
        .about-sheet .toc a{display:flex;gap:8px;text-decoration:none;padding:3px 0;color:inherit}
        .about-sheet .toc a b{color:var(--muted);font-weight:600;min-width:1.2em}
        .about-sheet .try{margin-top:18px;padding-top:12px;border-top:.75px solid var(--hair)}
        .about-sheet .try code,.about-sheet .try .gif{display:block;font-size:11px;background:var(--fog);border:1px solid var(--rule);padding:6px 8px;margin:6px 0;word-break:break-all}
        .about-sheet .main{padding:0}
        .about-sheet .hero{padding:22px 28px 18px;border-bottom:1.5px solid var(--rule)}
        .about-sheet .hero h1{font-family:var(--font-chrome);font-size:34px;font-weight:700;margin:0 0 10px;line-height:1.15}
        .about-sheet .hero p{margin:0 0 8px;color:var(--ink);font-size:14px;line-height:1.45}
        .about-sheet .hero p:last-child{margin-bottom:0}
        .about-sheet section{display:grid;grid-template-columns:48px minmax(0,1fr);column-gap:8px;align-items:start;padding:18px 28px;border-bottom:1.5px solid var(--rule)}
        .about-sheet section .num{font-size:16px;font-weight:700;font-family:var(--font-chrome);color:var(--muted);line-height:1.15;margin:0}
        .about-sheet section h2{margin:0 0 8px;font-size:16px;font-weight:700;font-family:var(--font-chrome);line-height:1.15}
        .about-sheet section p,.about-sheet section li{font-size:13px;line-height:1.45;margin:0 0 8px}
        .about-sheet section ul{margin:0 0 8px;padding-left:1.2em}
        .about-sheet section .claim-block{display:block;font-size:12px;background:var(--fog);border:1px solid var(--rule);padding:8px 10px;margin:8px 0 12px;word-break:break-all}
        .about-sheet code{font-size:12px;background:var(--fog);padding:1px 4px;border:1px solid var(--hair)}
        .about-sheet .caution{margin:0;padding:14px 28px;background:var(--fog);border-top:1.5px solid var(--rule);font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;line-height:1.4}
        @media (max-width:820px){
          .about-sheet{grid-template-columns:1fr;border-left:0;border-right:0}
          .about-sheet .toc{position:static;border-bottom:1.5px solid var(--rule)}
          .about-sheet .main{border-left:0}
          .about-sheet section{grid-template-columns:32px minmax(0,1fr);padding:14px 16px}
          .about-sheet .hero{padding:16px}
          .about-sheet .hero h1{font-size:26px}
        }
      `}</style>

      <aside className="toc" aria-label="On this sheet">
        <div className="k">On this sheet</div>
        {TOC.map((item, i) => (
          <a key={item.id} href={`#${item.id}`}>
            <b>{i + 1}</b>
            {item.label}
          </a>
        ))}
        <div className="try">
          <div className="k">Try it now</div>
          <p className="hint" style={{ fontSize: 12, margin: '0 0 6px', color: 'var(--muted)' }}>
            Use <b>claim</b> in the header from this browser, or send a request from somewhere else:
          </p>
          <code>{CLAIM_REQUEST_URL}</code>
        </div>
      </aside>

      <div className="main">
        <div className="hero">
          <h1>A territory game played with internet routing.</h1>
          <p>
            Every HTTP request you send to ACKLAS claims the IP from which it came 
            in the name of your faction. That IP is geolocated to a country and region, 
            and associated with the Cloudflare colocation center (colo) that answered your request.
          </p>
          <p>Cloudflare&apos;s{' '}
            <a href="https://www.cloudflare.com/learning/cdn/glossary/anycast-network/">
              anycast network
            </a>{' '}
            decides which of its colos answers your request. Generally that&apos;s the closest one, 
            but not always. Get more claims in a territory than anyone else and it&apos;s yours &mdash; 
            until someone takes it.
          </p>
          <p>
            Inspired by the original <a href="https://ipv4.games">IPv4 Games</a> that runs a similar game over IPv4 space.
          </p>
        </div>

        <section id="s1">
          <div className="num">1</div>
          <div>
            <h2>How to play</h2>
            <p>
              Type a name in the box up top and click <code>CLAIM THIS IP</code>. That&apos;s it, you&apos;ve
              made a claim on the map. One IP won&apos;t get you far, though. It&apos;s up 
              to you to figure out how to scale up your claims.
            </p>
            <p>
              The <code>curl</code> button copies a command to make the same request from a terminal
              (shocker, I know). To claim from somewhere else, send an HTTP request to:
            </p>
            <code className="claim-block">{CLAIM_REQUEST_URL}</code>
            <p>
              The same path with a format suffix works as well. For example:{' '}
              <code>{CLAIM_REQUEST_GIF_URL}</code>.
            </p>
            <p>
              Names may use letters (<code>a-z</code>, <code>A-Z</code>, case-sensitive), digits 
              (<code>0-9</code>), and special characters (<code>@ : + - _</code>) — no spaces or 
              periods though, with the exception of the format suffix. Some filtering to prevent slurs 
              exists as well.
            </p>
            <p>
              A registered format suffix (like <code>.gif</code>) on the path is 
              only for the response shape; it is stripped before the name is recorded. So{' '}
              <code>{claimPathUrl(CLAIM_HOST, 'alice', 'gif')}</code> claims as{' '}
              <code>alice</code>, not <code>alice.gif</code>. Unknown suffixes stay in the name, 
              and invalid names are rejected.
            </p>
          </div>
        </section>

        <section id="s2">
          <div className="num">2</div>
          <div>
            <h2>How scoring works</h2>
            <ul>
              <li>
                <b>Claims:</b> A claim is made by sending an HTTP request to {' '}
                <code>{CLAIM_REQUEST_URL}</code>. 
                Each claim associates an IP address with the named faction, assuming it 
                wasn't already associated with that faction.
              </li>
              <li>
                <b>Factions:</b> A faction is the collection of claims made under 
                the same name &mdash; analogous to empires or nations in the 
                video game <i>Civilization</i>. No accounts or logins required.
              </li>
              <li>
                <b>Unique IPs:</b> Each IPv4 address is one claim per territory and time window. 
                For IPv6, each <code>/48</code> is one claim. Claiming the same address many 
                times still counts as one claim. After a short cooldown the same IP can be 
                claimed again, renewing it across all time windows.
              </li>
              <li>
                <b>Territories:</b> Every claim is scored in four views at once: country, 
                region (state/province), colo, and Atlas (a hybrid of country + region). 
                These four boards are tracked across five rolling time windows (hour, 
                day, week, month, all-time).
              </li>
              <li>
                <b>Holding a territory:</b> The faction with the most claims in a territory 
                holds it. On a tie, the most recent claim wins. Claims expire at the end of 
                their time window unless renewed. When another faction surpasses the current 
                holder, the territory flips.
              </li>
              <li>
                <b>Switching names:</b> Claiming an IP under a different name moves that 
                claim to the new faction. Rate limits prevent rapid flipping of the same IP.
              </li>
            </ul>
          </div>
        </section>

        <section id="s3">
          <div className="num">3</div>
          <div>
            <h2>Reading the chart</h2>
            <p>
              Held land takes the holder&apos;s color and pattern. Use the toggles to switch
              between Atlas, colo, country and region views and between time windows.
            </p>
            <p>
              <b>Atlas</b> is a hybrid view. Large countries are broken out into their 
              regional views (currently the USA, Canada, Australia, Brazil, China, India, 
              Argentina, Mexico, Indonesia, Russia, South Africa and Pakistan) while everywhere 
              else is shown as whole countries. Atlas and Colo boards provide the more balanced
              views, and the Country and Region boards are also available.
            </p>
            <p>
              Click any place to see who holds it. The sidebar shows the current holders and
              a feed of recent claims, flips (a place changing hands) and reroutes (an IP
              landing at a different colo).
            </p>
            <p>The chart updates every few seconds, so it trails your claims by a beat.</p>
          </div>
        </section>

        <section id="s4">
          <div className="num">4</div>
          <div>
            <h2>Questions</h2>
            <p>
              <b>My colo is in another country. Is that a bug?</b> Nope. Anycast follows 
              how networks are routed, not geography. Your country and region come from
              Cloudflare&apos;s IP geolocation, which isn&apos;t always perfect either. 
              And Cloudflare doesn&apos;t route free-plan traffic through every colo, 
              so some will be hard or impossible to reach (if anyone at Cloudflare wants 
              to help sponsor broader colo access, I&apos;m all ears).
            </p>
            <p>
              <b>Can this handle IPv4 Games levels of traffic?</b> Probably not. I&apos;m
              running this on a budget as a side project. I&apos;m not sure how much load
              it&apos;ll attract, but it&apos;ll be interesting to find out.
            </p>
            <p>
              <b>I don&apos;t agree with your borders.</b> They&apos;re game pieces, not
              political statements. They come from publicly available sources like
              OpenStreetMap, Overture Maps and Cloudflare. If something looks off, those
              projects are the place to report it.
            </p>
            <p>
              <b>Is it open source?</b> Yes. The{' '}
              <a href="https://github.com/seanlane/acklas">code is on GitHub</a> under the
              AGPL-3.0 license. Map data and fonts have their own licenses.
            </p>
            <p>
              <b>Why did you make this?</b> I came across <a href="https://ipv4.games">IPv4 Games</a>{' '} 
              and thought it was awesome. Having worked with DNS at AWS Route53 previously, 
              I originally thought about a DNS version using TLDs, but that didn't pan 
              out. Then I started using Cloudflare Workers and thought about a 
              territorial version using anycast and IP geolocation, and here we are.
            </p>
            <p>
              <b>Why is it called Acklas?</b> It was originally called Mapcast, but that 
              name is a bit overloaded. The game is built on HTTP requests, which 
              traditionally have used ACK packets to confirm delivery, and a collection 
              of maps is an Atlas, so ACK + Atlas = Acklas.
            </p>
            <p>
              <b>Where should I send feedback?</b> Open an{' '}
              <a href="https://github.com/seanlane/acklas/issues">issue</a> or{' '}
              <a href="https://github.com/seanlane/acklas/pulls">pull request</a> on GitHub, or
              find me on Twitter/X: <a href="https://x.com/_seanlane">@_seanlane</a>.
            </p>
          </div>
        </section>

        <section id="s5">
          <div className="num">5</div>
          <div>
            <h2>System design</h2>
            <p>
              Cloudflare Workers handle HTTP requests that form the claims and forward them
              to a queue. A scoring service polls the queue, applies updates based on incoming
              claims, and then publishes snapshots back to Cloudflare&apos;s CDN. The website
              checks the CDN regularly for updates and then shows them on the chart.
              There&apos;s
              a bit of nuance in all of that, but I&apos;ll leave most of that to a blog post in
              the near future.
            </p>
          </div>
        </section>

        <section id="s6">
          <div className="num">6</div>
          <div>
            <h2>Data and credits</h2>
            <p>
              For each claim I store the IP, name, network (ASN), colo, country, region,
              metro, city and timestamp. Anything public has the IP masked.
            </p>
            <p>
              Borders come from <a href="https://overturemaps.org/">Overture Maps</a>{' '}
              (OpenStreetMap data, ODbL). The basemap is self-hosted{' '}
              <a href="https://protomaps.com/">Protomaps</a>, ©{' '}
              <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>{' '}
              contributors.
            </p>
            <p>
              Made by <a href="https://x.com/_seanlane">Sean Lane</a>, with love, in Utah.
            </p>
          </div>
        </section>

        <p className="caution" data-testid="about-caution">
          Territory follows routing, not geography.
        </p>
      </div>
    </div>
  );
};

export default About;
