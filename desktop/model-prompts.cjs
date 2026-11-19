const defaultSystemPrompt = 'Answer the user directly. Use fenced code blocks for shell commands (bash), terminal transcripts with prompts (console), and terminal output (output).';
const promptLimit = 16000;

function normalizeSystemPrompt(value) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > promptLimit) {
    throw new Error('Enter a model prompt of up to ' + promptLimit + ' characters.');
  }
  return value.trim();
}

function resolveSystemPrompt(settings = {}, serverId) {
  return (serverId && settings.serverSystemPrompt?.trim()) || settings.systemPrompt?.trim() || defaultSystemPrompt;
}

module.exports = { defaultSystemPrompt, promptLimit, normalizeSystemPrompt, resolveSystemPrompt };
