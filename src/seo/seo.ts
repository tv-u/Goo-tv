export interface SeoMetaInput {
  title?: string;
  description?: string;
  canonicalPath?: string;
  image?: string;
  mediaType?: 'movie' | 'tv' | 'website';
  releaseDate?: string;
  ratingValue?: number | null;
  ratingCount?: number | null;
}

function getCleanPath(): string {
  if (typeof window === 'undefined') return '/';
  const cleaned = (window.location.pathname || '/').replace(/\/+$/, '');
  return cleaned || '/';
}

export function isMediaSeoPath(pathname?: string): boolean {
  const target = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/');
  return /^\/(movie|tv)\/\d+(?:\/[^/]+)?\/?$/.test(target);
}

export function applySeo(meta: SeoMetaInput = {}): void {
  if (typeof document === 'undefined') return;
  if (isMediaSeoPath() && !meta.canonicalPath) return;

  const cleanPath = (meta.canonicalPath || getCleanPath()).replace(/\/+$/, '') || '/';
  const canonicalUrl = `https://goo-tv.pages.dev${cleanPath}`;

  if (meta.title) document.title = meta.title;

  if (meta.description) {
    let descEl = document.querySelector('meta[name="description"]') as HTMLMetaElement | null;
    if (!descEl) {
      descEl = document.createElement('meta');
      descEl.name = 'description';
      document.head.appendChild(descEl);
    }
    descEl.content = meta.description;
  }

  let canonEl = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!canonEl) {
    canonEl = document.createElement('link');
    canonEl.rel = 'canonical';
    document.head.appendChild(canonEl);
  }
  canonEl.href = canonicalUrl;

  if (meta.mediaType === 'movie' || meta.mediaType === 'tv') {
    const schema: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': meta.mediaType === 'tv' ? 'TVSeries' : 'Movie',
      name: meta.title || 'Untitled',
      url: canonicalUrl
    };
    if (meta.description) schema.description = meta.description;
    if (meta.image) schema.image = meta.image;
    if (meta.releaseDate) schema.datePublished = meta.releaseDate;
    if (
      typeof meta.ratingValue === 'number' &&
      Number.isFinite(meta.ratingValue) &&
      meta.ratingValue > 0 &&
      typeof meta.ratingCount === 'number' &&
      Number.isFinite(meta.ratingCount) &&
      meta.ratingCount > 0
    ) {
      schema.aggregateRating = {
        '@type': 'AggregateRating',
        ratingValue: Number(meta.ratingValue.toFixed(1)),
        bestRating: 10,
        ratingCount: Math.round(meta.ratingCount)
      };
    }

    let scriptEl = document.getElementById('goo-tv-jsonld') as HTMLScriptElement | null;
    if (!scriptEl) scriptEl = document.querySelector('script[type="application/ld+json"]') as HTMLScriptElement | null;
    if (!scriptEl) {
      scriptEl = document.createElement('script');
      scriptEl.type = 'application/ld+json';
      document.head.appendChild(scriptEl);
    }
    scriptEl.textContent = JSON.stringify(schema);
  }
}
