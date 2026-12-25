import { signIn } from "@/lib/auth";

/** What went wrong, by the name Auth.js has for it. */
const PROBLEMS: Record<string, string> = {
  AccessDenied: "That account has no access to this dashboard. Try another one.",
  Configuration: "Signing in isn't set up right. The log of the server says why.",
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { error } = await searchParams;

  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-6">
        <div className="space-y-1.5">
          <h1 className="font-serif text-[26px] leading-tight italic">Dashboard</h1>
          <p className="text-sm text-fg-muted">Sign in to continue.</p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {PROBLEMS[String(error)] ?? "Signing in didn't work. Try again."}
          </p>
        )}
        <form
          action={async () => {
            "use server";
            await signIn("google", { redirectTo: "/" });
          }}
        >
          <button
            type="submit"
            className="inline-flex h-10 w-full items-center justify-center rounded-md border border-border-strong bg-bg-elevated text-sm font-medium transition-colors duration-200 ease-out hover:border-fg-subtle motion-safe:active:scale-[0.99] motion-reduce:duration-0"
          >
            Continue with Google
          </button>
        </form>
      </div>
    </main>
  );
}
