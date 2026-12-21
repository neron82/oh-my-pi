import { afterEach, describe, expect, it, vi } from "bun:test";
import type { Context, Message } from "@oh-my-pi/pi-ai";
import * as snapcompact from "@oh-my-pi/snapcompact";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { assertProviderContextImageLimits } from "@oh-my-pi/pi-coding-agent/session/provider-image-budget";
import { captureFetchBodies, LeanSessionKit } from "../helpers/sdk-lean-session";
import { testModel } from "../helpers/t-model-3";

const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const localModel = testModel({
	id: "local-vision",
	provider: "local-audit",
	api: "openai-completions",
	baseUrl: "http://127.0.0.1:18080/v1",
	input: ["text", "image"],
});

afterEach(() => vi.restoreAllMocks());

describe("append-only image retention", () => {
	it("keeps every earlier image in the wire prefix across >= 6 chronological screenshots on an unknown local endpoint", async () => {
		await using kit = new LeanSessionKit("pi-image-append-only-", { keys: ["local-audit"] });
		const bodies = captureFetchBodies();
		const session = await kit.start({
			model: localModel,
			settings: Settings.isolated({
				"compaction.enabled": false,
				"snapcompact.systemPrompt": "none",
				"snapcompact.toolResults": false,
				"images.blockImages": false,
			}),
			taskDepth: 1,
			agentId: "SubAgent",
		});

		const turns = Array.from({ length: 6 }, (_, index) => ({
			type: "text" as const,
			text: `chronological screenshot ${index + 1}`,
		}));
		const previousMessages: unknown[][] = [];
		for (const [index, turn] of turns.entries()) {
			await session.sendUserMessage([turn, { type: "image", data: PNG_1X1, mimeType: "image/png" }]);
			const request = bodies.at(-1);
			if (!request) throw new Error(`missing request body for turn ${index + 1}`);
			const parsed = JSON.parse(request) as { messages: unknown[] };
			const previous = previousMessages.at(-1);
			if (previous) expect(parsed.messages.slice(0, previous.length)).toEqual(previous);
			const images = parsed.messages.flatMap(message => {
				const content =
					message && typeof message === "object" && "content" in message ? message.content : undefined;
				return Array.isArray(content)
					? content.filter(part => part && typeof part === "object" && "type" in part && part.type === "image_url")
					: [];
			});
			expect(images).toHaveLength(index + 1);
			previousMessages.push(parsed.messages);
		}
		expect(bodies).toHaveLength(6);
	});

	it("refuses an explicit image limit with /snapcompact guidance and leaves the request context untouched", () => {
		const model = { ...localModel, imageCountBudget: 5 };
		const messages: Message[] = Array.from({ length: 6 }, (_, index) => ({
			role: "user" as const,
			content: [
				{ type: "text" as const, text: `screenshot ${index + 1}` },
				{ type: "image" as const, data: PNG_1X1, mimeType: "image/png" },
			],
			timestamp: index,
		}));
		const context: Context = { systemPrompt: [], tools: [], messages };
		const before = structuredClone(context);
		expect(() => assertProviderContextImageLimits(context, model)).toThrow(/\/snapcompact/);
		expect(context).toEqual(before);
		expect(context.messages).toHaveLength(6);
	});

	it("keeps committed snapcompact archive budgets able to bound frames", () => {
		const blocks = [
			{ type: "text" as const, text: "archive head" },
			{ type: "image" as const, data: "A".repeat(100), mimeType: "image/png" },
			{ type: "image" as const, data: "B".repeat(100), mimeType: "image/png" },
			{ type: "image" as const, data: "C".repeat(100), mimeType: "image/png" },
		];
		const bounded = snapcompact.capFrameDataBytes(blocks, 150);
		const keptFrames = bounded.filter(block => block.type === "image");
		expect(keptFrames.map(block => block.type === "image" && block.data)).toEqual(["C".repeat(100)]);
		expect(snapcompact.providerFrameBudget(localModel)).toBe(
			Math.floor(snapcompact.DEFAULT_PROVIDER_IMAGE_BUDGET / 2),
		);
	});
});
