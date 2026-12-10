const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {serviceOptions,optionalServiceStages,flags}=require('./provisioning-services.cjs');
const {lifecycleStages}=require('./managed-app-lifecycle.cjs');
const {runner}=require('./managed-ssh.cjs');
test('all optional host profiles generate valid shell without executing them',()=>{
 const raw=Object.fromEntries(flags.map(key=>[key,true]));
 Object.assign(raw,{databasePassword:"a'complex$password12345",awsVersion:'2.22.35',awsSha256:'a'.repeat(64),gitName:"Operator's name",gitEmail:'operator@example.com',phpExtras:true,trustedProxies:'192.0.2.0/24\n2001:db8::/32',sourceHost:'git.example.com',sourceFingerprint:'SHA256:'+'a'.repeat(43)});
 const {stages}=optionalServiceStages(raw,2222);
 assert.ok(stages.length>=18);
 for(const stage of stages){ const result=spawnSync('/bin/bash',['-n'],{input:runner('test',[stage]),encoding:'utf8'});assert.equal(result.status,0,stage.name+': '+result.stderr); }
 assert.ok(stages.find(stage=>stage.name==='Firewall').source.includes('TD_SSH_PORT'));
 assert.ok([...stages.find(stage=>stage.name==='MySQL database (Ubuntu package)').source.matchAll(/printf %s '([^']+)' \| base64 -d/g)].some(match=>Buffer.from(match[1],'base64').toString().includes('bind-address=127.0.0.1')));
 assert.ok(!JSON.stringify(stages).includes('fs.protected_regular = 0'));
 assert.ok(!JSON.stringify(stages).includes('forge_token='));
});
test('host profile validates injected names, secrets, and archive integrity requirements',()=>{
 for(const input of [{hostname:'x;id'},{appUser:'root'},{php:true,phpVersion:'8.5;id'},{node:true,nodeVersion:'99'},{mysql:true,databasePassword:'short'},{aws:true,awsVersion:'2.1.1'},{swap:true,swapGiB:-1},{trustedProxies:'192.0.2.1/999'},{trustedProxies:'include /etc/passwd;'},{sourceHost:'git.example.com',sourceFingerprint:'invalid'}]) assert.throws(()=>serviceOptions(input));
 assert.equal(serviceOptions({}).timezone,'UTC');
});
test('lifecycle stages quote fixed app identity and preserve volumes on ordinary stop',()=>{
 const app={id:'11111111-1111-1111-1111-111111111111',stack:'td-test'};
 for(const manager of ['portainer','komodo'])for(const action of ['start','stop','restart','update','backup','restore']){
  const stages=lifecycleStages(app,manager,action,'22222222-2222-2222-2222-222222222222');
  for(const stage of stages){ const result=spawnSync('/bin/bash',['-n'],{input:stage.source,encoding:'utf8'});assert.equal(result.status,0,action+': '+result.stderr); }
  if(action==='backup'){assert.ok(stages[0].source.includes('trap '));assert.ok(stages[0].source.includes('sha256sum compose.yaml app.env'));assert.ok(stages[0].source.includes('External/shared volumes'));}
  if(action==='restore'){assert.ok(stages[0].source.indexOf('sha256sum -c')<stages[0].source.indexOf('find /data'));assert.ok(stages[0].source.includes('cmp current-volumes saved-volumes'));}
 }
 assert.throws(()=>lifecycleStages(app,'portainer','restore','../bad'));
});
