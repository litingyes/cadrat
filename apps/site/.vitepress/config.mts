import { defineConfig } from 'vitepress';
import wasm from 'vite-plugin-wasm';

const SITE_URL = 'https://cadrat.dev';
const SITE_NAME = 'Cadrat';
const SITE_DESCRIPTION =
  'A framework-agnostic, CRDT-native block editor kernel for human-in-the-loop AI editing.';

export default defineConfig({
  title: SITE_NAME,
  description: SITE_DESCRIPTION,
  cleanUrls: true,
  sitemap: {
    hostname: SITE_URL,
  },
  head: [
    ['meta', { property: 'og:site_name', content: SITE_NAME }],
    ['meta', { name: 'twitter:card', content: 'summary' }],
  ],
  transformHead({ pageData }) {
    const rawPath = pageData.relativePath
      .replace(/(^|\/)index\.md$/, '$1')
      .replace(/\.md$/, '');
    const canonicalPath = rawPath ? `/${rawPath}` : '/';
    const canonicalUrl = `${SITE_URL}${canonicalPath}`;
    const pageTitle = pageData.title
      ? `${pageData.title} | ${SITE_NAME}`
      : SITE_NAME;
    const pageDescription = pageData.description || SITE_DESCRIPTION;
    const isGuide = canonicalPath.startsWith('/guide/');
    const isPlayground = canonicalPath === '/playground';
    const isHome = canonicalPath === '/';

    const jsonLd = isHome
      ? [
          {
            '@context': 'https://schema.org',
            '@type': 'WebSite',
            name: SITE_NAME,
            url: SITE_URL,
            description: SITE_DESCRIPTION,
            sameAs: ['https://github.com/litingyes/cadrat'],
          },
          {
            '@context': 'https://schema.org',
            '@type': 'SoftwareApplication',
            name: SITE_NAME,
            applicationCategory: 'DeveloperApplication',
            operatingSystem: 'Web',
            url: SITE_URL,
            description: SITE_DESCRIPTION,
            softwareVersion: '1.0.0',
            codeRepository: 'https://github.com/litingyes/cadrat',
            offers: {
              '@type': 'Offer',
              price: '0',
              priceCurrency: 'USD',
            },
          },
        ]
      : isPlayground
        ? {
            '@context': 'https://schema.org',
            '@type': 'WebApplication',
            name: pageTitle,
            applicationCategory: 'DeveloperApplication',
            operatingSystem: 'Web',
            url: canonicalUrl,
            description: pageDescription,
            sameAs: ['https://github.com/litingyes/cadrat'],
            offers: {
              '@type': 'Offer',
              price: '0',
              priceCurrency: 'USD',
            },
          }
        : isGuide
          ? {
              '@context': 'https://schema.org',
              '@type': 'TechArticle',
              headline: pageData.title || SITE_NAME,
              url: canonicalUrl,
              description: pageDescription,
              publisher: {
                '@type': 'Organization',
                name: SITE_NAME,
                url: SITE_URL,
                sameAs: ['https://github.com/litingyes/cadrat'],
              },
            }
          : {
              '@context': 'https://schema.org',
              '@type': 'WebPage',
              name: pageTitle,
              url: canonicalUrl,
              description: pageDescription,
            };

    return [
      ['link', { rel: 'canonical', href: canonicalUrl }],
      ['meta', { property: 'og:title', content: pageTitle }],
      ['meta', { property: 'og:description', content: pageDescription }],
      ['meta', { property: 'og:type', content: isGuide ? 'article' : 'website' }],
      ['meta', { property: 'og:url', content: canonicalUrl }],
      ['meta', { name: 'twitter:title', content: pageTitle }],
      ['meta', { name: 'twitter:description', content: pageDescription }],
      ['script', { type: 'application/ld+json' }, JSON.stringify(jsonLd)],
    ];
  },
  themeConfig: {
    nav: [
      { text: 'Guide', link: '/guide/getting-started' },
      { text: 'Architecture', link: '/guide/architecture' },
      { text: 'Benchmarks', link: '/guide/packages-and-benchmarks' },
      { text: 'Playground', link: '/playground' },
    ],
    sidebar: [
      {
        text: 'Introduction',
        items: [
          { text: 'Getting Started', link: '/guide/getting-started' },
          { text: 'Architecture', link: '/guide/architecture' },
        ],
      },
      {
        text: 'Core Guides',
        items: [
          { text: 'AI Proposals & Shadow State', link: '/guide/ai-and-shadow-state' },
          { text: 'Sync & Frontier Time-Travel', link: '/guide/sync-and-time-travel' },
          { text: 'Plugins, Storage & Virtualization', link: '/guide/plugins-and-storage' },
          { text: 'Packages & Benchmarks (v1.0)', link: '/guide/packages-and-benchmarks' },
        ],
      },
      {
        text: 'Interactive',
        items: [
          { text: 'Playground (Workbench)', link: '/playground' },
          { text: 'Web Component & Dual-Peer Demo', link: '/demo/' },
        ],
      },
    ],
    socialLinks: [
      { icon: 'github', link: 'https://github.com/litingyes/cadrat' },
    ],
  },
  vue: {
    template: {
      compilerOptions: {
        isCustomElement: (tag: string) => tag.startsWith('cadrat-'),
      },
    },
  },
  vite: {
    plugins: [wasm()],
    resolve: {
      // Vite 8 resolves loro-crdt's browser.default (sync XHR) in production builds;
      // force the bundler entry so WASM loads cleanly via vite-plugin-wasm.
      alias: [{ find: /^loro-crdt$/, replacement: 'loro-crdt/bundler' }],
    },
    optimizeDeps: {
      exclude: ['loro-crdt'],
    },
    worker: {
      format: 'es',
    },
    build: {
      target: 'esnext',
    },
  },
});
