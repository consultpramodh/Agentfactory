import { describe, expect, test } from "bun:test";
import type { CheckPrMergedResult } from "../runs/pr.ts";
import { createPrMergeChecker } from "./pr-merge.ts";

describe("createPrMergeChecker", () => {
	test("returns http_error status 0 for an unparseable URL without calling check", async () => {
		let called = false;
		const checker = createPrMergeChecker({
			token: "x",
			check: async () => {
				called = true;
				return { kind: "open" };
			},
			retryDelayMs: 0,
		});
		const result = await checker("https://example.com/not-a-pr");
		expect(result.kind).toBe("http_error");
		if (result.kind === "http_error") {
			expect(result.status).toBe(0);
			expect(result.message).toContain("unparseable");
		}
		expect(called).toBe(false);
	});

	test("returns merged on the happy path", async () => {
		const checker = createPrMergeChecker({
			token: "tok",
			check: async () => ({ kind: "merged", mergedAt: "2026-05-17T00:00:00.000Z" }),
			retryDelayMs: 0,
		});
		const result = await checker("https://github.com/o/r/pull/3");
		expect(result.kind).toBe("merged");
	});

	test("does not retry on 4xx http errors", async () => {
		let calls = 0;
		const checker = createPrMergeChecker({
			token: "tok",
			check: async () => {
				calls += 1;
				return { kind: "http_error", status: 404, message: "Not Found" };
			},
			retryDelayMs: 0,
		});
		const result = await checker("https://github.com/o/r/pull/3");
		expect(result.kind).toBe("http_error");
		expect(calls).toBe(1);
	});

	test("retries on transient http_error (status 0) and surfaces the eventual response", async () => {
		const responses: CheckPrMergedResult[] = [
			{ kind: "http_error", status: 0, message: "ETIMEDOUT" },
			{ kind: "http_error", status: 503, message: "Service Unavailable" },
			{ kind: "merged", mergedAt: "2026-05-17T01:00:00.000Z" },
		];
		let calls = 0;
		const checker = createPrMergeChecker({
			token: "tok",
			check: async () => {
				const next = responses[calls];
				if (next === undefined) throw new Error("ran out of stubbed responses");
				calls += 1;
				return next;
			},
			maxRetries: 2,
			retryDelayMs: 0,
		});
		const result = await checker("https://github.com/o/r/pull/3");
		expect(result.kind).toBe("merged");
		expect(calls).toBe(3);
	});

	test("returns the last transient response after exhausting retries", async () => {
		let calls = 0;
		const checker = createPrMergeChecker({
			token: "tok",
			check: async () => {
				calls += 1;
				return { kind: "http_error", status: 502, message: "Bad Gateway" };
			},
			maxRetries: 1,
			retryDelayMs: 0,
		});
		const result = await checker("https://github.com/o/r/pull/3");
		expect(result.kind).toBe("http_error");
		expect(calls).toBe(2);
	});

	test("reuses an open answer within minIntervalMs, then asks GitHub again", async () => {
		let calls = 0;
		let clock = 0;
		const checker = createPrMergeChecker({
			token: "tok",
			check: async () => {
				calls += 1;
				return { kind: "open" };
			},
			retryDelayMs: 0,
			minIntervalMs: 60_000,
			now: () => clock,
		});
		const url = "https://github.com/o/r/pull/3";
		expect((await checker(url)).kind).toBe("open");
		clock = 10_000;
		expect((await checker(url)).kind).toBe("open");
		clock = 59_999;
		expect((await checker(url)).kind).toBe("open");
		expect(calls).toBe(1);
		clock = 60_000;
		await checker(url);
		expect(calls).toBe(2);
	});

	test("never reuses a non-open answer and 0 disables the throttle", async () => {
		const results: CheckPrMergedResult[] = [
			{ kind: "http_error", status: 403, message: "rate limited" },
			{ kind: "merged", mergedAt: "2026-05-17T00:00:00.000Z" },
		];
		let calls = 0;
		const checker = createPrMergeChecker({
			token: "tok",
			check: async () => results[calls++] ?? { kind: "open" },
			retryDelayMs: 0,
			now: () => 0,
		});
		const url = "https://github.com/o/r/pull/4";
		expect((await checker(url)).kind).toBe("http_error");
		expect((await checker(url)).kind).toBe("merged");

		let unthrottled = 0;
		const eager = createPrMergeChecker({
			token: "tok",
			check: async () => {
				unthrottled += 1;
				return { kind: "open" };
			},
			retryDelayMs: 0,
			minIntervalMs: 0,
			now: () => 0,
		});
		await eager(url);
		await eager(url);
		expect(unthrottled).toBe(2);
	});

	test("fresh: true bypasses the throttle", async () => {
		let calls = 0;
		const checker = createPrMergeChecker({
			token: "tok",
			check: async () => {
				calls += 1;
				return calls === 1
					? { kind: "open" }
					: { kind: "merged", mergedAt: "2026-05-17T00:00:00.000Z" };
			},
			retryDelayMs: 0,
			minIntervalMs: 60_000,
			now: () => 0,
		});
		const url = "https://github.com/o/r/pull/5";
		expect((await checker(url)).kind).toBe("open");
		expect((await checker(url)).kind).toBe("open");
		expect((await checker(url, { fresh: true })).kind).toBe("merged");
		expect(calls).toBe(2);
	});
});
