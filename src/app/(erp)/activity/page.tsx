import { getCurrentUser } from "@/lib/auth";
import { NoAccess } from "@/components/no-access";
import { isAdmin } from "@/lib/access";
import { ActivityClient } from "@/app/(erp)/activity/activity-client";

/** Admin-only: who did what, and when. */
export default async function ActivityPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  return <>{isAdmin(user) ? <ActivityClient /> : <NoAccess />}</>;
}
