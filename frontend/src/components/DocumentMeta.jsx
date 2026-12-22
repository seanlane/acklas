import { useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

const SITE = 'ACKLas';
const DEFAULT_DESC = 'A territory game played with internet routing.';

function pageTitle(name) {
  return `${name} · ${SITE}`;
}

function titleFor(pathname, searchParams) {
  if (pathname === '/about') return pageTitle('About');
  if (pathname === '/history') return pageTitle('History');
  if (pathname === '/faction') {
    const name = searchParams.get('name');
    return pageTitle(name || 'Faction');
  }
  if (pathname === '/territory') {
    const id = searchParams.get('id');
    return pageTitle(id || 'Territory');
  }
  if (pathname === '/') return pageTitle('Chart');
  return pageTitle('Not found');
}

function ensureMeta(attr, key, content) {
  let el = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

/**
 * Per-route document title + description / Open Graph tags.
 */
export default function DocumentMeta() {
  const { pathname } = useLocation();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    const title = titleFor(pathname, searchParams);
    document.title = title;
    ensureMeta('name', 'description', DEFAULT_DESC);
    ensureMeta('property', 'og:title', title);
    ensureMeta('property', 'og:description', DEFAULT_DESC);
    ensureMeta('property', 'og:type', 'website');
    ensureMeta('property', 'og:site_name', SITE);
    const origin = window.location.origin;
    const canon = `${origin}${pathname}${window.location.search}`;
    ensureMeta('property', 'og:url', canon);
    const ogImage = `${origin}/og-v2.jpg`;
    ensureMeta('property', 'og:image', ogImage);
    ensureMeta('property', 'og:image:width', '1200');
    ensureMeta('property', 'og:image:height', '630');
    ensureMeta('name', 'twitter:card', 'summary_large_image');
    ensureMeta('name', 'twitter:image', ogImage);
  }, [pathname, searchParams]);

  return null;
}
