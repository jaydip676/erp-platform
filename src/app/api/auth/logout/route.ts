import { NextResponse } from "next/server";
import { clearSessionCookie, getCurrentUser } from "@/lib/auth";
import { requestIp, writeLog } from "@/lib/audit";

export async function POST(req: Request) {
  const user = await getCurrentUser(req).catch(() => null);
  if (user) await writeLog({ userId: user.id, action: "LOGOUT", entity: "Sign in", detail: { summary: `${user.username} signed out`, ip: requestIp(req) } });
  await clearSessionCookie();
  return NextResponse.json({ ok: true });
}
