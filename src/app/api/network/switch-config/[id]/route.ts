import { getSession } from '@/server/auth/session';
import { hasPermission } from '@/server/auth/rbac';
import { downloadSnapshot } from '@/server/services/switch-manager';
export const runtime='nodejs';
export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}){
  const s=await getSession();if(!s||!await hasPermission(s.userId,'network.manage'))return new Response('Forbidden',{status:403});
  const {id}=await params;if(!/^[a-f0-9-]{36}$/i.test(id))return new Response('Invalid ID',{status:400});
  try{return new Response(downloadSnapshot(id,s),{headers:{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename="switch-${id}.cfg"`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});}catch{return new Response('Backup not available or integrity check failed.',{status:404});}
}
