import { describe, expect, it } from "bun:test";
import type { UiNode } from "@oh-my-pi/pi-tui";
import { paintNode } from "@oh-my-pi/pi-tui/term/paint";
import { plainRows } from "@oh-my-pi/pi-tui/testing/cells";
import { corpusEnvironment } from "@oh-my-pi/pi-tui/testing/corpus";
import type { StatusFacts, StatusPlacement } from "../src/ui/status/facts";
import type { StatusLineSettings } from "../src/modes/view-model/status-line/types";
import {
	formatCompactTokenCount,
	formatTokensPerSecond,
	formatUsageStatLine,
} from "../src/modes/view-model/status-line/usage-line";
import { createStatusLine } from "../src/ui/status/status-line";

describe("formatCompactTokenCount", () => {
	it("keeps counts under one thousand exact", () => {
		expect(formatCompactTokenCount(0)).toBe("0");
		expect(formatCompactTokenCount(517)).toBe("517");
		expect(formatCompactTokenCount(999)).toBe("999");
	});

	it("scales to K and M with deepseek-harness's scaled rule (one decimal below 100, integer at 100+)", () => {
		expect(formatCompactTokenCount(1_000)).toBe("1K");
		expect(formatCompactTokenCount(1_234)).toBe("1.2K");
		expect(formatCompactTokenCount(194_392)).toBe("194K");
		expect(formatCompactTokenCount(46_842_394)).toBe("46.8M");
	});
});

describe("formatTokensPerSecond", () => {
	it("rounds high rates to integers and keeps one decimal below 100", () => {
		expect(formatTokensPerSecond(100)).toBe("100");
		expect(formatTokensPerSecond(97.34)).toBe("97.3");
		expect(formatTokensPerSecond(3)).toBe("3.0");
	});
});

describe("formatUsageStatLine", () => {
	it("renders measured tok/s, cache hit rate, and session totals like the reference layout", () => {
		// cacheRead makes the hit ratio ~99%: 4_637_397_006 / (4_637_397_006 + 46_842_394).
		const line = formatUsageStatLine({
			tokensPerSecond: 100,
			input: 46_842_394,
			output: 194_392,
			cacheRead: 4_637_397_006,
			cacheWrite: 0,
		});
		expect(line).toBe("100 tok/s | Cache hit 99% | Input 46.8M tok · Output 194K tok");
	});

	it("omits the speed part before the first stream and the cache part when no hits were reported", () => {
		expect(
			formatUsageStatLine({ tokensPerSecond: null, input: 1_000, output: 500, cacheRead: 2_000, cacheWrite: 0 }),
		).toBe("Cache hit 67% | Input 1K tok · Output 500 tok");
		expect(
			formatUsageStatLine({ tokensPerSecond: 12.3, input: 1_000, output: 500, cacheRead: 0, cacheWrite: 0 }),
		).toBe("12.3 tok/s | Input 1K tok · Output 500 tok");
	});

	it("is null until any usage exists, so the row stays off on a fresh session", () => {
		expect(
			formatUsageStatLine({ tokensPerSecond: null, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
		).toBeNull();
		expect(formatUsageStatLine({ tokensPerSecond: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })).toBeNull();
	});
});

/** Minimal facts for an empty custom bar, with the usage the stat row reads. */
function factsWithUsage(usage: { input: number; output: number; cacheRead: number; cacheWrite: number }): StatusFacts {
	return {
		usage: { ...usage, premiumRequests: 0, cost: 0 },
		tokensPerSecond: 100,
		usingSubscription: false,
		subagents: 0,
		jobs: 0,
		context: { tokens: 0, window: 0, percent: null },
		autoCompact: false,
		cwd: "/tmp",
		now: 0,
		activeMs: 0,
		hooks: [],
	} as unknown as StatusFacts;
}

const SETTINGS: StatusLineSettings = {
	preset: "custom",
	leftSegments: ["time"],
	rightSegments: [],
	sessionAccent: false,
};
const PLACEMENT: StatusPlacement = { bar: "full", gap: false, autocomplete: false };

/** The panel's rows, plain text, at `width` cells. */
function panelRows(
	usage: { input: number; output: number; cacheRead: number; cacheWrite: number },
	settings: StatusLineSettings,
): string[] {
	const line = createStatusLine({
		settings: () => settings,
		facts: () => factsWithUsage(usage),
		placement: () => PLACEMENT,
	});
	const env = corpusEnvironment("dark");
	return plainRows(paintNode(env, line.panel as unknown as UiNode, 200).rows ?? []).map(row => row.trimEnd());
}

describe("usage stat line (second row below the status bar)", () => {
	it("renders the measured usage row under the bar", () => {
		const rows = panelRows(
			{ input: 46_842_394, output: 194_392, cacheRead: 4_637_397_006, cacheWrite: 0 },
			{ ...SETTINGS, usageLine: true },
		);

		expect(rows).toContain("100 tok/s | Cache hit 99% | Input 46.8M tok · Output 194K tok");
	});

	it("hides the row when statusLine.usageLine is false", () => {
		const rows = panelRows(
			{ input: 1_000, output: 500, cacheRead: 0, cacheWrite: 0 },
			{ ...SETTINGS, usageLine: false },
		);

		expect(rows.some(row => row.includes("tok/s") || row.includes("Cache hit") || row.includes("Input "))).toBe(
			false,
		);
	});
});
