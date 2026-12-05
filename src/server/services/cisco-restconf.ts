import 'server-only';
import { request } from 'node:https';
import { readFileSync } from 'node:fs';
import { validManagementIp } from '@/lib/cisco-config';
const MAX=1024*1024;
export type LivePort={name:string;description:string|null;enabled:boolean|null;status:string|null};
export async function readCiscoInterfaces(ip:string,user:string,password:string):Promise<LivePort[]> {
  if(process.env.SWITCH_RESTCONF_ENABLED!=='true'||!validManagementIp(ip,process.env.SWITCH_MANAGEMENT_IPS))throw new Error('RESTCONF disabled or management IP not approved.');
  if(!user||!password||user.length>128||password.length>512||/[:\r\n]/.test(user))throw new Error('Enter valid read-only credentials.');
  const ca=process.env.SWITCH_CA_FILE?readFileSync(process.env.SWITCH_CA_FILE):undefined;
  const value=await new Promise<unknown>((resolve,reject)=>{
    const req=request({hostname:ip,port:443,path:'/restconf/data/ietf-interfaces:interfaces',method:'GET',rejectUnauthorized:true,ca,agent:false,headers:{Accept:'application/yang-data+json',Authorization:'Basic '+Buffer.from(user+':'+password).toString('base64')}},res=>{
      if(res.statusCode!==200){res.resume();reject(new Error('RESTCONF returned HTTP '+res.statusCode+'; check model, read-only access and enabled API.'));return;}
      if(!String(res.headers['content-type']).includes('json')){res.destroy();reject(new Error('Unexpected RESTCONF response type.'));return;}
      let count=0;const chunks:Buffer[]=[];res.on('data',(chunk:Buffer)=>{count+=chunk.length;if(count>MAX){req.destroy(new Error('RESTCONF response too large.'));return;}chunks.push(chunk);});res.on('error',reject);res.on('aborted',()=>reject(new Error('RESTCONF response interrupted.')));res.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{reject(new Error('Invalid RESTCONF JSON.'));}});
    });const timer=setTimeout(()=>req.destroy(new Error('RESTCONF request timed out.')),10000);req.on('close',()=>clearTimeout(timer));req.on('error',reject);req.end();
  });
  const root=value as Record<string,unknown>;const interfaces=root?.['ietf-interfaces:interfaces'] as Record<string,unknown>|undefined;const rows=interfaces?.interface;if(!Array.isArray(rows))throw new Error('Interface model not supported by this switch.');
  return rows.slice(0,2000).filter(r=>r&&typeof r.name==='string').map(r=>({name:r.name.slice(0,128),description:typeof r.description==='string'?r.description.slice(0,200):null,enabled:typeof r.enabled==='boolean'?r.enabled:null,status:typeof r['oper-status']==='string'?r['oper-status'].slice(0,40):null}));
}
