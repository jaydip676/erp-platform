import { userPermissions } from "@/lib/access";
import { homePath } from "@/lib/permissions";
import { NoAccess } from "@/components/no-access";
import { getCurrentUser } from "@/lib/auth";
import { RejectionsClient } from "@/app/(erp)/rejections/rejections-client";

export default async function RejectionsPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  const perms = userPermissions(user);
  if (!perms.includes("rejections.view")) {
    return (
      <>
        <NoAccess home={homePath(perms)} />
      </>
    );
  }
  return (
    <>
      <RejectionsClient canAdd={perms.includes("rejections.repair.add")} canDelete={perms.includes("rejections.repair.delete")} canRegister={perms.includes("rejections.register.view")} canRepair={perms.includes("rejections.repair.view")} />
    </>
  );
}