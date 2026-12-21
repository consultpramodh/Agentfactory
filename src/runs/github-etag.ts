/**
 * `src/runs/github-etag.ts` — conditional-GET cache for warren's GitHub REST
 * polling loops (the CI-fixer check-runs poll and the plan-run merge poll).
 *
 * Both loops re-read the same resource every tick and the answer rarely
 * changes. GitHub answers a request carrying `If-None-Match: <etag>` with
 * `304 Not Modified` when nothing changed, and an authorized 304 does NOT
 * count against the primary rate limit. Sending the ETag by default turns a
 * steady-state poll from a billed call into a free one.
 *
 * The cache is in-process and bounded (oldest entry evicted first), so a
 * long-lived server cannot grow it without limit and a restart only costs
 * one full read per resource.
 */

interface EtagEntry {
	readonly etag: string;
	readonly body: unknown;
}

export const DEFAULT_ETAG_CACHE_MAX_ENTRIES = 500;

export class EtagCache {
	private readonly entries = new Map<string, EtagEntry>();

	constructor(private readonly maxEntries: number = DEFAULT_ETAG_CACHE_MAX_ENTRIES) {}

	get(url: string): EtagEntry | undefined {
		return this.entries.get(url);
	}

	set(url: string, entry: EtagEntry): void {
		this.entries.delete(url);
		this.entries.set(url, entry);
		while (this.entries.size > this.maxEntries) {
			const oldest = this.entries.keys().next();
			if (oldest.done === true) break;
			this.entries.delete(oldest.value);
		}
	}

	get size(): number {
		return this.entries.size;
	}
}

/** Process-wide cache shared by the polling loops. */
export const githubEtagCache = new EtagCache();

export type ConditionalGetResult =
	| { readonly ok: true; readonly body: unknown; readonly notModified: boolean }
	| { readonly ok: false; readonly status: number; readonly text: string };

export interface ConditionalGetInput {
	readonly url: string;
	readonly headers: Record<string, string>;
	readonly fetch: typeof fetch;
	readonly cache?: EtagCache;
}

/**
 * GET `url` as JSON, revalidating against the cached ETag. A 304 returns
 * the cached body. A 200 refreshes the cache when the response carries an
 * ETag. Any other status (or a thrown fetch, reported as status 0) is
 * returned as a failure for the caller to map onto its own error shape.
 */
export async function conditionalGetJson(
	input: ConditionalGetInput,
): Promise<ConditionalGetResult> {
	const cache = input.cache ?? githubEtagCache;
	const cached = cache.get(input.url);
	const headers =
		cached !== undefined ? { ...input.headers, "if-none-match": cached.etag } : input.headers;

	let res: Response;
	try {
		res = await input.fetch(input.url, { method: "GET", headers });
	} catch (err) {
		return { ok: false, status: 0, text: err instanceof Error ? err.message : String(err) };
	}

	if (res.status === 304 && cached !== undefined) {
		return { ok: true, body: cached.body, notModified: true };
	}
	if (res.status !== 200) {
		let text = "";
		try {
			text = await res.text();
		} catch {
			// body unreadable — the status alone is the signal
		}
		return { ok: false, status: res.status, text };
	}

	let body: unknown = null;
	try {
		body = await res.json();
	} catch {
		body = null;
	}
	const etag = res.headers.get("etag");
	if (etag !== null && etag !== "" && body !== null) {
		cache.set(input.url, { etag, body });
	}
	return { ok: true, body, notModified: false };
}
