import { auth } from "@/lib/auth";
import { isFromScheduler } from "@/lib/secrets";
import { SIGNED_OUT } from "@/lib/signed-out";

export default auth((req) => {
  const { pathname } = req.nextUrl;
  const isPublic =
    pathname.startsWith("/sign-in") ||
    pathname.startsWith("/api/auth") ||
    pathname.startsWith("/api/webhooks");

  if (isPublic) return;
  // Ask for the user, not just the session. When Auth.js is misconfigured (no
  // AUTH_SECRET) it has put an error object here instead of null, and a plain
  // truthiness check let every visitor in.
  if (req.auth?.user) return;

  // Scheduled sync callers (Vercel cron, GitHub Actions) authenticate with a
  // bearer secret instead of a session - the sync routes re-check it
  // themselves, so this only decides whether the request reaches them at all.
  if (pathname.startsWith("/api/sync") && isFromScheduler(req.headers)) return;

  // Send people to the sign-in page, but tell code. `fetch` follows the redirect
  // and takes the sign-in page for a good answer: an open dashboard whose session
  // had ended went on looking healthy while nothing arrived any more.
  if (pathname.startsWith("/api/")) return Response.json({ error: "unauth" }, { status: 401 });
  if (req.headers.has("next-action")) {
    // Next hands plain text to the caller of the action, as the error's message.
    return new Response(SIGNED_OUT, { status: 401, headers: { "content-type": "text/plain" } });
  }

  const signInUrl = new URL("/sign-in", req.nextUrl.origin);
  signInUrl.searchParams.set("from", pathname);
  return Response.redirect(signInUrl);
});

export const config = {
  // The manifest and the icons must stay reachable signed-out:
  // browsers fetch the manifest without credentials, so gating it behind auth
  // turns it into a redirect to /sign-in and the install prompt never appears.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|icon.svg|apple-icon.png).*)",
  ],
};
