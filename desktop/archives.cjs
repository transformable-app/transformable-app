const path = require('node:path');
const { remotePath, run, ssh } = require('./transport.cjs');

const quote = value => "'" + value.replace(/'/g, "'\"'\"'") + "'";
const isArchive = name => /\.(tar\.gz|tgz)$/i.test(name);
const changedFilesMarker = 'TRANSFORMABLE_ARCHIVE_SOURCE_CHANGED';

function entryName(name) {
  if (typeof name !== 'string' || !name.trim() || ['.', '..'].includes(name) || /[/\\\x00-\x1f\x7f]/.test(name)) {
    throw new Error('Choose a name without slashes or control characters.');
  }
  return name;
}

function archivePlan({ operation, directory, entries, archiveName }, remote) {
  if (remote) directory = remotePath(directory);
  else {
    if (typeof directory !== 'string' || !path.isAbsolute(directory) || /[\x00-\x1f\x7f]/.test(directory)) {
      throw new Error('Enter an absolute local directory path.');
    }
    directory = path.normalize(directory);
  }
  if (!['create', 'extract'].includes(operation)) throw new Error('Invalid archive operation.');
  if (!Array.isArray(entries) || !entries.length) throw new Error('Select files or folders first.');
  const names = entries.map(item => {
    if (!item || !['-', 'd', 'l'].includes(item.kind)) throw new Error('Select regular files, folders, or symbolic links.');
    return entryName(item.name);
  });
  if (new Set(names).size !== names.length) throw new Error('The archive selection contains duplicate names.');
  const preamble = `set -eu\nunset TAR_OPTIONS GZIP\ncd ${quote(directory)}\n`;
  if (operation === 'create') {
    archiveName = entryName(archiveName);
    if (!isArchive(archiveName)) throw new Error('Use a .tar.gz or .tgz archive name.');
    if (names.includes(archiveName)) throw new Error('The archive name must differ from the selected items.');
    // Publish only a completed archive, without replacing an existing destination.
    const source = preamble + `archive=${quote('./' + archiveName)}
if [ -e "$archive" ] || [ -L "$archive" ]; then
  printf '%s\\n' 'The archive already exists. Choose another name.' >&2
  exit 1
fi
temporary=$(mktemp './.transformable-archive.XXXXXXXX')
diagnostics=''
trap 'rm -f -- "$temporary" "$diagnostics"' 0
trap 'exit 130' 1 2 15
diagnostics=$(mktemp './.transformable-archive-log.XXXXXXXX')
status=0
LC_ALL=C tar -zcvf "$temporary" -- ${names.map(name => quote('./' + name)).join(' ')} 2>"$diagnostics" || status=$?
cat "$diagnostics" >&2
if [ "$status" -ne 0 ]; then
  [ "$status" -eq 1 ] || exit "$status"
  case "$(LC_ALL=C tar --version 2>/dev/null)" in
    *'GNU tar'*) ;;
    *) exit "$status" ;;
  esac
  # GNU tar status 1 is tolerable only for this specific live-file warning.
  [ -s "$diagnostics" ] || exit "$status"
  diagnostic_status=0
  grep -qvE '^tar: .*: file changed as we read it$' "$diagnostics" || diagnostic_status=$?
  [ "$diagnostic_status" -eq 1 ] || exit "$status"
  tar -ztf "$temporary" > /dev/null
  printf '%s\\n' '${changedFilesMarker}' >&2
fi
link "$temporary" "$archive"
`;
    return { operation, directory, commands: [{ name: archiveName, source }],
      details: `Create ${path.posix.join(directory, archiveName)} from:\n${names.map(name => path.posix.join(directory, name)).join('\n')}\n\nThe original items are kept. An existing archive is never replaced.` };
  }
  if (entries.some(item => item.kind !== '-' || !isArchive(item.name))) throw new Error('Select only .tar.gz or .tgz files to extract.');
  return { operation, directory,
    commands: names.map(name => ({ name, source: preamble + `tar -zxvf ${quote('./' + name)} --no-same-owner --no-same-permissions\n` })),
    details: `Extract these archives into ${directory}:\n${names.map(name => path.posix.join(directory, name)).join('\n')}\n\nExisting files may be replaced. The archive files are kept.` };
}

async function runRemoteArchive(profile, source, signal) {
  const result = await ssh(profile, 'sh -s', { input: source, signal, limit: 64000 });
  return archiveResult(result, 'remote');
}

async function runLocalArchive(source, signal) {
  const result = await run('/bin/sh', ['-s'], { input: source, signal, limit: 64000 });
  return archiveResult(result, 'local');
}

function archiveResult(result, side) {
  const lines = result.stderr.trim().split('\n');
  const diagnostics = lines.filter(line => line !== changedFilesMarker).join('\n').trim();
  if (result.code !== 0) throw new Error(diagnostics || result.stdout.trim() || `The ${side} archive operation failed.`);
  return { warnings: lines.includes(changedFilesMarker) ? [
    'Archive created with warnings. Some files changed during compression and may be inconsistent.\n'
      + diagnostics
  ] : [] };
}

module.exports = { remoteArchivePlan: selection => archivePlan(selection, true),
  localArchivePlan: selection => archivePlan(selection, false), runRemoteArchive, runLocalArchive };
