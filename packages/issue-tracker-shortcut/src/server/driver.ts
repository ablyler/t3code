import * as Effect from "effect/Effect";

import * as ShortcutApi from "./ShortcutApi.ts";
import * as ShortcutIssueTracker from "./ShortcutIssueTracker.ts";

/**
 * The Shortcut tracker over its own REST v3 client. Needs the platform HttpClient, and the
 * server's `IssueTrackerHost` for the API token saved in Settings.
 */
export const make = ShortcutIssueTracker.make.pipe(
  Effect.provideServiceEffect(ShortcutApi.ShortcutApi, ShortcutApi.make),
);
