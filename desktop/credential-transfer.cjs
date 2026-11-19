const { randomBytes, scrypt, createCipheriv, createDecipheriv } = require('node:crypto');
const { promisify } = require('node:util');
const { profileArgs } = require('./transport.cjs');

const deriveKey = promisify(scrypt);
const format = 'transformable-credentials';
const maxFileBytes = 16 * 1024 * 1024;
const maxProfiles = 10000;
const kdfOptions = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const aad = Buffer.from(`${format}:1`);

function transferPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password) > 1024) {
    throw new Error('Enter a transfer password of at least 12 characters and at most 1024 bytes.');
  }
}
function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value, limit, required = false) {
  return typeof value === 'string' && value.length <= limit && (!required || value.trim().length > 0) &&
    !/[\x00-\x1f\x7f]/.test(value);
}
function validKey(value, limit = 4096) {
  return text(value, limit, true) && !['__proto__', 'prototype', 'constructor'].includes(value);
}
function validateBundle(bundle) {
  const invalid = () => { throw new Error('The transfer file contains invalid credential data.'); };
  if (!object(bundle) || !Array.isArray(bundle.local) || !Array.isArray(bundle.accounts) ||
      bundle.accounts.length > maxProfiles) invalid();
  let count = 0;
  let passwords = 0;
  const validateProfile = profile => {
    if (!object(profile) || !text(profile.host, 1024, true) || !text(profile.user, 256) ||
        !text(profile.port, 5) || !text(profile.inventoryAddress, 1024, true) ||
        (profile.sudoPassword !== undefined && !text(profile.sudoPassword, 1024, true))) invalid();
    if (profile.sudoPassword !== undefined && Buffer.byteLength(profile.sudoPassword) > 1024) invalid();
    try { profileArgs(profile); } catch { invalid(); }
    if (++count > maxProfiles) invalid();
    if (profile.sudoPassword !== undefined) passwords++;
    return { host: profile.host, user: profile.user, port: profile.port, inventoryAddress: profile.inventoryAddress,
      ...(profile.sudoPassword !== undefined ? { sudoPassword: profile.sudoPassword } : {}) };
  };
  const localIds = new Set();
  const local = bundle.local.map(entry => {
    if (!object(entry) || !validKey(entry.id, 256) || !entry.id.startsWith('local:') ||
        localIds.has(entry.id) || !text(entry.title, 120, true)) invalid();
    localIds.add(entry.id);
    const profile = validateProfile(entry.profile);
    if (profile.inventoryAddress !== profile.host) invalid();
    return { id: entry.id, title: entry.title, profile };
  });
  const owners = new Set();
  const accounts = bundle.accounts.map(account => {
    if (!object(account) || !validKey(account.owner) || owners.has(account.owner) ||
        !Array.isArray(account.profiles)) invalid();
    owners.add(account.owner);
    const ids = new Set();
    return { owner: account.owner, profiles: account.profiles.map(entry => {
      if (!object(entry) || !validKey(entry.id, 256) || entry.id.startsWith('local:') || ids.has(entry.id)) invalid();
      ids.add(entry.id);
      return { id: entry.id, profile: validateProfile(entry.profile) };
    }) };
  });
  if (!count) throw new Error('There are no saved SSH credentials to transfer.');
  return { bundle: { local, accounts }, count, passwords };
}

function collectCredentials(state, decryptPassword) {
  const portable = profile => ({ host: profile.host, user: profile.user || '', port: profile.port || '',
    inventoryAddress: profile.inventoryAddress,
    ...(profile.encryptedSudoPassword ? { sudoPassword: decryptPassword(profile) } : {}) });
  return validateBundle({
    local: Object.entries(state.local.servers).map(([id, { item, profile }]) => ({ id, title: item.title, profile: portable(profile) })),
    accounts: Object.entries(state.accounts).map(([owner, account]) => ({ owner,
      profiles: Object.entries(account.profiles).map(([id, profile]) => ({ id, profile: portable(profile) })) }))
  });
}

async function encryptCredentials(bundle, password) {
  transferPassword(password);
  const data = Buffer.from(JSON.stringify(validateBundle(bundle).bundle));
  if (data.length > maxFileBytes / 2) throw new Error('The saved credentials exceed the transfer file size limit.');
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveKey(password, salt, 32, kdfOptions);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
    return JSON.stringify({ format, version: 1, kdf: 'scrypt', cipher: 'aes-256-gcm',
      salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
      data: ciphertext.toString('base64') });
  } finally { key.fill(0); data.fill(0); }
}

async function decryptCredentials(file, password) {
  transferPassword(password);
  if (Buffer.byteLength(file) > maxFileBytes) throw new Error('The transfer file exceeds the 16 MB size limit.');
  let envelope;
  try { envelope = JSON.parse(file); } catch { throw new Error('Choose a Transformable credential transfer file.'); }
  if (!object(envelope) || envelope.format !== format || envelope.version !== 1 ||
      envelope.kdf !== 'scrypt' || envelope.cipher !== 'aes-256-gcm') {
    throw new Error('This credential transfer file format or version is not supported.');
  }
  const decode = (value, length) => {
    if (typeof value !== 'string' || !value.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
      throw new Error('The credential transfer file is damaged.');
    }
    const bytes = Buffer.from(value, 'base64');
    if (bytes.toString('base64') !== value || (length && bytes.length !== length)) {
      throw new Error('The credential transfer file is damaged.');
    }
    return bytes;
  };
  const salt = decode(envelope.salt, 16);
  const iv = decode(envelope.iv, 12);
  const tag = decode(envelope.tag, 16);
  const ciphertext = decode(envelope.data);
  const key = await deriveKey(password, salt, 32, kdfOptions);
  let plaintext;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    try { plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]); }
    catch { throw new Error('The transfer password is incorrect, or the file is damaged.'); }
    let bundle;
    try { bundle = JSON.parse(plaintext.toString('utf8')); }
    catch { throw new Error('The transfer file contains invalid credential data.'); }
    return validateBundle(bundle);
  } finally { key.fill(0); plaintext?.fill(0); }
}

function mergeCredentials(state, bundle, encryptPassword) {
  const validated = validateBundle(bundle);
  const connectionKeys = ['host', 'user', 'port', 'inventoryAddress'];
  const mergeProfile = (previous, portable) => {
    const { sudoPassword, ...connection } = portable;
    const { encryptedSudoPassword, ...rest } = previous || {};
    const unchanged = previous && connectionKeys.every(key => (previous[key] || '') === connection[key]);
    const saved = sudoPassword !== undefined ? encryptPassword(sudoPassword) : unchanged ? encryptedSudoPassword : undefined;
    return { ...rest, ...connection, ...(saved ? { encryptedSudoPassword: saved } : {}) };
  };
  const servers = { ...state.local.servers };
  for (const { id, title, profile } of validated.bundle.local) {
    servers[id] = { item: { id, title, ip_address: profile.host, local: true },
      profile: mergeProfile(servers[id]?.profile, profile) };
  }
  const accounts = { ...state.accounts };
  for (const { owner, profiles } of validated.bundle.accounts) {
    const account = accounts[owner] || { profiles: {}, runs: [] };
    const next = { ...account.profiles };
    for (const { id, profile } of profiles) next[id] = mergeProfile(next[id], profile);
    accounts[owner] = { ...account, profiles: next };
  }
  return { ...state, local: { ...state.local, servers }, accounts };
}

module.exports = { maxFileBytes, transferPassword, collectCredentials, encryptCredentials, decryptCredentials, mergeCredentials };
