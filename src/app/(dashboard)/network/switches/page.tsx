import Link from 'next/link';
import { getSession } from '@/server/auth/session';
import { hasPermission } from '@/server/auth/rbac';
import { listSwitches } from '@/server/services/switch-manager';
import { validManagementIp } from '@/lib/cisco-config';
export const dynamic='force-dynamic';
export default async function SwitchesPage(){
  const session=await getSession();if(!session||!await hasPermission(session.userId,'network.manage'))return <p className="p-6">Network management permission required.</p>;
  const switches=listSwitches();return <main className="p-6 space-y-5 max-w-7xl">
    <h1 className="text-2xl font-bold">Cisco Switch Management</h1><p className="text-sm text-muted-foreground">Inventory, secure web access, configuration vault and change control. Registration does not prove connectivity.</p>
    <Link className="underline" href="/network/infrastructure">Register or view infrastructure devices</Link>
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{switches.map(s=><div key={s.id} className="border rounded-xl p-4 space-y-2"><h2 className="font-bold">{s.hostname||s.management_ip}</h2><p>{s.manufacturer||'Vendor unknown'} · {s.model||'Model unknown'}</p><p className="font-mono text-sm">{s.management_ip}</p><p className="text-sm">Site: {s.site||'Unknown'} · Rack: {s.rack||'Unknown'}</p><p className="text-xs">{validManagementIp(s.management_ip,process.env.SWITCH_MANAGEMENT_IPS)?'Management IP approved':'Management IP not approved'}</p><Link className="underline" href={'/network/switches/'+s.id}>Manage / configuration history</Link></div>)}</div>
    {!switches.length&&<p>No registered switches. Register each managed switch using its real management IP and model.</p>}
  </main>;
}
