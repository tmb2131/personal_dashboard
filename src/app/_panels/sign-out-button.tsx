"use client";

import { useTransition } from "react";
import { unstable_rethrow } from "next/navigation";
import { SIGNED_OUT } from "@/lib/signed-out";
import { explainFailure } from "./reachable";
import { signOutAction } from "./sign-out-action";
import { showToast } from "./toasts";

export function SignOutButton({ className }: { className?: string }) {
  const [pending, startTransition] = useTransition();

  const signOut = () =>
    startTransition(async () => {
      try {
        await signOutAction();
      } catch (error) {
        // On success the way to the sign-in page comes as an error, meant for Next.
        unstable_rethrow(error);
        if (error instanceof Error && error.message === SIGNED_OUT) {
          // Someone was here before. Loading the page again leads to the sign-in page.
          window.location.reload();
          return;
        }
        showToast({ id: "sign-out", tone: "error", message: explainFailure(error) });
      }
    });

  return (
    <button type="button" onClick={signOut} disabled={pending} className={className}>
      {pending ? "Signing out…" : "Sign out"}
    </button>
  );
}
