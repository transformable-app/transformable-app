import { terminalThemes } from './terminalTheme.js';

const darkColors = {
  default: {
    base: '#191817', side: '#111110', surface: '#23211f', hover: '#2d2926', line: '#38332e',
    text: '#f4efea', muted: '#aaa19a', accent: '#ff771f', tint: '#37251a',
    'on-accent': '#211206', brand: '#ff5900', 'on-brand': '#ffffff', success: '#77bd8b', error: '#f3a480',
  },
  // Matches transformable-frontend/src/app/globals.css (.dark).
  transformable: {
    base: '#06040b', side: '#08060f', surface: '#08060f', hover: '#211f28', line: '#1f2937',
    text: '#f9f8fb', muted: '#9a94ad', accent: '#ff5900', tint: '#27272a',
    'on-accent': '#f7f5ff', brand: '#ff5900', 'on-brand': '#ffffff', success: '#22c55e', error: '#f31260',
  },
  windy: {
    base: '#002831', side: '#001e27', surface: '#073640', hover: '#12434b', line: '#28515a',
    text: '#eae3cb', muted: '#9baca8', accent: '#52b9ac', tint: '#0d4447',
    'on-accent': '#001e27', brand: '#259286', 'on-brand': '#ffffff', success: '#a2b84b', error: '#ef9381',
  },
  midnight: {
    base: '#1b2335', side: '#151b2b', surface: '#242f46', hover: '#2d3c57', line: '#394a65',
    text: '#d7e0f0', muted: '#9eafca', accent: '#82b8ff', tint: '#253b59',
    'on-accent': '#151b2b', brand: '#477dbb', 'on-brand': '#ffffff', success: '#9ed7a5', error: '#f58291',
  },
  forest: {
    base: '#1b2b23', side: '#14221d', surface: '#25392e', hover: '#304a3a', line: '#3e5847',
    text: '#d6e3d4', muted: '#a1b7a5', accent: '#b2d98c', tint: '#34472d',
    'on-accent': '#14221d', brand: '#52783e', 'on-brand': '#ffffff', success: '#aacb85', error: '#ed9387',
  },
  daylight: {
    base: '#242b30', side: '#1a2228', surface: '#303a41', hover: '#3a474f', line: '#4a5861',
    text: '#e8eceb', muted: '#adb9bf', accent: '#a7d0df', tint: '#324954',
    'on-accent': '#1a2228', brand: '#507e91', 'on-brand': '#ffffff', success: '#a4cea9', error: '#f0a195',
  },
};

const lightColors = {
  default: {
    base: '#fffcf9', side: '#f4eeea', surface: '#ffffff', hover: '#f2e7de', line: '#e6d9cf',
    text: '#231b16', muted: '#6e625a', accent: '#a7460e', tint: '#fce7d7',
    'on-accent': '#ffffff', brand: '#cf4800', 'on-brand': '#ffffff', success: '#237447', error: '#9c3a17',
  },
  // Matches transformable-frontend/src/app/globals.css (:root).
  transformable: {
    base: '#fefcfb', side: '#fdf9f7', surface: '#fdf9f7', hover: '#edeae8', line: '#f2efed',
    text: '#0f0805', muted: '#443e3b', accent: '#ff5900', tint: '#e4d8d2',
    'on-accent': '#f7f5ff', brand: '#ff5900', 'on-brand': '#ffffff', success: '#15803d', error: '#f31260',
  },
  windy: {
    base: '#fcf4dc', side: '#eee7cf', surface: '#fffbed', hover: '#e4e8d9', line: '#d3d5bf',
    text: '#354e53', muted: '#596e6c', accent: '#18766e', tint: '#d8e8da',
    'on-accent': '#ffffff', brand: '#18766e', 'on-brand': '#ffffff', success: '#65770c', error: '#b53732',
  },
  midnight: {
    base: '#f2f5fc', side: '#e4eaf6', surface: '#ffffff', hover: '#dce5f5', line: '#cbd6e9',
    text: '#253551', muted: '#5e6d88', accent: '#315fa2', tint: '#dce7fa',
    'on-accent': '#ffffff', brand: '#315fa2', 'on-brand': '#ffffff', success: '#2e7148', error: '#ad354d',
  },
  forest: {
    base: '#f3f7ef', side: '#e6eddf', surface: '#fcfef8', hover: '#dde8d7', line: '#ccd9c4',
    text: '#2c402f', muted: '#5c705c', accent: '#466c2f', tint: '#e0ecd2',
    'on-accent': '#ffffff', brand: '#466c2f', 'on-brand': '#ffffff', success: '#3a702b', error: '#a74435',
  },
  daylight: {
    base: '#f7f5ef', side: '#eeece4', surface: '#ffffff', hover: '#e5e9e7', line: '#d2d8d5',
    text: '#343b43', muted: '#626b71', accent: '#276b8f', tint: '#ddeaf0',
    'on-accent': '#ffffff', brand: '#276b8f', 'on-brand': '#ffffff', success: '#39733e', error: '#af3542',
  },
};

