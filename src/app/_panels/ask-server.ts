import { clearSignedOut, reportSignedOut } from "./toasts";

export type ServerReply<Body> = {
  ok: boolean;
  /** Why not, in words for the reader. Null when all is well. */
  error: string | null;
  signedOut: boolean;
  /** Empty when no answer came. */
  body: Partial<Body>;
};

/**
 * Ask one of the sync routes for something. It never throws, and it keeps the
 * "you're signed out" notice true: whichever request finds out first puts it up,
 * and the first one that gets through again takes it down.
 */
export async function askServer<Body extends object>(
  path: string,
  method: "GET" | "POST" = "POST",
): Promise<ServerReply<Body>> {
  let res: Response;
  try {
    res = await fetch(path, { method, cache: "no-store" });
  } catch {
    return { ok: false, error: "No connection", signedOut: false, body: {} };
  }
  if (res.status === 401) {
    reportSignedOut();
    return { ok: false, error: "Signed out", signedOut: true, body: {} };
  }
  clearSignedOut();
  const body = (await res.json().catch(() => ({}))) as Partial<Body> & {
    ok?: boolean;
    error?: string;
  };
  const ok = res.ok && body.ok !== false;
  return {
    ok,
    error: ok ? null : (body.error ?? `The server answered with ${res.status}`),
    signedOut: false,
    body,
  };
}
