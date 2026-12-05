import 'server-only';
import { getSqlite } from '@/server/db';
import { randomUUID } from 'node:crypto';
import { computeLineDiff, parseCiscoConfig, summaryDiff, validManagementIp } from '@/lib/cisco-config';
import { configHash, openConfig, sealConfig, vaultKey } from '@/lib/switch-vault';
import type { SessionPayload } from '@/server/auth/session';

type Switch = {id:string;hostname:string|null;management_ip:string;manufacturer:string|null;model:string|null;site:string|null;rack:string|null;status:string};
type Snapshot = {id:string;device_id:string;kind:'RUNNING'|'STARTUP';encrypted_config:string;sha256:string;created_by:string;created_at:number};
type Change = {id:string;device_id:string;baseline_id:string;proposal:string;state:string;created_by:string;reviewed_by:string|null;verification_id:string|null;created_at:number;updated_at:number};
const sql=()=>getSqlite();
export function listSwitches():Switch[]{return sql().prepare("SELECT id,hostname,management_ip,manufacturer,model,site,rack,status FROM network_devices WHERE device_type='SWITCH' ORDER BY hostname,management_ip").all() as Switch[];}
export function getSwitch(id:string):Switch {const row=listSwitches().find(x=>x.id===id);if(!row)throw new Error('Switch not registered.');return row;}
export function approvedSwitch(id:string):Switch {const row=getSwitch(id);if(!validManagementIp(row.management_ip,process.env.SWITCH_MANAGEMENT_IPS))throw new Error('Management IP is not in SWITCH_MANAGEMENT_IPS.');return row;}
export function listSnapshots(device:string){return sql().prepare('SELECT id,device_id,kind,sha256,created_by,created_at FROM switch_config_snapshots WHERE device_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100').all(device) as Omit<Snapshot,'encrypted_config'>[];}
export function listChanges(device:string){return sql().prepare('SELECT * FROM switch_change_requests WHERE device_id=? ORDER BY created_at DESC LIMIT 100').all(device) as Change[];}
function getSnapshot(id:string):Snapshot{const row=sql().prepare('SELECT * FROM switch_config_snapshots WHERE id=?').get(id) as Snapshot|undefined;if(!row)throw new Error('Snapshot not found.');return row;}
function plaintext(row:Snapshot){const value=openConfig(row.encrypted_config,vaultKey(process.env.SWITCH_CONFIG_KEY),`${row.device_id}:${row.id}:${row.kind}`);if(configHash(value)!==row.sha256)throw new Error('Backup integrity check failed.');return value;}
function audit(session:SessionPayload,action:string,device:string,metadata:Record<string,unknown>){sql().prepare('INSERT INTO audit_logs (id,action,user_id,username_snapshot,resource_type,resource_id,success,metadata) VALUES (?,?,?,?,?,?,1,?)').run(randomUUID(),action,session.userId,session.username,'NETWORK_DEVICE',device,JSON.stringify(metadata));}
export function saveSnapshot(device:string,kind:string,text:string,session:SessionPayload){
  approvedSwitch(device);if(kind!=='RUNNING'&&kind!=='STARTUP')throw new Error('Invalid configuration kind.');parseCiscoConfig(text);
  const id=randomUUID(), hash=configHash(text), cipher=sealConfig(text,vaultKey(process.env.SWITCH_CONFIG_KEY),`${device}:${id}:${kind}`);
  sql().transaction(()=>{sql().prepare('INSERT INTO switch_config_snapshots VALUES (?,?,?,?,?,?,?)').run(id,device,kind,cipher,hash,session.userId,Date.now());audit(session,'SWITCH_CONFIG_IMPORTED',device,{snapshotId:id,kind,sha256:hash});})();return id;
}
export function inspectSnapshot(device:string,id:string){const row=getSnapshot(id);if(row.device_id!==device)throw new Error('Snapshot not found on this switch.');return parseCiscoConfig(plaintext(row));}
export function compareSnapshots(device:string,a:string,b:string){return summaryDiff(inspectSnapshot(device,a),inspectSnapshot(device,b));}
export function compareSnapshotLines(device:string,beforeId:string,afterId:string){
  const beforeRow=getSnapshot(beforeId);const afterRow=getSnapshot(afterId);
  if(beforeRow.device_id!==device||afterRow.device_id!==device)throw new Error('Snapshot not found on this switch.');
  return computeLineDiff(plaintext(beforeRow),plaintext(afterRow));
}
export function downloadSnapshot(id:string,session:SessionPayload){const row=getSnapshot(id);approvedSwitch(row.device_id);const data=plaintext(row);audit(session,'SWITCH_CONFIG_EXPORTED',row.device_id,{snapshotId:id});return data;}
export function createChange(device:string,baseline:string,proposal:string,session:SessionPayload){
  approvedSwitch(device);if(proposal.trim().length<10||proposal.length>4000)throw new Error('Enter a change plan of 10–4000 characters, without secrets.');
  sql().transaction(()=>{const current=listSnapshots(device).find(s=>s.kind==='RUNNING');if(!current||current.id!==baseline)throw new Error('Import the latest running configuration first.');const id=randomUUID(),now=Date.now();sql().prepare('INSERT INTO switch_change_requests (id,device_id,baseline_id,proposal,state,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run(id,device,baseline,proposal.trim(),'PENDING',session.userId,now,now);audit(session,'SWITCH_CHANGE_PROPOSED',device,{changeId:id,baselineId:baseline});})();
}
export function updateChange(device:string,id:string,decision:string,verification:string,session:SessionPayload){
  approvedSwitch(device);sql().transaction(()=>{
    const row=sql().prepare('SELECT * FROM switch_change_requests WHERE id=? AND device_id=?').get(id,device) as Change|undefined;if(!row)throw new Error('Change request not found.');
    const current=listSnapshots(device).find(s=>s.kind==='RUNNING');let next:string;let verified:string|null=null;
    if(decision==='APPROVE'&&row.state==='PENDING'&&row.created_by!==session.userId&&current?.id===row.baseline_id){next='APPROVED';}
    else if(decision==='REVIEW'&&row.state==='APPROVED'&&row.created_by!==session.userId&&verification&&current?.id===verification&&verification!==row.baseline_id&&current.created_at>row.updated_at){next='REVIEWED';verified=verification;}
    else if(decision==='CANCEL'&&(row.state==='PENDING'||row.state==='APPROVED')){next='CANCELLED';}
    else throw new Error('Invalid transition, stale baseline, missing new running export, or independent reviewer required.');
    sql().prepare('UPDATE switch_change_requests SET state=?,reviewed_by=?,verification_id=?,updated_at=? WHERE id=?').run(next,session.userId,verified,Date.now(),id);audit(session,'SWITCH_CHANGE_'+next,device,{changeId:id,verificationId:verified});
  })();
}
