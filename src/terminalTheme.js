export const terminalTheme = {
  background: '#131211',
  foreground: '#ffd6ad',
  cursor: '#ff771f',
  cursorAccent: '#131211',
  selectionBackground: '#4d2d18',
  selectionInactiveBackground: '#36261c',
  black: '#241d18',
  red: '#ff8279',
  green: '#a9c783',
  yellow: '#ffac56',
  blue: '#8eaeed',
  magenta: '#d7a4df',
  cyan: '#83c9c5',
  white: '#ead7c4',
  brightBlack: '#a2988f',
  brightRed: '#ffa099',
  brightGreen: '#c5dfa3',
  brightYellow: '#ffcc83',
  brightBlue: '#adc8ff',
  brightMagenta: '#ebbef2',
  brightCyan: '#a0e1db',
  brightWhite: '#fff2e4',
};

export const terminalThemes = [
  { id: 'default', name: 'Default', colors: terminalTheme },
  {
    id: 'transformable', name: 'Transformable',
    colors: {
      background: '#06040b', foreground: '#f9f8fb', cursor: '#ff5900', cursorAccent: '#06040b',
      selectionBackground: '#27272a', selectionInactiveBackground: '#211f28',
      black: '#211f28', red: '#fb7185', green: '#4ade80', yellow: '#fb923c',
      blue: '#93c5fd', magenta: '#d8b4fe', cyan: '#67e8f9', white: '#f9f8fb',
      brightBlack: '#9a94ad', brightRed: '#fda4af', brightGreen: '#86efac', brightYellow: '#fdba74',
      brightBlue: '#bfdbfe', brightMagenta: '#e9d5ff', brightCyan: '#a5f3fc', brightWhite: '#ffffff',
    },
  },
  {
    id: 'windy', name: 'Windy',
    // Color components from Default-terminal.json, rounded to 8-bit RGB.
    colors: {
      background: '#001e27', foreground: '#708284', cursor: '#708284', cursorAccent: '#002831',
      selectionBackground: '#002831', selectionInactiveBackground: '#002831', selectionForeground: '#819090',
      black: '#002831', red: '#d11c24', green: '#738a05', yellow: '#a57706',
      blue: '#2176c7', magenta: '#c61c6f', cyan: '#259286', white: '#eae3cb',
      brightBlack: '#001e27', brightRed: '#bd3613', brightGreen: '#475b62', brightYellow: '#536870',
      brightBlue: '#708284', brightMagenta: '#5956ba', brightCyan: '#819090', brightWhite: '#fcf4dc',
    },
  },
  {
    id: 'midnight', name: 'Midnight',
    colors: {
      background: '#151b2b', foreground: '#d7e0f0', cursor: '#82b8ff', cursorAccent: '#151b2b',
      selectionBackground: '#344563', selectionInactiveBackground: '#27344d',
      black: '#20293d', red: '#f58291', green: '#9ed7a5', yellow: '#edcb85',
      blue: '#82b8ff', magenta: '#c7a0ec', cyan: '#80d5da', white: '#d7e0f0',
      brightBlack: '#8492ad', brightRed: '#ffacb6', brightGreen: '#bdebc2', brightYellow: '#ffe0a6',
      brightBlue: '#afd1ff', brightMagenta: '#dfbfff', brightCyan: '#a7eef0', brightWhite: '#f1f6ff',
    },
  },
  {
    id: 'forest', name: 'Forest',
    colors: {
      background: '#14221d', foreground: '#d6e3d4', cursor: '#b2d98c', cursorAccent: '#14221d',
      selectionBackground: '#354d3d', selectionInactiveBackground: '#293b30',
      black: '#20352b', red: '#ed9387', green: '#aacb85', yellow: '#ddc38a',
      blue: '#92bacc', magenta: '#c7a4c6', cyan: '#8dcec0', white: '#d6e3d4',
      brightBlack: '#82998b', brightRed: '#ffb3a5', brightGreen: '#cbe6a6', brightYellow: '#f6dda6',
      brightBlue: '#b4d8ea', brightMagenta: '#e4c2e1', brightCyan: '#b1eadc', brightWhite: '#f0f5e9',
    },
  },
  {
    id: 'daylight', name: 'Daylight',
    colors: {
      background: '#f7f5ef', foreground: '#343b43', cursor: '#276b8f', cursorAccent: '#f7f5ef',
      selectionBackground: '#cbdde6', selectionInactiveBackground: '#dfe5e5',
      black: '#343b43', red: '#af3542', green: '#39733e', yellow: '#886013',
      blue: '#276b9c', magenta: '#86519a', cyan: '#237b79', white: '#dedbd3',
      brightBlack: '#74776f', brightRed: '#bd3045', brightGreen: '#39732c', brightYellow: '#906019',
      brightBlue: '#285f9d', brightMagenta: '#8b4296', brightCyan: '#22716f', brightWhite: '#ffffff',
    },
  },
];
