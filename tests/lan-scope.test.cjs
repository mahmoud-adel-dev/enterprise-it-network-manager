const {test}=require('node:test'); const assert=require('node:assert/strict');
const {validateLanScope,lanHostCount}=require('../src/lib/lan-scope.ts');
const allow='192.168.10.0/24,10.2.0.0/16';
for (const v of ['192.168.10.0/24','192.168.10.128/25','10.2.8.0/24','10.2.8.1/32']) test('allows '+v,()=>assert.equal(validateLanScope(v,allow),null));
for (const v of ['192.168.11.0/24','10.2.0.0/16','192.168.10.1/24','192.168.999.0/24','8.8.8.0/24','127.0.0.0/24','192.168.10.0/24,10.2.8.0/24']) test('blocks '+v,()=>assert.ok(validateLanScope(v,allow)));
test('fails closed without allowlist',()=>assert.ok(validateLanScope('192.168.10.0/24','')));
test('fails closed on invalid allowlist',()=>assert.ok(validateLanScope('192.168.10.0/24',allow+',8.8.8.0/24')));
test('host counts',()=>assert.deepEqual(['/24','/25','/31','/32'].map(x=>lanHostCount('10.2.8.0'+x)),[254,126,2,1]));
