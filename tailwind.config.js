import colors from 'tailwindcss/colors';

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      // Hardware UI (owner 2026-12-16, ESX-1 warm look): the app's cyan accents play as warm orange,
      // so amber stays free for selection / lit keys and red / rose for mute and record.
      colors: { cyan: colors.orange },
    },
  },
  plugins: [],
};
