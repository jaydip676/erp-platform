import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { loginSchema } from "@/lib/schemas";
import { jsonError } from "@/lib/api-route";
import { makeToken, setSessionCookie, verifyPassword } from "@/lib/auth";
import { requestIp, writeLog } from "@/lib/audit";

export async function POST(req: Request) {
  try {
    const body = loginSchema.parse(await req.json());
    const user = await prisma.user.findFirst({
      where: { username: body.username.trim(), active: true, deleted: false } as never,
    });
    if (!user || !(await verifyPassword(body.password, user.passwordHash))) {
      await writeLog({
        userId: user?.id ?? null,
        action: "LOGIN_FAILED",
        entity: "Sign in",
        detail: { summary: `Failed sign in for "${body.username.trim()}"`, username: body.username.trim(), reason: user ? "Wrong password" : "Unknown or disabled user", ip: requestIp(req) },
      });
      return NextResponse.json({ detail: "Username or password is incorrect." }, { status: 401 });
    }
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } as never }).catch(() => undefined);
    await writeLog({ userId: user.id, action: "LOGIN", entity: "Sign in", detail: { summary: `${user.username} signed in`, ip: requestIp(req) } });
    const token = await makeToken(user.id);
    await setSessionCookie(token, req);
    return NextResponse.json({
      access_token: token,
      token_type: "bearer",
      username: user.username,
      role: user.role,
    });
  } catch (e) {
    return jsonError(e);
  }
}