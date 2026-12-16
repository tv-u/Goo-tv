import fs from 'node:fs';
import path from 'node:path';

const ORIGIN = (process.env.SITE_URL || 'https://goo-tv.pages.dev').replace(/\/+$/, '');
const MAX_PAGES = Math.max(1, Number(process.env.TMDB_MAX_PAGES || 25));
const CHUNK_SIZE = Math.min(50000, Math.max(1, Number(process.env.SITEMAP_CHUNK_SIZE || 45000)));

function slugify(value) {
  return String(value || 'title')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'title';
}

function escXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

function loadTmdbKeys() {
  const found = new Set();
  if (process.env.TMDB_API_KEY && process.env.TMDB_API_KEY.trim()) {
    found.add(process.env.TMDB_API_KEY.trim());
  }
  const tmdbServicePath = path.resolve('src/services/tmdb.ts');
  if (fs.existsSync(tmdbServicePath)) {
    const src = fs.readFileSync(tmdbServicePath, 'utf8');
    for (const m of src.matchAll(/['"]([a-f0-9]{32})['"]/gi)) {
      found.add(m[1]);
    }
    for (const m of src.matchAll(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g)) {
      found.add(m[0]);
    }
  }
  return [...found];
}

async function tmdbFetch(keys, endpoint, params = {}) {
  let lastErr = null;
  for (const key of keys) {
    const url = new URL(`https://api.themoviedb.org/3${endpoint}`);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }
    const headers = { Accept: 'application/json' };
    if (key.startsWith('eyJ')) {
      headers.Authorization = `Bearer ${key}`;
    } else {
      url.searchParams.set('api_key', key);
    }
    try {
      const res = await fetch(url, { headers });
      if (res.ok) return await res.json();
      lastErr = new Error(`TMDB ${res.status} on ${endpoint}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Failed TMDB request: ${endpoint}`);
}

function extractSeedIdsFromExistingSitemap() {
  const seeds = [];
  const candidateFiles = ['public/sitemap.xml', 'dist/sitemap.xml'];
  for (const file of candidateFiles) {
    const full = path.resolve(file);
    if (!fs.existsSync(full)) continue;
    const xml = fs.readFileSync(full, 'utf8');
    for (const m of xml.matchAll(/\/(movie|tv)\/(\d+)(?:\/([^<\s/]+))?/gi)) {
      seeds.push({
        media_type: m[1].toLowerCase(),
        id: Number(m[2]),
        slug: m[3] || ''
      });
    }
  }
  return seeds;
}

async function collectFromTmdb(keys) {
  const map = new Map();
  const sources = [
    { type: 'movie', endpoint: '/movie/popular' },
    { type: 'movie', endpoint: '/movie/top_rated' },
    { type: 'movie', endpoint: '/discover/movie' },
    { type: 'tv', endpoint: '/tv/popular' },
    { type: 'tv', endpoint: '/tv/top_rated' },
    { type: 'tv', endpoint: '/discover/tv' }
  ];

  for (const src of sources) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const data = await tmdbFetch(keys, src.endpoint, {
        language: 'en-US',
        page,
        ...(src.endpoint.startsWith('/discover/') ? { sort_by: 'popularity.desc' } : {})
      });
      const rows = Array.isArray(data.results) ? data.results : [];
      if (!rows.length) break;

      for (const item of rows) {
        if (!item || typeof item.id !== 'number') continue;
        const title = src.type === 'movie' ? (item.title || item.original_title) : (item.name || item.original_name);
        if (!title) continue;

        const hasRating =
          typeof item.vote_average === 'number' &&
          item.vote_average > 0 &&
          typeof item.vote_count === 'number' &&
          item.vote_count > 0;

        const key = `${src.type}-${item.id}`;
        const slug = slugify(title);
        const route = `/${src.type}/${item.id}/${slug}`;
        const releaseDate = src.type === 'movie' ? (item.release_date || '') : (item.first_air_date || '');

        map.set(key, {
          id: item.id,
          media_type: src.type,
          title,
          slug,
          path: route,
          url: `${ORIGIN}${route}`,
          overview: item.overview || '',
          release_date: releaseDate,
          poster_path: item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '',
          vote_average: hasRating ? Number(item.vote_average.toFixed(1)) : null,
          vote_count: hasRating ? item.vote_count : 0,
          popularity: typeof item.popularity === 'number' ? item.popularity : 0
        });
      }

      if (page >= Math.min(Number(data.total_pages || 1), MAX_PAGES)) break;
    }
  }

  return [...map.values()].sort((a, b) => b.popularity - a.popularity);
}

async function collectFromSeeds(keys, seeds) {
  const map = new Map();
  for (const seed of seeds) {
    if (!seed.id || !['movie', 'tv'].includes(seed.media_type)) continue;
    const key = `${seed.media_type}-${seed.id}`;
    if (map.has(key)) continue;

    if (keys.length) {
      try {
        const item = await tmdbFetch(keys, `/${seed.media_type}/${seed.id}`, { language: 'en-US' });
        const title = seed.media_type === 'movie' ? (item.title || item.original_title) : (item.name || item.original_name);
        if (title) {
          const hasRating =
            typeof item.vote_average === 'number' &&
            item.vote_average > 0 &&
            typeof item.vote_count === 'number' &&
            item.vote_count > 0;
          const slug = slugify(title);
          const route = `/${seed.media_type}/${item.id}/${slug}`;
          const releaseDate = seed.media_type === 'movie' ? (item.release_date || '') : (item.first_air_date || '');
          map.set(key, {
            id: item.id,
            media_type: seed.media_type,
            title,
            slug,
            path: route,
            url: `${ORIGIN}${route}`,
            overview: item.overview || '',
            release_date: releaseDate,
            poster_path: item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '',
            vote_average: hasRating ? Number(item.vote_average.toFixed(1)) : null,
            vote_count: hasRating ? item.vote_count : 0,
            popularity: typeof item.popularity === 'number' ? item.popularity : 0
          });
          continue;
        }
      } catch {
        // Fallback to seed record if individual fetch fails
      }
    }

    const fallbackTitle = seed.slug ? seed.slug.replace(/-/g, ' ') : `${seed.media_type.toUpperCase()} ${seed.id}`;
    const slug = slugify(seed.slug || fallbackTitle);
    const route = `/${seed.media_type}/${seed.id}/${slug}`;
    map.set(key, {
      id: seed.id,
      media_type: seed.media_type,
      title: fallbackTitle,
      slug,
      path: route,
      url: `${ORIGIN}${route}`,
      overview: `${fallbackTitle} information and streaming details on GOO TV.`,
      release_date: '',
      poster_path: '',
      vote_average: null,
      vote_count: 0,
      popularity: 0
    });
  }
  return [...map.values()];
}

function buildJsonLd(item) {
  const schema = {
    '@context': 'https://schema.org',
    '@type': item.media_type === 'movie' ? 'Movie' : 'TVSeries',
    name: item.title,
    url: item.url,
    description: item.overview || `${item.title} details on GOO TV.`,
    ...(item.poster_path ? { image: item.poster_path } : {}),
    ...(item.release_date ? { datePublished: item.release_date } : {}),
    ...(typeof item.vote_average === 'number' && item.vote_average > 0 && typeof item.vote_count === 'number' && item.vote_count > 0
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: Number(item.vote_average.toFixed(1)),
            bestRating: 10,
            ratingCount: item.vote_count
          }
        }
      : {})
  };
  return JSON.stringify(schema).replace(/</g, '\\u003c');
}

