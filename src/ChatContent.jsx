import React, { memo, useContext } from 'react';
import Anser from 'anser';
import { TerminalThemeContext } from './TerminalThemeContext.js';
import { highlighter, shellPrompt, explicitPrompt, syntaxColor } from './terminalSyntax.js';

const ansiColors = Object.fromEntries(
  ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].flatMap(color => [
    ['ansi-' + color, color],
    ['ansi-bright-' + color, 'bright' + color[0].toUpperCase() + color.slice(1)],
  ])
);
const ansiDecorations = {
  bold: 'chat-ansi-bold',
  italic: 'chat-ansi-italic',
  dim: 'chat-ansi-dim',
  underline: 'chat-ansi-underline',
  strikethrough: 'chat-ansi-strikethrough',
};

function ansiColor(name, rgb, theme) {
  if (name === 'ansi-truecolor' && rgb) return 'rgb(' + rgb + ')';
  if (!name?.startsWith('ansi-palette-')) return theme[ansiColors[name]];
  const index = Number(name.slice('ansi-palette-'.length));
  if (index >= 232) {
    const gray = 8 + (index - 232) * 10;
    return 'rgb(' + [gray, gray, gray].join(', ') + ')';
  }
  const value = index - 16;
  const levels = [0, 95, 135, 175, 215, 255];
  return 'rgb(' + [levels[Math.floor(value / 36)], levels[Math.floor(value / 6) % 6], levels[value % 6]].join(', ') + ')';
}

function renderSyntax(nodes, theme) {
  return nodes.map((node, index) => node.type === 'text' ? node.value
    : <span key={index} className={node.properties.className?.join(' ')} style={{ color: syntaxColor(node, theme) }}>
      {renderSyntax(node.children, theme)}
    </span>);
}

function highlight(source, grammar, theme) {
  const limit = grammar === 'output' || grammar === 'shell' ? 262144 : 65536;
  if (source.length > limit || !highlighter.registered(grammar)) return source;
  return renderSyntax(highlighter.highlight(grammar, source).children, theme);
}

export function CodeBlock({ source, language, label, className, outputRef }) {
  const terminalTheme = useContext(TerminalThemeContext);
  const clean = source.replace(/\r\n/g, '\n')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[(?![\d;]*m)[0-?]*[ -/]*[@-~]|\x1b\[[\d;]*$/g, '');
  const guess = language === '' || language === 'terminal';
  const transcript = guess ? shellPrompt.test(clean)
    : ['bash', 'sh', 'zsh'].includes(language) && explicitPrompt.test(clean);
  const grammar = transcript ? 'shell' : guess ? 'output' : language;
  const body = /\x1b\[[\d;]*m/.test(clean)
    ? Anser.ansiToJson(clean, { use_classes: true }).filter(part => part.content).map((part, index) => {
      const foreground = ansiColor(part.fg, part.fg_truecolor, terminalTheme);
      const background = ansiColor(part.bg, part.bg_truecolor, terminalTheme);
      const reverse = part.decorations.includes('reverse');
      const style = reverse
        ? { color: background || terminalTheme.background, backgroundColor: foreground || terminalTheme.foreground }
        : { color: foreground, backgroundColor: background };
      const className = part.decorations.map(name => ansiDecorations[name]).filter(Boolean).join(' ');
      const text = reverse || foreground ? part.content : highlight(part.content, grammar, terminalTheme);
      return <span key={index} className={className} style={style}>{text}</span>;
    })
    : highlight(clean, grammar, terminalTheme);
  return <pre ref={outputRef} className={className ? 'terminal-output ' + className : 'terminal-output'}
    tabIndex={label ? 0 : undefined} aria-label={label}
    style={{ backgroundColor: terminalTheme.background, color: terminalTheme.foreground }}><code>{body}</code></pre>;
}

export const TerminalOutput = memo(function TerminalOutput({ source }) {
  return <CodeBlock source={source} language="terminal"/>;
});

function renderProse(text) {
  return text.split(/(`[^`\r\n]+`)/g).map((part, index) => index % 2
    ? <code key={index} className="chat-inline-code">{part.slice(1, -1)}</code>
    : part);
}

function legacyCode(content) {
  const command = content.match(/^Server action · command\r?\n\r?\nExit [^\r\n]+\r?\n/);
  if (command) return { start: command[0].length, language: 'output' };
  const script = content.match(/^[\w.-]+\.sh(?: on [^\r\n]+\r?\n[^\r\n]+)?\r?\n(\r?\n)?/);
  if (script && (script[1] || script[0].includes(' on '))) {
    return { start: script[0].length, language: script[1] ? 'bash' : 'output' };
  }
  return null;
}

export const ChatContent = memo(function ChatContent({ content, code }) {
  const block = code ?? legacyCode(content);
  if (block) {
    return <div className="chat-content">
      {content.slice(0, block.start).trimEnd()}
      {block.start < content.length && <CodeBlock source={content.slice(block.start)} language={block.language}/>}
    </div>;
  }

  const fences = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`~]*)[^\r\n]*\r?\n/gm;
  const parts = [];
  let start = 0;
  for (let opening; (opening = fences.exec(content)); ) {
    const [fence, language] = opening.slice(1);
    const closingFence = new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}[ \\t]*(?:\\r?\\n|$)', 'gm');
    closingFence.lastIndex = fences.lastIndex;
    const closing = closingFence.exec(content);
    parts.push(renderProse(content.slice(start, opening.index)));
    parts.push(<CodeBlock key={opening.index} source={content.slice(fences.lastIndex, closing?.index)} language={language.toLowerCase()}/>);
    start = closing ? closingFence.lastIndex : content.length;
    fences.lastIndex = start;
  }
  const tail = content.slice(start);
  parts.push(/\x1b\[/.test(tail) ? <CodeBlock key="ansi" source={tail} language="output"/> : renderProse(tail));
  return <div className="chat-content">{parts.map((part, index) => <React.Fragment key={index}>{part}</React.Fragment>)}</div>;
});
