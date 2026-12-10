const safeSlug = value => typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,99}$/.test(value) && !['constructor','prototype','__proto__'].includes(value);
export function normalizeFields(raw, appSlug = '') {
  if (!Array.isArray(raw) || raw.length > 200) throw new Error('Invalid app field definitions.');
  const seen = new Set();
  return raw.map(field => {
    const slug = field.field_slug;
    if (!safeSlug(slug) || seen.has(slug)) throw new Error('Invalid or duplicate app field.');
    seen.add(slug);
    const type = String(field.field_type || '').replace('anomaly.field_type.', '');
    const config = field.field_config && typeof field.field_config === 'object' ? field.field_config : {};
    const options = Object.entries(config.options || {}).map(([value, label]) => ({ value, label: String(label) }));
    const secret = type === 'encrypted';
    const key = `${field.field_name || ''} ${slug}`.toLowerCase();
    const optionalPostiz = appSlug === 'postiz' && secret && !(/jwt.*secret|database.?user|db.?user|database.?password|db.?password/.test(key));
    const required = optionalPostiz ? false : config.required === false || field.required === false || field.required === 0 ? false : true;
    let value = config.default_value ?? '';
    if (secret) value = '';
    else if (type === 'integer') value = config.default_value ?? (appSlug === 'restreamer' && slug === 'srt_port' ? 6000 : appSlug === 'restreamer' && slug === 'rtmp_port' ? 1935 : 0);
    else if (type === 'select') value = config.default_value ?? options[0]?.value ?? '';
    else if (slug === 'timezone') value = config.default_value ?? 'UTC';
    return { slug, label: String(field.field_name || slug), type, placeholder: String(field.field_placeholder || ''), options, required, secret, defaultValue: String(value) };
  });
}
export function initialFieldValues(fields) { return Object.fromEntries(fields.map(field => [field.slug, field.defaultValue])); }
export function validateFieldValues(fields, values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Invalid app field values.');
  const result = {};
  for (const field of fields) {
    const value = values[field.slug] ?? '';
    if (typeof value !== 'string' || value.length > 16384 || value.includes('\0')) throw new Error(`Invalid ${field.label}.`);
    if (field.required && !value.trim()) throw new Error(`${field.label} is required.`);
    if (value) {
      if (field.type === 'integer' && !/^-?\d+$/.test(value)) throw new Error(`${field.label} must be an integer.`);
      if (field.type === 'select' && !field.options.some(option => option.value === value)) throw new Error(`Choose a valid ${field.label}.`);
      if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new Error(`Enter a valid ${field.label}.`);
      if (field.type === 'url') { let url; try { url = new URL(value); } catch {} if (!url || !['http:','https:'].includes(url.protocol)) throw new Error(`Enter a valid ${field.label}.`); }
    }
    result[field.slug] = value;
  }
  return result;
}
const literal = value => "'" + String(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
export function deploymentEnvironment(defaults, advanced, values, base = {}) {
  const entries = new Map();
  function read(source) {
    if (!source) return;
    let parsed;
    if (typeof source === 'string' && /^[\s]*[\[{]/.test(source)) { try { parsed = JSON.parse(source); } catch { throw new Error('Invalid library environment defaults.'); } }
    else if (typeof source === 'object') parsed = source;
    if (parsed) {
      const rows = Array.isArray(parsed) ? parsed.map(row => [row.name, row.value]) : Object.entries(parsed);
      for (const [name, value] of rows) { if (!safeSlug(name)) throw new Error('Invalid environment variable name.'); entries.set(name, JSON.stringify(String(value ?? ''))); }
      return;
    }
    for (const line of String(source).split('\n')) {
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
      if (!match) throw new Error('Use NAME=value lines in the environment file.');
      entries.set(match[1], match[2]);
    }
  }
  read(defaults); read(advanced);
  const combined = { ...values, ...base };
  for (const name of entries.keys()) {
    const key = [name.toLowerCase(), name.toLowerCase().replaceAll('_','')].find(key => Object.hasOwn(combined, key) && combined[key] !== '');
    if (key) entries.set(name, literal(combined[key]));
  }
  return [...entries].map(([name, value]) => `${name}=${value}`).join('\n') + '\n';
}
