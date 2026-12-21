/**
 * Classify local backend failures for an image-specific diagnostic only.
 * A 5xx while images were attached is not proof that the backend lacks vision;
 * neither the session model's capabilities nor the request prefix should change.
 */

import type { AssistantMessage, Model } from "@oh-my-pi/pi-ai";
import * as AIError from "@oh-my-pi/pi-ai/error";
import { isLocalServingBackend } from "@oh-my-pi/pi-catalog/compat/resolve";

/** Server-side failure floor: 4xx is a request verdict, not a mid-decode death. */
const SERVER_ERROR_STATUS = 500;

/**
 * Whether `message` is a local backend failing a turn that carried images, for
 * a model that still claims image input. Callers pair this with a check that
 * the context actually carries images — this predicate only owns the failure's
 * attribution to the backend.
 *
 * Context overflow is excluded: it is compaction's remedy, and a local engine
 * can report it with a 5xx that has nothing to do with the prompt's images.
 */
export function isImageInputRejection(model: Model | undefined, message: AssistantMessage): boolean {
	if (!model || !model.input.includes("image")) return false;
	if (message.stopReason !== "error") return false;
	const status = message.errorStatus;
	if (status === undefined || status < SERVER_ERROR_STATUS) return false;
	if (AIError.is(message.errorId, AIError.Flag.ContextOverflow)) return false;
	return isLocalServingBackend({ provider: model.provider, baseUrl: model.baseUrl });
}
