/** /dump renders tools as TypeScript signatures plus native-syntax examples, and the transcript with markdown role headings. */
import { describe, expect, it } from "bun:test";
import { type } from "@oh-my-pi/omptype";
import type { PromptStabilityReport } from "@oh-my-pi/pi-agent-core";
import type { AssistantMessage, Model } from "@oh-my-pi/pi-ai";
import {
	type FormatSessionDumpTextOptions,
	formatSessionDumpText,
	formatSubagentDumpText,
	type SessionDumpToolInfo,
} from "@oh-my-pi/pi-coding-agent/session/session-dump-format";
import { INTENT_FIELD } from "@oh-my-pi/pi-wire";
import { ZERO_USAGE } from "../helpers/agent-session-9";

const HARMONY_MODEL = { provider: "openai", id: "gpt-5", name: "GPT-5" } as Model;

function expectText(out: string, contains: string[], excludes: string[] = []): void {
	for (const s of contains) expect(out).toContain(s);
	for (const s of excludes) expect(out).not.toContain(s);
}

const dumpTool = (tool: Partial<SessionDumpToolInfo>, extra: Partial<FormatSessionDumpTextOptions> = {}) =>
	formatSessionDumpText({
		messages: [],
		tools: [{ name: "web_search", description: "Searches the web.", parameters: { type: "object" }, ...tool }],
		...extra,
	});

const assistant = (content: AssistantMessage["content"]): AssistantMessage => ({
	role: "assistant",
	content,
	api: "mock",
	provider: "mock",
	model: "mock",
	usage: ZERO_USAGE,
	stopReason: "stop",
	timestamp: 2,
});

const NOTICE = "<system-notice>\nBackground job completed with:\n```sh\nprintf 'done\\n'\n```\n</system-notice>";
const FENCED_NOTICE = `\`\`\`\`xml\n${NOTICE}\n\`\`\`\``;
const ORDINARY = "<system-noticeable>ordinary custom content</system-noticeable>";

describe("formatSessionDumpText tool parameters", () => {
	it("renders arktype schemas as a TypeScript signature, not schema internals", () => {
		const out = dumpTool({
			parameters: type({ "query /** search query */": "string", "recency?": "'day' | 'week'" }),
		});
		expectText(out, ["namespace functions {", "type web_search = (_: {", "// search query", "query: string,"]);
		expectText(out, ['recency?: "day" | "week",'], ["_arktype", "ArkType", '<parameter name="type">']);
	});

	it("passes plain JSON-Schema parameters through to a TypeScript signature", () => {
		const properties = { path: { type: "string", description: "a path" } };
		const out = dumpTool({ name: "legacy", parameters: { type: "object", properties, required: ["path"] } });
		expectText(out, ["type legacy = (_: {", "// a path", "path: string,"]);
	});

	it("includes tool examples in Python call syntax", () => {
		const examples = [{ call: { paths: ["src/**/*.ts"] } }];
		const out = dumpTool({ name: "glob", parameters: type({ paths: "string[]" }), examples });
		expectText(out, ["## Available Tools", "@example", 'glob(paths=["src/**/*.ts"])']);
	});

	it.each([
		{ inlineToolDescriptors: true, systemPrompt: undefined, listed: false },
		// A system prompt mentioning tool headings must not suppress the section.
		{ inlineToolDescriptors: false, systemPrompt: ["# Inventory\nrule about # Tool: web_search."], listed: true },
	])("Available Tools section with inlineToolDescriptors=$inlineToolDescriptors", ({ listed, ...extra }) => {
		expect(dumpTool({}, extra).includes("## Available Tools")).toBe(listed);
	});
});

