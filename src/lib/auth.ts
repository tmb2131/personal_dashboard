import NextAuth from "next-auth";
import { getToken } from "next-auth/jwt";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import type { NextRequest } from "next/server";
import { secretsMatch } from "@/lib/secrets";

const ALLOWED_EMAIL = process.env.ALLOWED_EMAIL?.toLowerCase();

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      authorization: {
        params: {
          scope:
            "openid email profile https://www.googleapis.com/auth/calendar.readonly",
          prompt: "consent",
          access_type: "offline",
          response_type: "code",
        },
      },
    }),
    // The Mac app can't use Google here: Google refuses OAuth inside an
    // embedded browser, and no amount of user-agent shaping gets past it. The
    // session is only an access gate anyway — Calendar reads run off
    // GOOGLE_REFRESH_TOKEN server-side — so the desktop app presents its own
    // shared secret instead and gets an otherwise ordinary session.
    Credentials({
      id: "desktop",
      name: "Desktop app",
      credentials: { token: { label: "Desktop token", type: "password" } },
      authorize: (credentials) => {
        const expected = process.env.DESKTOP_TOKEN;
        if (!expected || !ALLOWED_EMAIL) return null;
        const provided =
          typeof credentials?.token === "string" ? credentials.token : "";
        if (!secretsMatch(provided, expected)) return null;
        return { id: "desktop", email: ALLOWED_EMAIL };
      },
    }),
  ],
  session: { strategy: "jwt" },
  callbacks: {
    async signIn({ user }) {
      if (!ALLOWED_EMAIL) return false;
      return user.email?.toLowerCase() === ALLOWED_EMAIL;
    },
    async jwt({ token, account }) {
      if (account) {
        token.accessToken = account.access_token;
      }
      return token;
    },
  },
  // Without a page for errors, someone who picks the wrong Google account ends up
  // on one of Auth.js's own.
  pages: { signIn: "/sign-in", error: "/sign-in" },
});

/**
 * Server-only access to the Google access token. The token lives inside the
 * encrypted session JWT only - it is deliberately NOT copied into the
 * client-visible session object, because /api/auth/session returns that object
 * to any JavaScript running in the page.
 */
export async function getGoogleAccessToken(
  req: NextRequest,
): Promise<string | undefined> {
  // Auth.js names its cookie after the protocol, and `getToken` has to be told
  // which of the two to read.
  const secureCookie = req.cookies
    .getAll()
    .some(({ name }) => name.startsWith("__Secure-authjs.session-token"));
  const token = await getToken({ req, secret: process.env.AUTH_SECRET, secureCookie });
  return (token?.accessToken as string | null | undefined) ?? undefined;
}