const lightTerminalColors = {
  default: {
    red: '#b43f35', green: '#52722c', yellow: '#8c5d17', blue: '#3d65a0', magenta: '#92509c', cyan: '#257877',
    brightRed: '#be372f', brightGreen: '#457126', brightYellow: '#946216', brightBlue: '#365e9d', brightMagenta: '#884995', brightCyan: '#206e6c',
  },
  transformable: {
    red: '#be123c', green: '#15803d', yellow: '#a34a00', blue: '#1d4ed8', magenta: '#7e22ce', cyan: '#0e7490',
    brightRed: '#be123c', brightGreen: '#166534', brightYellow: '#9a3412', brightBlue: '#1e40af', brightMagenta: '#6b21a8', brightCyan: '#155e75',
  },
  windy: {
    red: '#d11c24', green: '#657a04', yellow: '#896200', blue: '#2176c7', magenta: '#b31c65', cyan: '#197b70',
    brightRed: '#bd3613', brightGreen: '#475b62', brightYellow: '#536870', brightBlue: '#3e6268', brightMagenta: '#5956ba', brightCyan: '#4c6b6b',
  },
  midnight: {
    red: '#ae3850', green: '#34734c', yellow: '#87600d', blue: '#315fa2', magenta: '#7d4da8', cyan: '#19767e',
    brightRed: '#b9304d', brightGreen: '#286b41', brightYellow: '#8e5e14', brightBlue: '#2854a0', brightMagenta: '#7742a6', brightCyan: '#126d78',
  },
  forest: {
    red: '#a74435', green: '#466c2f', yellow: '#826015', blue: '#3d6c86', magenta: '#865481', cyan: '#287764',
    brightRed: '#ad3f30', brightGreen: '#3d6828', brightYellow: '#875e16', brightBlue: '#356581', brightMagenta: '#824a7b', brightCyan: '#216f5e',
  },
  daylight: {},
};

const daylightTerminal = terminalThemes.find(theme => theme.id === 'daylight').colors;

export const appThemes = terminalThemes.map(theme => ({
  id: theme.id,
  name: theme.name,
  modes: {
    dark: {
      ui: darkColors[theme.id],
      colors: theme.id === 'daylight' ? {
        ...terminalThemes.find(theme => theme.id === 'midnight').colors,
        background: '#1a2228', foreground: '#e8eceb', cursor: '#a7d0df', cursorAccent: '#1a2228',
        selectionBackground: '#3a525e', selectionInactiveBackground: '#303f48',
      } : theme.colors,
    },
    light: {
      ui: lightColors[theme.id],
      colors: {
        ...daylightTerminal, ...lightTerminalColors[theme.id],
        background: lightColors[theme.id].base, foreground: lightColors[theme.id].text,
        cursor: lightColors[theme.id].accent, cursorAccent: lightColors[theme.id].base,
        selectionBackground: lightColors[theme.id].tint, selectionInactiveBackground: lightColors[theme.id].hover,
        black: lightColors[theme.id].text, brightBlack: lightColors[theme.id].muted,
      },
    },
  },
}));

export function getAppTheme(id) {
  return appThemes.find(theme => theme.id === id) || appThemes[0];
}
