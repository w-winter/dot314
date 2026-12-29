import { basename } from "node:path";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { resizeImage, type ExtensionAPI, type ExtensionContext, type SessionEntry, type Theme } from "@earendil-works/pi-coding-agent";
import {
	Container,
	Image,
	Spacer,
	Text,
	getCellDimensions,
	getImageDimensions as getTerminalImageDimensions,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { Check } from "typebox/value";

const QUEUE_STEER_ATTACHMENTS_EVENT = "pi-queue-steer:attachments:v1";
const QueueSteerAttachmentsEventSchema = Type.Object({
	version: Type.Literal(1),
	attach: Type.Function([Type.Array(Type.Unknown())], Type.Void()),
});

const SENT_PREVIEW_CUSTOM_TYPE = "screenshots-sent";
const SENT_PREVIEW_MAX_VISIBLE_COLLAPSED = 2;
const SENT_PREVIEW_MAX_VISIBLE_EXPANDED = 6;
const SENT_PREVIEW_MAX_WIDTH = 60;

interface SentScreenshot {
	index: number;
	name: string;
}

function userContent(entry: SessionEntry | undefined) {
	if (entry?.type !== "message" || entry.message.role !== "user") return;
	if (Array.isArray(entry.message.content)) return entry.message.content;
}

function imageIndices(content: readonly (ImageContent | TextContent)[]) {
	const indices = new Map<string, number[]>();
	for (const [index, part] of content.entries()) {
		if (part.type !== "image") continue;
		const matches = indices.get(part.data) ?? [];
		matches.push(index);
		indices.set(part.data, matches);
	}
	return indices;
}

function previewImage(image: ImageContent, theme: Theme) {
	const dimensions = getTerminalImageDimensions(image.data, image.mimeType);
	const naturalWidthCells = dimensions
		? Math.max(1, Math.ceil(dimensions.widthPx / Math.max(1, getCellDimensions().widthPx)))
		: SENT_PREVIEW_MAX_WIDTH;
	return new Image(
		image.data,
		image.mimeType,
		{ fallbackColor: (text: string) => theme.fg("customMessageText", text) },
		{ maxWidthCells: Math.min(SENT_PREVIEW_MAX_WIDTH, naturalWidthCells) },
	);
}

export function updateStagedWidget(ctx: ExtensionContext, count: number) {
	if (count > 0) {
		const label = count === 1 ? "screenshot" : "screenshots";
		ctx.ui.setWidget(
			"screenshots-staged",
			[`\uD83D\uDCF7 ${count} ${label} staged (Ctrl+1 to clear)`],
			{ placement: "belowEditor" }
		);
	} else {
		ctx.ui.setWidget("screenshots-staged", undefined);
	}
}

export function registerAttachments(pi: ExtensionAPI, stagedImages: Map<string, ImageContent>) {
	const screenshotNames = new WeakMap<ImageContent, string>();
	const submitted = new Map<ImageContent, string>();
	let activeContext: ExtensionContext | undefined;

	function takeStagedImages(ctx: ExtensionContext): ImageContent[] {
		const images = [...stagedImages.values()];
		for (const [path, image] of stagedImages) screenshotNames.set(image, basename(path));
		stagedImages.clear();
		updateStagedWidget(ctx, stagedImages.size);
		return images;
	}

	pi.on("session_start", (_event, ctx) => {
		activeContext = ctx;
	});

	const stopQueueSteerAttachments = pi.events.on(QUEUE_STEER_ATTACHMENTS_EVENT, (value) => {
		if (!Check(QueueSteerAttachmentsEventSchema, value) || stagedImages.size === 0 || !activeContext) return;
		value.attach(takeStagedImages(activeContext));
	});

	pi.on("session_shutdown", () => {
		stopQueueSteerAttachments();
		activeContext = undefined;
	});

	pi.on("input", (event, ctx) => {
		const attach = event.source === "interactive" && stagedImages.size > 0;
		const images = attach ? [...(event.images ?? []), ...takeStagedImages(ctx)] : event.images;
		// The queue passes the original image objects back through input in delivery order.
		for (const image of images ?? []) {
			const name = screenshotNames.get(image);
			if (name) submitted.set(image, name);
		}
		if (attach) return { action: "transform", text: event.text, images };
	});

	pi.on("agent_settled", () => submitted.clear());

	async function deliveredImageData(image: ImageContent, indices: ReadonlyMap<string, number[]>, ctx: ExtensionContext) {
		if (indices.has(image.data)) return image.data;
		if (pi.getSettings().images?.autoResize === false) return;
		const resized = await resizeImage(
			Buffer.from(image.data, "base64"), image.mimeType, ctx.model?.inputLimits?.images?.resize,
		);
		return resized?.data;
	}

	// Pi persists a user message after message_end. Append its preview before the next message or model request.
	async function appendSentPreview(ctx: ExtensionContext) {
		if (!submitted.size) return;
		const content = userContent(ctx.sessionManager.getLeafEntry());
		if (!content) return;

		const indices = imageIndices(content);
		if (!indices.size) return;

		const screenshots: SentScreenshot[] = [];
		for (const [image, name] of submitted) {
			const data = await deliveredImageData(image, indices, ctx);
			if (!data) continue;
			const matches = indices.get(data);
			if (!matches) continue;
			submitted.delete(image);
			screenshots.push({ index: matches[0], name });
			matches.shift();
			if (!matches.length) indices.delete(data);
			if (!indices.size) break;
		}
		if (screenshots.length) pi.appendEntry(SENT_PREVIEW_CUSTOM_TYPE, screenshots);
	}

	pi.on("message_start", (_event, ctx) => appendSentPreview(ctx));

	pi.on("context", async (event, ctx) => {
		await appendSentPreview(ctx);
		return {
			messages: event.messages.filter(
				(message) => !(message.role === "custom" && message.customType === SENT_PREVIEW_CUSTOM_TYPE),
			),
		};
	});

	pi.registerEntryRenderer<SentScreenshot[]>(SENT_PREVIEW_CUSTOM_TYPE, (entry, options, theme) => {
		if (!entry.data || !entry.parentId) return;
		const content = userContent(activeContext?.sessionManager.getEntry(entry.parentId));
		if (!content) return;
		const visibleLimit = options.expanded ? SENT_PREVIEW_MAX_VISIBLE_EXPANDED : SENT_PREVIEW_MAX_VISIBLE_COLLAPSED;
		const visible = entry.data.slice(0, visibleLimit);
		const hiddenCount = entry.data.length - visible.length;
		const showImages = pi.getSettings().terminal?.showImages !== false;
		const container = new Container();

		for (const [index, screenshot] of visible.entries()) {
			const image = content.at(screenshot.index);
			if (index > 0) container.addChild(new Spacer(1));
			if (showImages && image?.type === "image") {
				container.addChild(previewImage(image, theme));
			} else {
				container.addChild(new Text(theme.fg("dim", screenshot.name), 0, 0));
			}
		}

		if (hiddenCount > 0) {
			container.addChild(new Spacer(1));
			container.addChild(
				new Text(theme.fg("dim", `+${hiddenCount} more screenshot${hiddenCount === 1 ? "" : "s"}`), 0, 0),
			);
		}

		return container;
	});
}