function writeSplitSitemaps(items) {
  const nowDate = new Date().toISOString().slice(0, 10);
  const staticUrls = ['/', '/about', '/terms', '/privacy', '/dmca'].map((p) => ({
    loc: `${ORIGIN}${p === '/' ? '/' : p}`,
    lastmod: nowDate
  }));

  const allUrls = [
    ...staticUrls,
    ...items.map((it) => ({
      loc: it.url,
      lastmod: it.release_date && /^\d{4}-\d{2}-\d{2}$/.test(it.release_date) ? it.release_date : nowDate
    }))
  ];

  const totalChunks = Math.max(1, Math.ceil(allUrls.length / CHUNK_SIZE));
  const publicSitemapsDir = path.resolve('public/sitemaps');
  const distSitemapsDir = path.resolve('dist/sitemaps');
  fs.mkdirSync(publicSitemapsDir, { recursive: true });
  fs.mkdirSync(distSitemapsDir, { recursive: true });

  for (const dir of [publicSitemapsDir, distSitemapsDir]) {
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.xml')) fs.unlinkSync(path.join(dir, f));
    }
  }

  const sitemapLocs = [];
  for (let i = 0; i < totalChunks; i++) {
    const slice = allUrls.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    const fileName = `sitemap-${i + 1}.xml`;
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...slice.map(
        (u) => `  <url><loc>${escXml(u.loc)}</loc><lastmod>${escXml(u.lastmod)}</lastmod></url>`
      ),
      '</urlset>'
    ].join('\n');

    fs.writeFileSync(path.join(publicSitemapsDir, fileName), xml, 'utf8');
    fs.writeFileSync(path.join(distSitemapsDir, fileName), xml, 'utf8');
    sitemapLocs.push(`${ORIGIN}/sitemaps/${fileName}`);
  }

  const indexXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...sitemapLocs.map(
      (loc) => `  <sitemap><loc>${escXml(loc)}</loc><lastmod>${nowDate}</lastmod></sitemap>`
    ),
    '</sitemapindex>'
  ].join('\n');

  fs.writeFileSync(path.resolve('public/sitemap.xml'), indexXml, 'utf8');
  fs.writeFileSync(path.resolve('dist/sitemap.xml'), indexXml, 'utf8');
  return { totalUrls: allUrls.length, totalChunks };
}

