/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './**/*.{ts,tsx}'],
  theme: {
    extend: {
      // The Claude-family palette: warm paper, near-black ink, terracotta accent.
      // Kept as tokens so the whole surface stays one material.
      colors: {
        paper: {
          DEFAULT: '#F0ECE0',
          rail: '#EAE4D3',
          bubble: '#E5E0D6',
          card: '#FBF9F4',
        },
        ink: {
          DEFAULT: '#1a1a18',
          soft: '#3d3a35',
          muted: '#5b5950',
          faint: '#8a8780',
        },
        clay: {
          DEFAULT: '#c96442',
          dark: '#b1573a',
        },
        night: {
          DEFAULT: '#2b2a27',
          rail: '#252420',
          card: '#1f1e1b',
          bubble: '#393937',
          line: '#3d3a35',
          ink: '#eee',
          faint: '#a3a098',
          soft: '#cdc9be',
        },
      },
      fontFamily: {
        // Literary Arabic serif for display + messages, sans for UI chrome.
        serif: ['Amiri', 'Noto Naskh Arabic', 'Georgia', 'serif'],
        sans: ['IBM Plex Sans Arabic', 'Tajawal', 'system-ui', 'sans-serif'],
      },
      maxWidth: {
        thread: '48rem',
      },
    },
  },
  plugins: [],
};
