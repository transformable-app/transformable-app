import { highlighter, shellPrompt, syntaxColor } from './terminalSyntax.js';

function syntaxRanges(nodes, ranges, theme, offset = 0, color) {
  for (const node of nodes) {
    if (node.type === 'text') {
      const end = offset + node.value.length;
      if (color && offset < end) ranges.push({ start: offset, end, color });
      offset = end;
    } else {
      offset = syntaxRanges(node.children, ranges, theme, offset, syntaxColor(node, theme) || color);
    }
  }
  return offset;
}

function decorationsForLine(line, cols, cell, theme) {
  const text = line.translateToString(true, 0, cols);
  if (!text) return [];
  const ranges = [];
  const grammar = shellPrompt.test(text) ? 'shell' : 'output';
  syntaxRanges(highlighter.highlight(grammar, text).children, ranges, theme);

  const decorations = [];
  let offset = 0;
  let column = 0;
  for (const { start, end, color } of ranges) {
    while (offset < end && column < cols) {
      line.getCell(column, cell);
      const width = cell.getWidth() || 1;
      const nextOffset = offset + (cell.getChars().length || 1);
      if (offset >= start && cell.isFgDefault() && !cell.isInverse() && !cell.isInvisible()) {
        const previous = decorations.at(-1);
        if (previous?.foregroundColor === color && previous.x + previous.width === column) {
          previous.width += width;
        } else {
          decorations.push({ x: column, width, foregroundColor: color });
        }
      }
      offset = nextOffset;
      column += width;
    }
  }
  return decorations;
}

export function highlightTerminal(terminal, theme) {
  const visible = new Map();
  let frame;

  function update() {
    frame = undefined;
    const buffer = terminal.buffer.active;
    const start = buffer.viewportY;
    // Alternate-screen apps manage their own display. Color only the normal viewport.
    const end = buffer.type === 'normal' ? Math.min(start + terminal.rows, buffer.length) : start;
    const cursorRow = buffer.baseY + buffer.cursorY;

    for (const [row, { marker }] of visible) {
      if (row < start || row >= end || marker.line !== row) {
        marker.dispose();
        visible.delete(row);
      }
    }

    const cell = buffer.getNullCell();
    for (let row = start; row < end; row++) {
      const line = buffer.getLine(row);
      if (!line) continue;
      const decorations = decorationsForLine(line, terminal.cols, cell, theme);
      const signature = JSON.stringify(decorations);
      const previous = visible.get(row);
      if (previous?.signature === signature) continue;
      previous?.marker.dispose();
      visible.delete(row);
      if (!decorations.length) continue;
      const marker = terminal.registerMarker(row - cursorRow);
      if (!marker) continue;
      for (const options of decorations) terminal.registerDecoration({ marker, ...options });
      visible.set(row, { marker, signature });
    }
  }

  function schedule() {
    frame ??= requestAnimationFrame(update);
  }
  const subscriptions = [
    terminal.onWriteParsed(schedule),
    terminal.onScroll(schedule),
    terminal.onResize(schedule),
    terminal.buffer.onBufferChange(schedule),
  ];
  schedule();
  return {
    setTheme(colors) {
      theme = colors;
      schedule();
    },
    dispose() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      for (const subscription of subscriptions) subscription.dispose();
      for (const { marker } of visible.values()) marker.dispose();
      visible.clear();
    },
  };
}
