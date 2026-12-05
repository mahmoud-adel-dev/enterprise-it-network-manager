import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
export function vaultKey(value: string | undefined): Buffer {
  if(!value || !/^[0-9a-fA-F]{64}$/.test(value)) throw new Error('Configure SWITCH_CONFIG_KEY (64 random hexadecimal characters) on the server.');
  return Buffer.from(value,'hex');
}
export function sealConfig(text:string,key:Buffer,context:string):string {
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv); cipher.setAAD(Buffer.from(context));
  const encrypted=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);
  return [iv,cipher.getAuthTag(),encrypted].map(b=>b.toString('base64')).join('.');
}
export function openConfig(blob:string,key:Buffer,context:string):string {
  const parts=blob.split('.'); if(parts.length!==3) throw new Error('Invalid encrypted backup');
  const [iv,tag,encrypted]=parts.map(s=>Buffer.from(s,'base64')); if(iv.length!==12||tag.length!==16)throw new Error('Invalid encrypted backup');
  const decipher=createDecipheriv('aes-256-gcm',key,iv);decipher.setAAD(Buffer.from(context));decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted),decipher.final()]).toString('utf8');
}
export const configHash=(text:string)=>createHash('sha256').update(text,'utf8').digest('hex');
