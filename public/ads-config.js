/**
 * PuckPulse Display Advertising Configuration
 *
 * Flip `enabled: true` once you paste your publisher ID & slot IDs (or sponsor card).
 * Note: Google AdSense requires a top-level custom domain (not *.pages.dev).
 * Direct sponsor/affiliate banners (`provider: 'sponsor'`) work immediately on any host.
 */
export const AD_CONFIG = {
  enabled: false,
  provider: 'adsense', // 'adsense' | 'sponsor'

  adsense: {
    // Example: 'ca-pub-1234567890123456' (also add matching pub-ID to public/ads.txt)
    clientId: '',
    slots: {
      top: '',    // Responsive horizontal display ad unit ID
      bottom: '', // Responsive horizontal display ad unit ID
    },
  },

  sponsors: {
    // Optional clean sponsor / affiliate slot (works on getpuckpulse.pages.dev right now):
    // top: {
    //   label: 'Sponsored',
    //   title: 'Your sponsor headline',
    //   description: 'Short plain-English description',
    //   cta: 'Visit',
    //   href: 'https://example.com',
    // },
    top: null,
    bottom: null,
  },
};