describe("formatSessionDumpText markdown-headings transcript", () => {
	it("uses portable handoff and completed marker headings without exposing stale terminal text", () => {
		const out = formatSessionDumpText({
			messages: [
				{
					role: "custom",
					customType: "handoff",
					content: "Continue with the migration",
					display: true,
					timestamp: 1,
				},
				{
					role: "custom",
					customType: "idle-compaction-marker",
					content: "\uF017 stale label",
					display: true,
					excludeFromContext: true,
					details: { method: "shake", trigger: "model-switch", tokensBefore: 380, tokensFreed: 200 },
					timestamp: 2,
				},
			],
		});
		expectText(
			out,
			["## 🤝 Handed off", "Continue with the migration", "## 🫨 Shaken · on model switch · 200 tokens freed"],
			["stale label"],
		);
	});

	it("renders the main /dump transcript with legacy markdown role headings, not native envelopes", () => {
		const args = { [INTENT_FIELD]: "Reading the file", path: "src/foo.ts" };
		const out = formatSessionDumpText({
			model: { provider: "openai", id: "gpt-5", name: "GPT-5" } as Model,
			messages: [
				{ role: "user", content: "Hello", timestamp: 1 },
				assistant([
					{ type: "text", text: "Reading." },
					{ type: "toolCall", id: "c1", name: "read", arguments: args },
				]),
				{
					role: "toolResult",
					toolCallId: "c1",
					toolName: "read",
					content: [{ type: "text", text: "file body" }],
					isError: false,
					timestamp: 3,
				},
			],
		});
		// The intent renders as a `//` comment, never inside the YAML args; no XML invoke or native envelopes.
		expectText(out, ["## User", "## Assistant", "### Tool Result: read", "### Tool Call: read", "file body"]);
		expectText(out, ["path: src/foo.ts", "// Reading the file"], [`${INTENT_FIELD}:`, "<invoke ", "<parameter "]);
		expectText(out, [], ["## Transcript", "<|start|>"]);
	});

	it("heads a subagent dump with its path, persisted model, and killed status", () => {
		const killed = formatSubagentDumpText({
			key: "Explore/Helper",
			aborted: true,
			messages: [{ role: "user", content: "helper task", timestamp: 3 }],
		});
		expect(killed.startsWith("# Subagent: Explore/Helper\n\nModel: (unknown)\nStatus: aborted\n")).toBe(true);
		expect(killed).toContain("## User · 1970-01-01T00:00:00.003Z\n\nhelper task");

		const live = formatSubagentDumpText({
			key: "Explore",
			model: "anthropic/claude-sonnet",
			thinkingLevel: "high",
			messages: [{ role: "user", content: "explore task", timestamp: 2 }],
		});
		expectText(live, ["Model: anthropic/claude-sonnet\nThinking Level: high\n"], ["Status: aborted"]);
	});

	it("still renders the transcript when a persisted timestamp is outside the Date range", () => {
		const out = formatSessionDumpText({
			messages: [
				{ role: "user", content: "corrupt stamp", timestamp: 1e20 },
				{ role: "user", content: "next message", timestamp: 2 },
			],
		});
		expectText(out, [
			"## User · invalid time 100000000000000000000\n\ncorrupt stamp",
			"## User · 1970-01-01T00:00:00.002Z\n\nnext message",
		]);
	});

	it.each([
		// System notices get a readable title and a fence longer than any nested one.
		["async-progress", NOTICE, ["## System Notice: Async Progress", FENCED_NOTICE], ["## async-progress"]],
		["plugin-message", ORDINARY, ["## plugin-message", ORDINARY], ["## System Notice:", "```xml"]],
	])("renders custom message %s", (customType, content, contains, excludes) => {
		const out = formatSessionDumpText({
			messages: [{ role: "custom", customType, content, display: true, attribution: "agent", timestamp: 1 }],
		});
		expectText(out, contains, excludes);
	});

	it("does not nest thinking blocks that already carry a literal <thinking> envelope, even split by a tool call (#2700)", () => {
		const out = formatSessionDumpText({
			messages: [
				assistant([
					{ type: "thinking", thinking: "<thinking>\nfirst\n</thinking>" },
					{ type: "toolCall", id: "c1", name: "read", arguments: { path: "f.ts" } },
					{ type: "thinking", thinking: "<thinking>\nsecond\n</thinking>" },
				]),
			],
		});
		expectText(out, ["<thinking>\nfirst\n</thinking>", "<thinking>\nsecond\n</thinking>"]);
		expect(out).not.toContain("<thinking>\n<thinking>");
	});
});

describe("formatSessionDumpText prompt stability", () => {
	it("renders the latest stability report after the configuration section", () => {
		const report = {
			requestIndex: 4,
			modelId: "gpt-5",
			providerId: "openai",
			appendOnly: true,
			totalBytes: 40_000,
			systemBytes: 10_000,
			toolsBytes: 5_000,
			messagesBytes: 25_000,
			stablePrefixBytes: 38_000,
			estimatedCacheHitRatio: 0.95,
			actualCacheHitRatio: 0.93,
			cacheReadTokens: 9_300,
			cacheWriteTokens: 200,
			firstDivergence: "appended" as const,
			systemChanged: false,
			toolsChanged: false,
			toolNamesAdded: [],
			toolNamesRemoved: [],
			messageCount: 12,
			messagesShrank: false,
			modelChanged: false,
			prefixRebuilt: false,
			cause: ["appended"],
			events: [],
		} satisfies PromptStabilityReport;

		const out = formatSessionDumpText({
			messages: [],
			systemPrompt: ["system"],
			model: HARMONY_MODEL,
			promptStability: report,
		});

		expect(out).toContain("## Prompt Stability (last request)");
		expect(out).toContain("Request #4 · model gpt-5 · append-only");
		expect(out).toContain("Stable prefix: 38000 bytes (95% estimated reuse)");
		expect(out).toContain("First divergence: appended · cause: appended");
		expect(out).toContain("Provider-reported cache: 9300 tokens read, 200 written (93% hit)");
	});

	it("omits the stability section when no request was recorded", () => {
		const out = formatSessionDumpText({ messages: [], systemPrompt: ["system"], model: HARMONY_MODEL });

		expect(out).not.toContain("## Prompt Stability");
	});
});
