import { redirect } from 'next/navigation';
import { isSetupComplete } from '@/server/auth/rbac';
import { SetupForm } from './setup-form';

export const metadata = { title: 'Initial Setup — Endpoint Manager' };
export const dynamic = 'force-dynamic';

export default async function SetupPage() {
  const done = await isSetupComplete();
  if (done) redirect('/login');

  return <SetupForm />;
}
