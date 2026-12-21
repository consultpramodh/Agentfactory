import { describe, expect, test } from "bun:test";
import { conditionalGetJson, EtagCache } from "./github-etag.ts";

const URL_A = "https://api.github.com/repos/o/r/pulls/1";

function recordingFetch(responses: Response[]): {
	fetch: typeof fetch;
	sent: Record<string, string>[];
} {
	const sent: Record<string, string>[] = [];
	const fetchImpl = (async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
		sent.push({ ...((init?.headers as Record<string, string> | undefined) ?? {}) });
		const next = responses.shift();
		if (next === undefined) throw new Error("no more responses");
		return next;
	}) as unknown as typeof fetch;
	return { fetch: fetchImpl, sent };
}

describe("conditionalGetJson", () => {
	test("sends If-None-Match after a 200 with an ETag and serves the cached body on 304", async () => {
		const cache = new EtagCache();
		const { fetch, sent } = recordingFetch([
			new Response(JSON.stringify({ state: "open" }), {
				status: 200,
				headers: { etag: '"v1"' },
			}),
			new Response(null, { status: 304 }),
		]);
		const first = await conditionalGetJson({ url: URL_A, headers: { a: "1" }, fetch, cache });
		expect(first).toEqual({ ok: true, body: { state: "open" }, notModified: false });
		expect(sent[0]?.["if-none-match"]).toBeUndefined();

		const second = await conditionalGetJson({ url: URL_A, headers: { a: "1" }, fetch, cache });
		expect(second).toEqual({ ok: true, body: { state: "open" }, notModified: true });
		expect(sent[1]?.["if-none-match"]).toBe('"v1"');
	});

	test("reports non-200 statuses and thrown fetches as failures", async () => {
		const cache = new EtagCache();
		const { fetch } = recordingFetch([new Response("nope", { status: 404 })]);
		expect(await conditionalGetJson({ url: URL_A, headers: {}, fetch, cache })).toEqual({
			ok: false,
			status: 404,
			text: "nope",
		});
		const throwing = (async () => {
			throw new Error("ECONNRESET");
		}) as unknown as typeof globalThis.fetch;
		expect(await conditionalGetJson({ url: URL_A, headers: {}, fetch: throwing, cache })).toEqual({
			ok: false,
			status: 0,
			text: "ECONNRESET",
		});
	});

	test("evicts the oldest entry past maxEntries", () => {
		const cache = new EtagCache(2);
		cache.set("a", { etag: "1", body: 1 });
		cache.set("b", { etag: "2", body: 2 });
		cache.set("c", { etag: "3", body: 3 });
		expect(cache.size).toBe(2);
		expect(cache.get("a")).toBeUndefined();
		expect(cache.get("c")?.body).toBe(3);
	});
});
