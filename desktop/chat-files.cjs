const chatFileLimit = 100 * 1024 * 1024;
const chatFileLimitLabel = '100 MiB';

function fileReadResult(source, bytes) {
  if (bytes.length > chatFileLimit) throw new Error('Use Download for files larger than ' + chatFileLimitLabel + '.');
  if (bytes.includes(0)) return 'This file contains binary data. Use SFTP download to save a copy.';
  return { heading: source, output: bytes.toString('utf8'), truncated: false };
}

module.exports = { chatFileLimit, chatFileLimitLabel, fileReadResult };
