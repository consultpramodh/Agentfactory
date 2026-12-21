import { isTerminalRunState, type RunState } from "@/api/types.ts";

/**
 * UI polling cadences (API-budget defaults). One home so a page cannot
 * quietly drift back to a 3-5s poll.
 *
 * - `LIST_POLL_MS` — list pages (runs, plan-runs, ready plans). A list a
 *   person is scanning does not need sub-15s freshness.
 * - `ACTIVE_POLL_MS` — a live detail page with no event stream to lean on.
 * - `STREAM_FALLBACK_POLL_MS` — a live detail page whose SSE stream is
 *   connected. The stream already invalidates the query on state-changing
 *   events, so the poll is only a safety net.
 */
export const LIST_POLL_MS = 15_000;
export const ACTIVE_POLL_MS = 5_000;
export const STREAM_FALLBACK_POLL_MS = 30_000;

/**
 * Run-detail poll cadence: stop once terminal; while the SSE stream is live
 * it invalidates the query on every state-changing event, so the poll drops
 * to a slow safety net.
 */
export function runDetailPollMs(state: RunState | undefined, streamLive: boolean): number | false {
	if (state !== undefined && isTerminalRunState(state)) return false;
	return streamLive ? STREAM_FALLBACK_POLL_MS : ACTIVE_POLL_MS;
}
