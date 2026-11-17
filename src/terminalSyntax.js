import { createLowlight } from 'lowlight';
import bash from 'highlight.js/lib/languages/bash';
import diff from 'highlight.js/lib/languages/diff';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';
import { terminalTheme } from './terminalTheme.js';

export const highlighter = createLowlight({
  bash(hljs) {
    const grammar = bash(hljs);
    grammar.keywords.built_in.push('free');
    return grammar;
  },
  diff, json, yaml,
});
highlighter.registerAlias('bash', ['sh', 'zsh']);
export const shellPrompt = /^[ \t]*[\w./~@:[\]-]*[$#>%] +/m;
export const explicitPrompt = /^[ \t]*(?:[\w./~@:[\]-]*\$|[\w./~@:[\]-]*@[\w./~:[\]-]+#) +/m;
const outputTokens = [
  { scope: 'heading', match: /^[ \t]*(?:Filesystem[ \t]+(?:Size|1K-blocks)|total[ \t]+used|NAME[ \t]+(?:IMAGE|STATUS)|CONTAINER ID[ \t]+IMAGE|PID[ \t]+(?:USER|TTY)|USER[ \t]+PID)[ \t]+[^\n]+/ },
  { scope: 'string', match: /"(?:\\.|[^"\\\n])*"|'[^'\n]*'/ },
  { scope: 'path', match: /(?:https?:\/\/|(?<![\w:/])(?:~\/|\.\.?\/|\/))[^\s"'<>|,;)]*/ },
  { scope: 'address', match: /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/ },
  { scope: 'error', match: /\b(?:errors?|fatal|failed|failure|denied|inactive|unhealthy|unreachable)\b/ },
  { scope: 'warning', match: /\b(?:warn(?:ings?)?|degraded|skipped|pending|disabled|unknown)\b/ },
  { scope: 'literal', match: /\b(?:ok|success(?:ful)?|passed|active|done|healthy|running|enabled|up)\b/ },
  { scope: 'attr', match: /^[ \t]*[a-z][\w.-]*(?==)|^[ \t]*[a-z][\w .-]*:(?=[ \t]|$)/ },
  { scope: 'number', match: /\b\d+(?:[.:]\d+)*(?:%|[ \t]?[KMGTPE](?:i?B)?|[ \t]?B)?(?![\w.])/ },
];
highlighter.register('output', () => ({ case_insensitive: true, contains: outputTokens }));
highlighter.registerAlias('output', ['log', 'logs', 'text', 'plain', 'plaintext', 'stdout', 'stderr']);
highlighter.register('shell', () => ({
  case_insensitive: true,
  contains: [{ begin: shellPrompt, beginScope: 'meta', end: /$/, subLanguage: 'bash' }, ...outputTokens],
}));
highlighter.registerAlias('shell', ['console', 'shellsession', 'shell-session', 'bash-session']);
const { yellow, green, brightYellow, magenta, cyan, brightBlue, brightBlack, red } = terminalTheme;

const syntaxColors = {
  'hljs-keyword': yellow,
  'hljs-built_in': yellow,
  'hljs-meta': yellow,
  'hljs-heading': yellow,
  'hljs-warning': yellow,
  'hljs-string': green,
  'hljs-literal': green,
  'hljs-addition': green,
  'hljs-number': brightYellow,
  'hljs-variable': magenta,
  'hljs-address': magenta,
  'hljs-attr': cyan,
  'hljs-title': cyan,
  'hljs-path': brightBlue,
  'hljs-comment': brightBlack,
  'hljs-error': red,
  'hljs-deletion': red,
};

export function syntaxColor(node) {
  return node.properties.className?.map(name => syntaxColors[name]).find(Boolean);
}
