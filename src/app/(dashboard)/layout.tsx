import { redirect } from 'next/navigation';
import { getSession } from '@/server/auth/session';
import { isSetupComplete } from '@/server/auth/rbac';
import { AppShell } from '@/components/layout/app-shell';

// Setup state and sessions belong to the running installation.
export const dynamic = 'force-dynamic';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const setupDone = await isSetupComplete();
  if (!setupDone) redirect('/setup');

  const session = await getSession();
  if (!session) redirect('/login');

  return <AppShell session={session}>{children}</AppShell>;
}
