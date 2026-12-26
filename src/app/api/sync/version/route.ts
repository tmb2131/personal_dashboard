import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getDataVersion } from "@/lib/sync/data-version";

export const dynamic = "force-dynamic";

// Lets an open page notice what changed without it, at the price of one query.
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "unauth" }, { status: 401 });

  try {
    return NextResponse.json({ ok: true, version: await getDataVersion() });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}
