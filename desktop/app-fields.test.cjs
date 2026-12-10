const { test } = require('node:test');
const assert = require('node:assert/strict');
const fields = import('./app-fields.mjs');
const field = (slug, type, config = {}) => ({ field_slug: slug, field_name: slug, field_type: 'anomaly.field_type.' + type, field_config: config });
test('normalizes the existing type-fields contract and keeps secrets write-only', async () => {
  const { normalizeFields, initialFieldValues } = await fields;
  const normalized = normalizeFields([field('password', 'encrypted', { default_value: 'must-not-hydrate' }), field('port','integer',{ default_value: 8080 }), field('mode','select',{ options: { a:'Alpha', b:'Beta' } }), field('timezone','text')]);
  assert.deepEqual(initialFieldValues(normalized), { password:'', port:'8080', mode:'a', timezone:'UTC' });
  assert.ok(!JSON.stringify(normalized).includes('must-not-hydrate'));
});
test('retains frontend Restreamer defaults and optional Postiz credentials', async () => {
  const { normalizeFields } = await fields;
  assert.equal(normalizeFields([field('srt_port','integer')], 'restreamer')[0].defaultValue, '6000');
  assert.equal(normalizeFields([field('oauth_secret','encrypted')], 'postiz')[0].required, false);
  assert.equal(normalizeFields([field('jwt_secret','encrypted')], 'postiz')[0].required, true);
});
test('validates required values and types in main before any SSH operation', async () => {
  const { normalizeFields, validateFieldValues } = await fields;
  for (const [definition, value] of [[field('secret','encrypted'),''],[field('port','integer'),'x'],[field('mode','select',{options:{a:'A'}}),'b'],[field('url','url'),'javascript:alert(1)'],[field('email','email'),'invalid']]) {
    assert.throws(() => validateFieldValues(normalizeFields([definition]), { [definition.field_slug]: value }));
  }
  assert.deepEqual(validateFieldValues(normalizeFields([field('port','integer')]), {port:'0',unknown:'ignored'}), {port:'0'});
});
test('environment mapping matches uppercase and compact backend names with dynamic values taking precedence', async () => {
  const { deploymentEnvironment } = await fields;
  const result = deploymentEnvironment(JSON.stringify([{name:'DB_PASSWORD',value:'old'},{name:'SITE_URL',value:'old'},{name:'APP_PORT',value:1},{name:'UNCHANGED',value:'default'}]), 'DB_PASSWORD=advanced\n', {db_password:'secret$#', siteurl:'https://field.example'}, {app_port:'8080'});
  assert.ok(result.includes("DB_PASSWORD='secret$#'"));
  assert.ok(result.includes("SITE_URL='https://field.example'"));
  assert.ok(result.includes("APP_PORT='8080'"));
  assert.ok(result.includes('UNCHANGED="default"'));
});
test('dotenv defaults preserve interpolation while user values stay literal', async () => {
  const { deploymentEnvironment } = await fields;
  const result = deploymentEnvironment('PASSWORD=old\nURL=${HOST}/path\n', '', {password:"a'b$"});
  assert.ok(result.includes("PASSWORD='a\\'b$'"));
  assert.ok(result.includes('URL=${HOST}/path'));
  assert.throws(() => deploymentEnvironment('[broken', '', {}));
});
test('rejects duplicate and unsafe slugs', async () => {
  const { normalizeFields } = await fields;
  assert.throws(() => normalizeFields([field('__proto__','text')]));
  assert.throws(() => normalizeFields([field('name','text'),field('name','text')]));
});
