import { SetupNotice } from '@/components/SetupNotice';
import { isClerkConfigured } from '@/lib/clerk';
import { ProfileForm } from './ProfileForm';

export const dynamic = 'force-dynamic';

export default function ProfilePage() {
  if (!isClerkConfigured()) return <SetupNotice />;
  return <ProfileForm />;
}
