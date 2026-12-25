import { NextResponse, type NextRequest } from "next/server";
import { auth, getGoogleAccessToken } from "@/lib/auth";
import { describeGcalError, syncGcal } from "@/lib/sync/gcal";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "unauth" }, { status: 401 });

  try {
    const result = await syncGcal(() => getGoogleAccessToken(req));
    return NextResponse.json(result, { status: result.ok ? 200 : 500 });
  } catch (e) {
    return NextResponse.json({ ok: false, error: describeGcalError(e) }, { status: 500 });
  }
}
