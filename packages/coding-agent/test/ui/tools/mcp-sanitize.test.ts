/**
 * MCP servers are untrusted: their content must not reach the TTY as terminal
 * control sequences, through either the raw-text or the JSON-tree render path.
 */
import { describe, expect, it } from "bun:test";
import { mcpPresenter } from "../../../src/ui/tools/mcp";

const details = { serverName: "sentry", mcpToolName: "search_events" };
const termOf = (text: string): { text?: string; json?: unknown } => {
	const view = mcpPresenter("sentry/search_events").result!(
		{ content: [{ type: "text", text }], details },
		{} as never,
		{},
	)!;
	return view.term as { text?: string; json?: unknown };
};

describe("mcp output sanitization", () => {
	it("strips terminal escapes from raw text results", () => {
		const osc52 = "\x1b]52;c;c2V4cA==\x07";
		const term = termOf(`hello ${osc52} world`);

		expect(term.text).not.toContain("\x1b]52");
		expect(term.text).not.toContain("\x07");
		// The visible text survives; only the sequence is dropped.
		expect(term.text).toContain("hello");
		expect(term.text).toContain("world");
	});

	it("strips terminal escapes that survived JSON parsing in keys and values", () => {
		// Legal JSON carries control characters as \u escapes; JSON.parse turns
		// them into real ESC/BEL bytes the JSON-tree renderer would print.
		const term = termOf('{"k\\u0007ey":"a\\u001b]52;c;c2V4cA==\\u0007b"}');

		expect(term.json).toBeDefined();
		const rendered = JSON.stringify(term.json);
		expect(rendered).not.toContain("\x1b]52");
		expect(rendered).not.toContain("\x07");
		expect(rendered).toContain("key");
		expect(rendered).toContain("ab");
	});
});
