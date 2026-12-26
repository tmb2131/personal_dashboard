import { unstable_isUnrecognizedActionError as isUnrecognizedActionError } from "next/navigation";
import { SIGNED_OUT } from "@/lib/signed-out";
import { clearSignedOut, reportOutdated, reportSignedOut } from "./toasts";

type Refused = { ok: false; error: string };

/**
 * A server action that answers with `ok: false` whatever goes wrong.
 *
 * The actions already answer like that when Todoist or Notion says no. But one
 * that gets no answer at all throws: there is no connection, the session has
 * ended, or the dashboard was updated since this page was opened. React then
 * takes down the page it was called from, so ticking a task on the train
 * replaced the whole dashboard with "This page couldn't load".
 */
export function reachable<Args extends unknown[], Result extends { ok: boolean }>(
  action: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result | Refused> {
  return async (...args) => {
    try {
      const result = await action(...args);
      if ("error" in result && result.error === SIGNED_OUT) reportSignedOut();
      else clearSignedOut();
      return result;
    } catch (error) {
      return { ok: false, error: explainFailure(error) };
    }
  };
}

/** Why a server action got no answer, in words. Puts up the notice for what lasts. */
export function explainFailure(error: unknown): string {
  if (isUnrecognizedActionError(error)) {
    reportOutdated();
    return "Reload the dashboard first, then try again.";
  }
  if (error instanceof Error && error.message === SIGNED_OUT) {
    reportSignedOut();
    return SIGNED_OUT;
  }
  // Next marks an error that happened on the server with a digest, and keeps
  // the reason in the server's log.
  if (error instanceof Error && "digest" in error) return "Something went wrong. Try again.";
  return navigator.onLine
    ? "Couldn't reach the dashboard. Try again."
    : "You're offline. Try again once you have a connection.";
}
