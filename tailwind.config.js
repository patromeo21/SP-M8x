import colors from 'tailwindcss/colors';

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      // Hardware UI (owner 2026-12-16, ESX-1 warm look): the app's cyan accents play as warm orange,
      // so amber stays free for selection / lit keys and red / rose for mute and record.
      // CSS steps 2-5 move each part onto the FUSION-8X panel-* tokens below.
      colors: {
        cyan: colors.orange,
        // CSS stage step 1: the FUSION-8X tokens (src/styles/tokens.css), e.g. text-panel-ice, bg-panel-lcd.
        panel: {
          edge: 'var(--edge)',
          slate: 'var(--slate-1)',
          'slate-deep': 'var(--slate-2)',
          crimson: 'var(--crimson-1)',
          'crimson-deep': 'var(--crimson-2)',
          ice: 'var(--ice)',
          pink: 'var(--pink)',
          amber: 'var(--amber)',
          red: 'var(--red)',
          green: 'var(--green)',
          lcd: 'var(--lcd-bg)',
          'lcd-fg': 'var(--lcd-fg)',
          silk: 'var(--silk)',
          'silk-dim': 'var(--silk-dim)',
        },
      },
      fontFamily: {
        led: ['var(--font-led)'],
        lcd: ['var(--font-lcd)'],
        label: ['var(--font-label)'],
        title: ['var(--font-title)'],
      },
    },
  },
  plugins: [],
};