function injectOrReplaceHead(html, { pageTitle, desc, canonical, ogType, poster, jsonLd }) {
  let out = html;

  if (/<title>[\s\S]*?<\/title>/i.test(out)) {
    out = out.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escHtml(pageTitle)}</title>`);
  } else {
    out = out.replace(/<\/head>/i, `  <title>${escHtml(pageTitle)}</title>\n</head>`);
  }

  if (/<meta[^>]+name=["']description["'][^>]*>/i.test(out)) {
    out = out.replace(
      /<meta[^>]+name=["']description["'][^>]*>/i,
      `<meta name="description" content="${escHtml(desc)}">`
    );
  } else {
    out = out.replace(/<\/head>/i, `  <meta name="description" content="${escHtml(desc)}">\n</head>`);
  }

  if (/<link[^>]+rel=["']canonical["'][^>]*>/i.test(out)) {
    out = out.replace(
      /<link[^>]+rel=["']canonical["'][^>]*>/i,
      `<link rel="canonical" href="${escHtml(canonical)}">`
    );
  } else {
    out = out.replace(/<\/head>/i, `  <link rel="canonical" href="${escHtml(canonical)}">\n</head>`);
  }

  if (/<script[^>]+type=["']application\/ld\+json["'][\s\S]*?<\/script>/i.test(out)) {
    out = out.replace(
      /<script[^>]+type=["']application\/ld\+json["'][\s\S]*?<\/script>/i,
      `<script type="application/ld+json">${jsonLd}</script>`
    );
  } else {
    out = out.replace(/<\/head>/i, `  <script type="application/ld+json">${jsonLd}</script>\n</head>`);
  }

  const ogTags = [
    `<meta property="og:type" content="${escHtml(ogType)}">`,
    `<meta property="og:title" content="${escHtml(pageTitle)}">`,
    `<meta property="og:description" content="${escHtml(desc)}">`,
    `<meta property="og:url" content="${escHtml(canonical)}">`,
    poster ? `<meta property="og:image" content="${escHtml(poster)}">` : ''
  ].filter(Boolean).join('\n  ');

  if (!out.includes('property="og:url"')) {
    out = out.replace(/<\/head>/i, `  ${ogTags}\n</head>`);
  } else {
    out = out.replace(/<meta[^>]+property=["']og:url["'][^>]*>/i, `<meta property="og:url" content="${escHtml(canonical)}">`);
    out = out.replace(/<meta[^>]+property=["']og:title["'][^>]*>/i, `<meta property="og:title" content="${escHtml(pageTitle)}">`);
    out = out.replace(/<meta[^>]+property=["']og:description["'][^>]*>/i, `<meta property="og:description" content="${escHtml(desc)}">`);
  }

  return out;
}

function prerenderPages(items) {
  const distIndexPath = path.resolve('dist/index.html');
  if (!fs.existsSync(distIndexPath)) {
    throw new Error('dist/index.html missing; run vite build first.');
  }
  const baseHtml = fs.readFileSync(distIndexPath, 'utf8');

  for (const item of items) {
    const year = item.release_date ? item.release_date.slice(0, 4) : '';
    const label = item.media_type === 'movie' ? 'Movie' : 'TV Series';
    const pageTitle = year
      ? `${item.title} (${year}) - ${label} | GOO TV`
      : `${item.title} - ${label} | GOO TV`;
    const desc = (item.overview || `${item.title} ${label} details and streaming guide on GOO TV.`).slice(0, 160);
    const jsonLd = buildJsonLd(item);

    const html = injectOrReplaceHead(baseHtml, {
      pageTitle,
      desc,
      canonical: item.url,
      ogType: item.media_type === 'movie' ? 'video.movie' : 'video.tv_show',
      poster: item.poster_path,
      jsonLd
    });

    const outDir = path.resolve('dist', item.media_type, String(item.id), item.slug);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf8');
  }
}

async function main() {
  const keys = loadTmdbKeys();
  const seeds = extractSeedIdsFromExistingSitemap();
  let items = [];

  if (keys.length) {
    try {
      items = await collectFromTmdb(keys);
    } catch (err) {
      console.warn('TMDB list sync warning:', err.message);
    }
  }

  if (seeds.length) {
    const seedItems = await collectFromSeeds(keys, seeds);
    const merged = new Map();
    for (const it of [...items, ...seedItems]) {
      merged.set(`${it.media_type}-${it.id}`, it);
    }
    items = [...merged.values()];
  }

  if (!items.length) {
    throw new Error('No TMDB movie/TV items available to sync.');
  }

  fs.mkdirSync(path.resolve('src/lib'), { recursive: true });
  fs.writeFileSync(path.resolve('src/lib/tmdb-seo-catalog.json'), JSON.stringify(items, null, 2), 'utf8');

  prerenderPages(items);
  const { totalUrls, totalChunks } = writeSplitSitemaps(items);
  console.log(`Synced ${items.length} media items, ${totalUrls} sitemap URLs across ${totalChunks} sitemap file(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
