import { describe, expect, it } from "bun:test";
import type {
	Api,
	AssistantMessage,
	Context,
	ImageContent,
	Message,
	Model,
	ModelSpec,
	TextContent,
	ToolResultMessage,
	UserMessage,
} from "@oh-my-pi/pi-ai";
import { emptyUsage } from "@oh-my-pi/pi-ai/images/shared";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { toModelSpec } from "@oh-my-pi/pi-catalog/provider-models/bundled-references";
import {
	assertProviderContextImageLimits,
	providerImageHardLimit,
} from "@oh-my-pi/pi-coding-agent/session/provider-image-budget";

const SPEC_BASE = {
	reasoning: true,
	input: ["text", "image"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	maxTokens: 64_000,
} satisfies Partial<ModelSpec>;
const testModel = <TApi extends Api>(api: TApi, provider: string, id: string, baseUrl: string, contextWindow: number) =>
	buildModel<TApi>({ ...SPEC_BASE, id, name: id, api, provider, baseUrl, contextWindow });

const rebase = (model: Model, baseUrl: string) => buildModel({ ...toModelSpec(model), baseUrl });
const UNKNOWN_LOCAL_MODEL = testModel(
	"openai-completions",
	"local-audit",
	"vision-local",
	"http://127.0.0.1:11434/v1",
	128_000,
);
const UMANS_MODEL = testModel("anthropic-messages", "umans", "umans-glm-5.2", "https://api.code.umans.ai", 128_000);
const OPENAI_RESPONSES_MODEL = testModel("openai-responses", "openai", "gpt-5.2", "https://api.openai.com/v1", 400_000);
const ANTHROPIC_MODEL = testModel(
	"anthropic-messages",
	"anthropic",
	"claude-test",
	"https://api.anthropic.com",
	1_000_000,
);
const ANTHROPIC_PROXY_MODEL = rebase(ANTHROPIC_MODEL, "https://anthropic-proxy.example.com");
const CODEX_MODEL = getBundledModel("openai-codex", "gpt-6.1-sol");
const DEEPSEEK_MODEL = getBundledModel("deepseek", "deepseek-flash");

const seq = <T>(length: number, f: (index: number) => T): T[] => Array.from({ length }, (_, index) => f(index));
const image = (data: string): ImageContent => ({ type: "image", data, mimeType: "image/png" });
const text = (value: string): TextContent => ({ type: "text", text: value });
const ctx = (messages: Message[], extra: Partial<Context> = {}): Context => ({
	systemPrompt: [],
	tools: [],
	messages,
	...extra,
});
const user = (content: UserMessage["content"], timestamp = 0): UserMessage => ({ role: "user", content, timestamp });
const toolResult = (
	index: number,
	content: ToolResultMessage["content"],
	extra: Partial<ToolResultMessage> = {},
): ToolResultMessage => ({
	role: "toolResult",
	toolCallId: `call-${index}`,
	toolName: "screenshot",
	content,
	isError: false,
	timestamp: index,
	...extra,
});
const assistant = (content: AssistantMessage["content"], extra: Partial<AssistantMessage> = {}): AssistantMessage => ({
	role: "assistant",
	content,
	api: "anthropic-messages",
	provider: "anthropic",
	model: "claude-haiku-4-5",
	usage: emptyUsage(),
	stopReason: "stop",
	timestamp: 1,
	...extra,
});
const imageData = (context: Context): string[] => {
	const out: string[] = [];
	for (const message of context.messages) {
		if (!Array.isArray(message.content)) continue;
		for (const part of message.content) {
			if (part?.type === "image" && "data" in part) out.push(part.data);
		}
	}
	return out;
};

describe("provider context image hard limits", () => {
	it("does not treat the unknown-provider fallback as a hard cap and preserves chronological images", () => {
		expect(providerImageHardLimit(UNKNOWN_LOCAL_MODEL)).toBeUndefined();
		const context = ctx(seq(8, i => user([text(`shot-${i}`), image(`image-${i}`)], i)));
		const before = structuredClone(context);
		expect(() => assertProviderContextImageLimits(context, UNKNOWN_LOCAL_MODEL)).not.toThrow();
		expect(context).toEqual(before);
		expect(imageData(context)).toEqual(seq(8, i => `image-${i}`));
	});

	it("refuses an explicit image count limit without removing or rewriting images", () => {
		const model = { ...UNKNOWN_LOCAL_MODEL, imageCountBudget: 5 };
		const context = ctx(seq(6, i => user([text(`shot-${i}`), image(`image-${i}`)], i)));
		const before = structuredClone(context);
		const references = context.messages.slice();
		expect(() => assertProviderContextImageLimits(context, model)).toThrow(/\b6\b.*\b5\b.*\/snapcompact/s);
		expect(context).toEqual(before);
		expect(context.messages).toEqual(references);
		expect(imageData(context)).toEqual(seq(6, i => `image-${i}`));
	});

	it.each([
		["an explicit custom-model budget", { ...UNKNOWN_LOCAL_MODEL, imageCountBudget: 5 }, 5],
		["umans catalog budget", UMANS_MODEL, 10],
		["the official Anthropic API", ANTHROPIC_MODEL, 600],
		["an Anthropic proxy", ANTHROPIC_PROXY_MODEL, 90],
		["the official Codex backend", CODEX_MODEL, 2000],
		["a Codex proxy", rebase(CODEX_MODEL, "https://codex-proxy.example/backend-api"), 200],
		["the official DeepSeek API", DEEPSEEK_MODEL, 600],
	] as const)("enforces the real hard count limit for %s", (_label, model, budget) => {
		expect(providerImageHardLimit(model)).toBe(budget);
		const atCap = ctx(seq(budget, i => user([image(`image-${i}`)], i)));
		expect(() => assertProviderContextImageLimits(atCap, model)).not.toThrow();
		const over = ctx(seq(budget + 1, i => user([image(`image-${i}`)], i)));
		const before = structuredClone(over);
		expect(() => assertProviderContextImageLimits(over, model)).toThrow(/\/snapcompact/);
		expect(over).toEqual(before);
		expect(imageData(over)).toHaveLength(budget + 1);
	});

	it("charges only input images against the hard count, not assistant outputs", () => {
		const generated = seq(202, i => image(`generated-${i}`));
		const context = ctx([
			user([text("draw 202 of them"), image("user-image")]),
			assistant([text("here they are"), ...generated], {
				api: "openai-responses",
				provider: "openai",
				model: "gpt-5.2",
			}),
			toolResult(2, [image("tool-image")]),
		]);
		expect(() => assertProviderContextImageLimits(context, OPENAI_RESPONSES_MODEL)).not.toThrow();
	});

	it("refuses an over-limit official inline-image payload without mutating the context", () => {
		const fiftyMegabytes = "A".repeat(50_000_000);
		const context = ctx(seq(3, i => user([text(`image-${i}`), image(fiftyMegabytes)], i)));
		const before = structuredClone(context);
		expect(() => assertProviderContextImageLimits(context, ANTHROPIC_MODEL)).toThrow(/\/snapcompact/);
		expect(context).toEqual(before);
		expect(imageData(context)).toHaveLength(3);
	});

	it("does not apply official byte limits to a rerouted endpoint and leaves its history alone", () => {
		const fiftyMegabytes = "A".repeat(50_000_000);
		const context = ctx(seq(3, i => user([text(`image-${i}`), image(fiftyMegabytes)], i)));
		const before = structuredClone(context);
		expect(() => assertProviderContextImageLimits(context, ANTHROPIC_PROXY_MODEL)).not.toThrow();
		expect(context).toEqual(before);
	});

	it("leaves an over-limit text-only model untouched to its existing route handling", () => {
		const textOnly = { ...UNKNOWN_LOCAL_MODEL, input: ["text"] as ("text" | "image")[] };
		const context = ctx(seq(20, i => user([image(`image-${i}`)], i)));
		const before = structuredClone(context);
		expect(providerImageHardLimit(textOnly)).toBeUndefined();
		expect(() => assertProviderContextImageLimits(context, textOnly)).not.toThrow();
		expect(context).toEqual(before);
	});
});
