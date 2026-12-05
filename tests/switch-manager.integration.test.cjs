// Run on a throwaway SQLite database, not the application's database.
// Uses Node's sqlite adapter to exercise real service SQL and transition logic.
const {test}=require('node:test');const a=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const {DatabaseSync}=require('node:sqlite');const ts=require('typescript');
const root=path.resolve(__dirname,'..');const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');for(const file of fs.readdirSync(path.join(root,'src/server/db/migrations')).filter(n=>n.endsWith('.sql')).sort())db.exec(fs.readFileSync(path.join(root,'src/server/db/migrations',file),'utf8'));
const adapter={prepare:q=>db.prepare(q),transaction:fn=>()=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}};
const modules={'server-only':{},'@/server/db':{getSqlite:()=>adapter},'@/lib/cisco-config':require('../src/lib/cisco-config.ts'),'@/lib/switch-vault':require('../src/lib/switch-vault.ts')};
const code=ts.transpileModule(fs.readFileSync(path.join(root,'src/server/services/switch-manager.ts'),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;const mod={exports:{}};new Function('require','module','exports',code)(name=>Object.hasOwn(modules,name)?modules[name]:require(name),mod,mod.exports);const svc=mod.exports;
process.env.SWITCH_MANAGEMENT_IPS='192.168.10.1,192.168.10.2';process.env.SWITCH_CONFIG_KEY='ab'.repeat(32);
db.exec("INSERT INTO network_devices(id,management_ip,device_type) VALUES ('a','192.168.10.1','SWITCH'),('b','192.168.10.2','SWITCH'),('c','192.168.10.3','SWITCH')");
const admin={userId:'admin1',username:'admin1',sessionId:'1'},reviewer={userId:'admin2',username:'admin2',sessionId:'2'};const config='hostname LAB\ninterface Gi1/0/1\n description Lab\n';
const delay=()=>new Promise(r=>setTimeout(r,5));
test('real SQL: snapshot, isolation, approval, post-change review and audit',async()=>{
 a.throws(()=>svc.saveSnapshot('c','RUNNING',config,admin));
 const id=svc.saveSnapshot('a','RUNNING',config,admin);a.equal(svc.downloadSnapshot(id,admin),config);a.throws(()=>svc.inspectSnapshot('b',id));a.equal(svc.inspectSnapshot('a',id).hostname,'LAB');
 a.ok(!db.prepare('SELECT encrypted_config FROM switch_config_snapshots WHERE id=?').get(id).encrypted_config.includes(config));
 svc.createChange('a',id,'Review intended lab port description change',admin);const change=svc.listChanges('a')[0];a.throws(()=>svc.updateChange('a',change.id,'APPROVE','',admin));svc.updateChange('a',change.id,'APPROVE','',reviewer);a.equal(svc.listChanges('a')[0].state,'APPROVED');a.throws(()=>svc.updateChange('a',change.id,'REVIEW',id,reviewer));await delay();const next=svc.saveSnapshot('a','RUNNING',config.replace('description Lab','description Approved lab'),admin);a.ok(svc.compareSnapshots('a',id,next).length);svc.updateChange('a',change.id,'REVIEW',next,reviewer);a.equal(svc.listChanges('a')[0].state,'REVIEWED');a.throws(()=>svc.createChange('a',id,'Stale snapshot must not be allowed',admin));a.equal(db.prepare('SELECT count(*) n FROM audit_logs').get().n,6);
});
