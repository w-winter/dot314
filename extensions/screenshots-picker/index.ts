/**
 * Screenshots Extension
 *
 * Shows recent screenshots in a panel for quick selection and attachment.
 * Works on macOS and Linux. Much faster than dragging files - just select and stage!
 *
 * Features:
 * - Shows all recent screenshots with scrollable list
 * - Multiple source directories with tabs (Ctrl+T to cycle)
 * - Supports glob patterns for flexible file matching
 * - Displays relative timestamps (e.g., "2 minutes ago")
 * - Shows thumbnail preview of selected screenshot
 * - Press 'o' to open in default image viewer
 * - Stage multiple screenshots with s/space (checkmark indicator)
 * - Shows widget indicator when screenshots are staged
 * - Type your message after staging, images attach on send
 *
 * Usage:
 *   /ss              - Show screenshot selector (stages images)
 *   /ss-clear        - Clear staged screenshots
 *   Ctrl+`           - Quick access shortcut
 *   Ctrl+1           - Clear all staged screenshots
 *
 * Keys:
 *   Up/Down          - Navigate screenshots
 *   Ctrl+T           - Cycle through source tabs
 *   z                - Toggle zoomed inspector mode
 *   +/-              - Zoom in/out in inspector mode
 *   Arrow keys       - Pan image in inspector mode (or navigate if not zoomed)
 *   [ / ]            - Previous/next screenshot in inspector mode
 *   0                - Reset inspector zoom + pan
 *   s / space        - Stage/unstage current screenshot
 *   x                - Clear all staged screenshots
 *   o                - Open in default viewer
 *   d                - Delete screenshot from disk
 *   enter            - Close selector
 *   esc              - Cancel
 *
 * Workflow:
 *   1. Press Ctrl+` or /ss to open selector
 *   2. Use Ctrl+T to switch between source tabs (if multiple configured)
 *   3. Navigate with Up/Down, press s/space to stage screenshots (checkmark appears)
 *   4. Press Enter to close selector
 *   5. Type your message in the prompt
 *   6. Press Enter to send - staged images are automatically attached
 *
 * Configuration (in ~/.pi/agent/settings.json):
 *   {
 *     "pi-screenshots": {
 *       "sources": [
 *         "~/Pictures/Screenshots",
 *         "/path/to/images/*.png"
 *       ]
 *     }
 *   }
 *
 *   Sources can be:
 *   - Plain directories: scans for screenshot-named PNGs
 *   - Glob patterns: matches any file matching the pattern
 *
 *   Environment variable PI_SCREENSHOTS_DIR is also supported as fallback.
 *
 * Default screenshot locations (when no config):
 *   macOS: reads from screencapture preferences, falls back to ~/Desktop
 *   Linux: ~/Pictures/Screenshots, ~/Pictures, ~/Screenshots, or ~/Desktop
 *
 * Remote Development:
 *   For remote development via SSH, use external sync tools:
 *   - SSHFS: Mount remote folder locally (simplest)
 *   - Syncthing: Continuous file sync (most robust)
 *   See README for details.
 */

import { unlinkSync } from "node:fs";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Image, Key, deleteKittyImage, getCapabilities, matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import {
	createThumbnails,
	encodeKittyWithCrop,
	expandPath,
	formatRelativeTime,
	formatSize,
	getDefaultScreenshotDir,
	getSourceTabs,
	loadConfig,
	loadImageBase64,
	openFile,
	type ScreenshotInfo,
} from "./screenshots.ts";
import { registerAttachments, updateStagedWidget } from "./attachments.ts";

export default function screenshotsExtension(pi: ExtensionAPI) {
	const config = loadConfig();
	const stagedImages = new Map<string, ImageContent>();
	registerAttachments(pi, stagedImages);

	async function openPicker(ctx: ExtensionContext) {
		await showScreenshotSelector(ctx);
		updateStagedWidget(ctx, stagedImages.size);
	}

	function clearStaged(ctx: ExtensionContext) {
		const count = stagedImages.size;
		stagedImages.clear();
		updateStagedWidget(ctx, stagedImages.size);
		if (count > 0) {
			ctx.ui.notify(`Cleared ${count} staged screenshot${count === 1 ? "" : "s"}`, "info");
		}
	}

	const description = "Show recent screenshots for quick attachment";
	pi.registerCommand("ss", { description, handler: async (_args, ctx) => openPicker(ctx) });
	pi.registerShortcut(Key.ctrl("`"), { description, handler: openPicker });
	pi.registerCommand("ss-clear", {
		description: "Clear staged screenshots",
		handler: async (_args, ctx) => {
			if (!stagedImages.size) ctx.ui.notify("No staged screenshots to clear", "info");
			clearStaged(ctx);
		},
	});
	pi.registerShortcut(Key.ctrl("1"), {
		description: "Clear staged screenshots",
		handler: async (ctx) => clearStaged(ctx),
	});

	async function showScreenshotSelector(ctx: ExtensionContext): Promise<void> {
		const tabs = getSourceTabs(config).filter((tab) => tab.screenshots.length > 0);
		if (tabs.length === 0) {
			const sources = config.sources?.join(", ") || getDefaultScreenshotDir();
			ctx.ui.notify(`No screenshots found in: ${sources}`, "warning");
			return;
		}

		// Detect SSH session - inline images don't work over SSH
		const isSSH = !!(process.env.SSH_CONNECTION || process.env.SSH_CLIENT);

		let clearedStagedCount = 0;
		let requestPreviewRender: (() => void) | null = null;
		const { loadThumbnail, isThumbnailLoading, getScreenshotDimensions, forgetThumbnail } =
			createThumbnails(() => requestPreviewRender?.());

		let result: string[] | null;
		try {
			result = await ctx.ui.custom<string[] | null>((tui, theme, _kb, done) => {
				requestPreviewRender = () => tui.requestRender();

			let activeTab = 0;
			let cursor = 0;
			let scrollOffset = 0;
			const LIST_WIDTH = 45;
			const LIST_VISIBLE_ITEMS = 10;
			const PREVIEW_LINES = 14;
			const PREVIEW_WIDTH_CAP = 70;
			const ZOOM_PREVIEW_MIN_LINES = 18;
			const ZOOM_PREVIEW_MAX_LINES = 28;
			const ZOOM_PREVIEW_WIDTH_CAP = 120;
			const ZOOM_LEVEL_MIN = 1;
			const ZOOM_LEVEL_MAX = 6;
			const ZOOM_LEVEL_STEP = 0.25;
			const ZOOM_PAN_STEP_RATIO = 0.12;
			const KITTY_IMAGE_ID = 9000;
			const terminalCapabilities = getCapabilities();
			const supportsKittyInspector = terminalCapabilities.images === "kitty";

			let previewZoom = false;
			let zoomLevel = 1;
			let panX = 0;
			let panY = 0;
			let lastRenderWidth = process.stdout.columns || 120;

			// Track double-n for nuke
			let nukeWarning = false;

			const imageTheme = {
				fallbackColor: (s: string) => theme.fg("dim", s),
			};

			// Get current tab's screenshots
			function getCurrentScreenshots(): ScreenshotInfo[] {
				return tabs[activeTab]?.screenshots || [];
			}

			function warmThumbnailsAroundCursor(distance = 5): void {
				const screenshots = getCurrentScreenshots();
				if (screenshots.length === 0) {
					return;
				}

				const start = Math.max(0, cursor - distance);
				const end = Math.min(screenshots.length - 1, cursor + distance);

				for (let i = start; i <= end; i++) {
					const screenshot = screenshots[i];
					if (!screenshot) continue;
					loadThumbnail(screenshot);
				}
			}

			function clamp(value: number, min: number, max: number): number {
				if (value < min) return min;
				if (value > max) return max;
				return value;
			}

			function resetZoomViewport(): void {
				zoomLevel = 1;
				panX = 0;
				panY = 0;
			}

			function moveCursor(delta: number): boolean {
				const screenshots = getCurrentScreenshots();
				if (screenshots.length === 0) {
					return false;
				}

				const nextCursor = clamp(cursor + delta, 0, screenshots.length - 1);
				if (nextCursor === cursor) {
					return false;
				}

				cursor = nextCursor;
				if (cursor < scrollOffset) {
					scrollOffset = cursor;
				}
				if (cursor >= scrollOffset + LIST_VISIBLE_ITEMS) {
					scrollOffset = cursor - LIST_VISIBLE_ITEMS + 1;
				}

				resetZoomViewport();
				return true;
			}

			function toggleStageScreenshot(screenshot: ScreenshotInfo): void {
				if (stagedImages.delete(screenshot.path)) return;
				try {
					stagedImages.set(screenshot.path, { type: "image", ...loadImageBase64(screenshot.path) });
				} catch {
					ctx.ui.notify("Could not stage " + screenshot.name, "error");
				}
			}

			// Typical terminal cell dimensions (pixels)
			const CELL_WIDTH_PX = 9;
			const CELL_HEIGHT_PX = 18;

			// Calculate max width cells so that image height fits in maxRows
			function calculateConstrainedWidth(
				dims: { width: number; height: number },
				maxRows: number,
				maxWidthCells: number
			): number {
				const safeMaxWidthCells = Math.max(1, maxWidthCells);
				const scaledWidthPx = safeMaxWidthCells * CELL_WIDTH_PX;
				const scale = scaledWidthPx / dims.width;
				const scaledHeightPx = dims.height * scale;
				const rows = Math.ceil(scaledHeightPx / CELL_HEIGHT_PX);

				if (rows <= maxRows) {
					return safeMaxWidthCells;
				}

				const targetHeightPx = maxRows * CELL_HEIGHT_PX;
				const targetScale = targetHeightPx / dims.height;
				const targetWidthPx = dims.width * targetScale;
				return Math.max(1, Math.min(safeMaxWidthCells, Math.floor(targetWidthPx / CELL_WIDTH_PX)));
			}

			function getZoomPreviewLines(): number {
				const terminalRows = process.stdout.rows || 40;
				const availableRows = Math.max(PREVIEW_LINES, terminalRows - 14);
				return Math.max(ZOOM_PREVIEW_MIN_LINES, Math.min(ZOOM_PREVIEW_MAX_LINES, availableRows));
			}

			function getMaxPreviewWidthCells(width: number, isZoomMode: boolean): number {
				const listWidth = isZoomMode ? 0 : LIST_WIDTH;
				const previewWidthCap = isZoomMode ? ZOOM_PREVIEW_WIDTH_CAP : PREVIEW_WIDTH_CAP;
				return Math.max(1, Math.min(previewWidthCap, width - listWidth - (isZoomMode ? 2 : 3)));
			}

			function padToWidth(str: string, targetWidth: number): string {
				const currentWidth = visibleWidth(str);
				if (currentWidth >= targetWidth) return str;
				return str + " ".repeat(targetWidth - currentWidth);
			}

			interface ZoomViewportGeometry {
				cropX: number;
				cropY: number;
				cropWidth: number;
				cropHeight: number;
				maxPanX: number;
				maxPanY: number;
				renderWidthCells: number;
				renderRows: number;
			}

			function getZoomViewportGeometry(
				screenshot: ScreenshotInfo,
				maxPreviewWidthCells: number,
				previewLines: number
			): ZoomViewportGeometry | null {
				const dims = getScreenshotDimensions(screenshot);
				if (!dims) {
					return null;
				}

				const viewportWidthPx = Math.max(1, maxPreviewWidthCells * CELL_WIDTH_PX);
				const viewportHeightPx = Math.max(1, previewLines * CELL_HEIGHT_PX);
				const fitScale = Math.min(viewportWidthPx / dims.width, viewportHeightPx / dims.height);
				const safeFitScale = fitScale > 0 && Number.isFinite(fitScale) ? fitScale : 1;
				const scale = safeFitScale * zoomLevel;

				const cropWidth = Math.max(1, Math.min(dims.width, Math.floor(viewportWidthPx / scale)));
				const cropHeight = Math.max(1, Math.min(dims.height, Math.floor(viewportHeightPx / scale)));
				const maxPanX = Math.max(0, dims.width - cropWidth);
				const maxPanY = Math.max(0, dims.height - cropHeight);

				panX = clamp(panX, 0, maxPanX);
				panY = clamp(panY, 0, maxPanY);

				const renderWidthPx = cropWidth * scale;
				const renderHeightPx = cropHeight * scale;
				const renderWidthCells = Math.max(1, Math.min(maxPreviewWidthCells, Math.floor(renderWidthPx / CELL_WIDTH_PX)));
				const renderRows = Math.max(1, Math.min(previewLines, Math.ceil(renderHeightPx / CELL_HEIGHT_PX)));

				return {
					cropX: Math.round(panX),
					cropY: Math.round(panY),
					cropWidth,
					cropHeight,
					maxPanX,
					maxPanY,
					renderWidthCells,
					renderRows,
				};
			}

			function panViewport(horizontal: number, vertical: number): boolean {
				if (!previewZoom || !supportsKittyInspector) {
					return false;
				}

				const screenshots = getCurrentScreenshots();
				const currentScreenshot = screenshots[cursor];
				if (!currentScreenshot) {
					return false;
				}

				const previewLines = getZoomPreviewLines();
				const maxPreviewWidthCells = getMaxPreviewWidthCells(lastRenderWidth, true);
				const geometry = getZoomViewportGeometry(currentScreenshot, maxPreviewWidthCells, previewLines);
				if (!geometry) {
					return false;
				}

				const stepX = Math.max(12, Math.floor(geometry.cropWidth * ZOOM_PAN_STEP_RATIO));
				const stepY = Math.max(12, Math.floor(geometry.cropHeight * ZOOM_PAN_STEP_RATIO));

				const nextPanX = clamp(panX + horizontal * stepX, 0, geometry.maxPanX);
				const nextPanY = clamp(panY + vertical * stepY, 0, geometry.maxPanY);

				if (nextPanX === panX && nextPanY === panY) {
					return false;
				}

				panX = nextPanX;
				panY = nextPanY;
				return true;
			}

			function setZoomLevel(nextZoomLevel: number): boolean {
				const clampedZoom = clamp(nextZoomLevel, ZOOM_LEVEL_MIN, ZOOM_LEVEL_MAX);
				if (clampedZoom === zoomLevel) {
					return false;
				}

				zoomLevel = clampedZoom;
				const currentScreenshot = getCurrentScreenshots()[cursor];
				if (!currentScreenshot) {
					panX = 0;
					panY = 0;
					return true;
				}

				const previewLines = getZoomPreviewLines();
				const maxPreviewWidthCells = getMaxPreviewWidthCells(lastRenderWidth, true);
				const geometry = getZoomViewportGeometry(currentScreenshot, maxPreviewWidthCells, previewLines);
				if (!geometry) {
					panX = 0;
					panY = 0;
				}

				return true;
			}

			let lastRenderedPath = "";
			let lastRenderedFrameKey = "";

			function renderThumbnail(
				screenshot: ScreenshotInfo,
				maxPreviewWidthCells: number,
				previewLines: number
			): string[] {
				const name = screenshot.name.slice(-20);
				const thumb = loadThumbnail(screenshot);
				const frameKey = `${screenshot.path}:${maxPreviewWidthCells}:${previewLines}`;

				// Delete previous image when switching to a different screenshot.
				// Inspector mode has its own renderer that deletes every frame.
				let deleteCmd = "";
				if (lastRenderedFrameKey && lastRenderedFrameKey !== frameKey) {
					deleteCmd = deleteKittyImage(KITTY_IMAGE_ID);
				}
				lastRenderedPath = screenshot.path;
				lastRenderedFrameKey = frameKey;

				if (!thumb) {
					const lines: string[] = [];
					const loading = isThumbnailLoading(screenshot.path);
					lines.push(deleteCmd + theme.fg("dim", loading ? `  [Loading preview: ${name}]` : `  [No preview: ${name}]`));
					for (let i = 1; i < previewLines; i++) lines.push("");
					return lines;
				}

				try {
					// Get dimensions and calculate constrained width so height fits
					const dims = getScreenshotDimensions(screenshot);
					const maxWidth = dims
						? calculateConstrainedWidth(dims, previewLines, maxPreviewWidthCells)
						: Math.max(1, maxPreviewWidthCells);

					const img = new Image(thumb.data, thumb.mimeType, imageTheme, {
						maxWidthCells: maxWidth,
						imageId: KITTY_IMAGE_ID,
					});
					const rendered = img.render(maxWidth + 2);

					// Check if this is a text fallback (no image support)
					const firstLine = rendered[0] || "";
					if (firstLine.includes("[Image:") || firstLine.includes("[image/")) {
						// Terminal doesn't support inline images - show helpful message
						const lines: string[] = [];
						const sizeInfo = dims ? `${dims.width}x${dims.height}` : "";
						lines.push(deleteCmd + theme.fg("dim", `  ${name} ${sizeInfo}`));
						lines.push("");
						if (isSSH) {
							lines.push(theme.fg("dim", "  Add to remote ~/.bashrc or ~/.zshrc:"));
							lines.push(theme.fg("dim", "  export TERM_PROGRAM=ghostty|kitty|WezTerm|iTerm.app"));
						} else {
							lines.push(theme.fg("dim", "  Thumbnails require Kitty, iTerm2,"));
							lines.push(theme.fg("dim", "  WezTerm, or Ghostty terminal"));
						}
						for (let i = lines.length; i < previewLines; i++) lines.push("");
						return lines;
					}

					// Image component returns (rows-1) empty lines, then cursor-up + image on last line.
					const lines: string[] = [];
					for (let i = 0; i < previewLines; i++) {
						const line = rendered[i] || "";
						lines.push(i === 0 ? deleteCmd + line : line);
					}
					return lines;
				} catch {
					const lines: string[] = [];
					lines.push(deleteCmd + theme.fg("error", `  [Error: ${name}]`));
					for (let i = 1; i < previewLines; i++) lines.push("");
					return lines;
				}
			}

			function renderZoomInspectorThumbnail(
				screenshot: ScreenshotInfo,
				maxPreviewWidthCells: number,
				previewLines: number
			): { lines: string[]; geometry: ZoomViewportGeometry | null } {
				if (!supportsKittyInspector) {
					const zoomedWidth = Math.max(1, Math.min(ZOOM_PREVIEW_WIDTH_CAP, Math.floor(maxPreviewWidthCells * zoomLevel)));
					return {
						lines: renderThumbnail(screenshot, zoomedWidth, previewLines),
						geometry: null,
					};
				}

				const thumb = loadThumbnail(screenshot);
				const name = screenshot.name.slice(-20);

				let deleteCmd = "";
				// In inspector mode, delete the previous Kitty image on every render.
				// Otherwise zoom/pan updates of the same screenshot can stack images.
				if (lastRenderedPath) {
					deleteCmd = deleteKittyImage(KITTY_IMAGE_ID);
				}
				lastRenderedPath = screenshot.path;
				lastRenderedFrameKey = `${screenshot.path}:${maxPreviewWidthCells}:${previewLines}:zoom`;

				if (!thumb) {
					const lines: string[] = [];
					const loading = isThumbnailLoading(screenshot.path);
					lines.push(deleteCmd + theme.fg("dim", loading ? `  [Loading preview: ${name}]` : `  [No preview: ${name}]`));
					for (let i = 1; i < previewLines; i++) lines.push("");
					return { lines, geometry: null };
				}

				const geometry = getZoomViewportGeometry(screenshot, maxPreviewWidthCells, previewLines);
				if (!geometry) {
					const lines: string[] = [];
					lines.push(deleteCmd + theme.fg("dim", `  [No inspect preview: ${name}]`));
					for (let i = 1; i < previewLines; i++) lines.push("");
					return { lines, geometry: null };
				}

				try {
					const sequence = encodeKittyWithCrop(thumb.data, {
						columns: geometry.renderWidthCells,
						rows: geometry.renderRows,
						imageId: KITTY_IMAGE_ID,
						cropX: geometry.cropX,
						cropY: geometry.cropY,
						cropWidth: geometry.cropWidth,
						cropHeight: geometry.cropHeight,
					});

					const lines: string[] = [];
					const moveUp = geometry.renderRows > 1 ? `\x1b[${geometry.renderRows - 1}A` : "";
					for (let i = 0; i < geometry.renderRows - 1; i++) {
						lines.push("");
					}
					lines.push(deleteCmd + moveUp + sequence);
					for (let i = geometry.renderRows; i < previewLines; i++) {
						lines.push("");
					}

					return { lines, geometry };
				} catch {
					const lines: string[] = [];
					lines.push(deleteCmd + theme.fg("error", `  [Inspect error: ${name}]`));
					for (let i = 1; i < previewLines; i++) lines.push("");
					return { lines, geometry: null };
				}
			}

			return {
				render(width: number) {
					lastRenderWidth = width;
					const lines: string[] = [];
					const border = theme.fg("accent", "\u2500".repeat(width));
					const screenshots = getCurrentScreenshots();
					warmThumbnailsAroundCursor();
					const previewLines = previewZoom ? getZoomPreviewLines() : PREVIEW_LINES;
					const listVisibleItems = previewZoom ? 0 : LIST_VISIBLE_ITEMS;
					const contentRows = Math.max(listVisibleItems, previewLines);
					const maxPreviewWidthCells = getMaxPreviewWidthCells(width, previewZoom);

					// Header
					lines.push(border);

					// Tabs (if multiple sources)
					if (tabs.length > 1) {
						let tabLine = " ";
						for (let i = 0; i < tabs.length; i++) {
							const tab = tabs[i];
							const count = tab.screenshots.length;
							const label = `${tab.label} (${count})`;

							if (i === activeTab) {
								tabLine += theme.fg("accent", theme.bold(`[${label}]`));
							} else {
								tabLine += theme.fg("dim", ` ${label} `);
							}
							tabLine += " ";
						}
						tabLine += theme.fg("dim", previewZoom ? "  Ctrl+T: switch \u2022 z: split" : "  Ctrl+T: switch \u2022 z: zoom");
						if (previewZoom) {
							lines.push(tabLine);
							lines.push("");
						} else {
							lines.push(padToWidth(tabLine, LIST_WIDTH) + "\u2502");
							lines.push(padToWidth("", LIST_WIDTH) + "\u2502");
						}
					}

					if (previewZoom) {
						const countInfo = screenshots.length > 0 ? ` (${cursor + 1}/${screenshots.length})` : "";
						lines.push(" " + theme.fg("accent", theme.bold("Screenshot Inspector")) + theme.fg("dim", countInfo));

						const sourcePath = expandPath(tabs[activeTab].pattern).slice(-80);
						lines.push(" " + theme.fg("dim", sourcePath));

						const currentScreenshot = screenshots[cursor];
						const zoomRender = currentScreenshot
							? renderZoomInspectorThumbnail(currentScreenshot, maxPreviewWidthCells, previewLines)
							: { lines: Array(previewLines).fill(""), geometry: null as ZoomViewportGeometry | null };

						if (currentScreenshot) {
							const relTime = formatRelativeTime(currentScreenshot.mtime);
							const size = formatSize(currentScreenshot.size);
							const panInfo = zoomRender.geometry
								? ` \u2022 pan ${Math.round(panX)}/${zoomRender.geometry.maxPanX}, ${Math.round(panY)}/${zoomRender.geometry.maxPanY}`
								: "";
							lines.push(
								" " +
									theme.fg(
										"dim",
										`${currentScreenshot.name} \u2022 ${relTime} \u2022 ${size} \u2022 zoom ${zoomLevel.toFixed(2)}x${panInfo}`
									)
							);
							if (!supportsKittyInspector) {
								lines.push(" " + theme.fg("dim", "Pan inspection works in Kitty/Ghostty/WezTerm terminals"));
							}
						} else {
							lines.push(" " + theme.fg("dim", "No screenshot selected"));
						}
						lines.push("");

						const imageLines = zoomRender.lines;

						for (let i = 0; i < contentRows; i++) {
							const imageLine = imageLines[i] || "";
							lines.push(" " + imageLine);
						}
					} else {
						// Title
						const countInfo = screenshots.length > LIST_VISIBLE_ITEMS ? ` (${cursor + 1}/${screenshots.length})` : "";
						lines.push(
							padToWidth(" " + theme.fg("accent", theme.bold("Recent Screenshots")) + theme.fg("dim", countInfo), LIST_WIDTH) +
								"\u2502"
						);

						// Source path hint
						const sourcePath = expandPath(tabs[activeTab].pattern).slice(-40);
						lines.push(padToWidth(" " + theme.fg("dim", sourcePath), LIST_WIDTH) + "\u2502");
						lines.push(padToWidth("", LIST_WIDTH) + "\u2502");

						// Render thumbnail for current selection
						const currentScreenshot = screenshots[cursor];
						const imageLines = currentScreenshot
							? renderThumbnail(currentScreenshot, maxPreviewWidthCells, previewLines)
							: Array(previewLines).fill("");

						// Content area: list keeps a compact height while preview gets extra rows
						for (let i = 0; i < contentRows; i++) {
							let listLine = "";

							if (i < listVisibleItems) {
								const itemIndex = scrollOffset + i;
								if (itemIndex < screenshots.length) {
									const screenshot = screenshots[itemIndex];
									const isStaged = stagedImages.has(screenshot.path);
									const isCursor = itemIndex === cursor;

									// Show different indicators
									const checkbox = isStaged ? "\u2713" : "\u25CB";
									const cursorIndicator = isCursor ? "\u25B8" : " ";

									const relTime = formatRelativeTime(screenshot.mtime);
									const size = formatSize(screenshot.size);
									const timeStr = screenshot.mtime.toLocaleTimeString("en-US", {
										hour: "2-digit",
										minute: "2-digit",
									});

									listLine = ` ${cursorIndicator} ${checkbox} ${timeStr} (${relTime}) - ${size}`;

									if (isStaged) {
										listLine = theme.fg("success", listLine);
									} else if (isCursor) {
										listLine = theme.fg("accent", listLine);
									} else {
										listLine = theme.fg("text", listLine);
									}
								}
							}

							const paddedLine = padToWidth(listLine, LIST_WIDTH);
							const imageLine = imageLines[i] || "";
							lines.push(paddedLine + "\u2502 " + imageLine);
						}
					}

					// Footer
					const stagedCount = stagedImages.size;
					const zoomSelectionLocked = previewZoom && supportsKittyInspector && zoomLevel > ZOOM_LEVEL_MIN;
					lines.push("");
					if (nukeWarning) {
						lines.push(" " + theme.fg("error", "\u26A0 Press n again to DELETE ALL screenshots in this source!"));
						lines.push(" " + theme.fg("dim", "Any other key to cancel"));
					} else if (stagedCount === 0) {
						lines.push(" " + theme.fg("warning", "\u26A0 Press s/space to stage screenshots before closing"));
						if (zoomSelectionLocked) {
							lines.push(" " + theme.fg("warning", "Zoom lock: press 0 to reset before using \u2191\u2193 to select other screenshots"));
						}
						lines.push(
							" " +
								theme.fg(
									"dim",
									previewZoom
										? supportsKittyInspector
											? "\u2191\u2193\u2190\u2192 pan \u2022 +/- zoom \u2022 [ ] nav \u2022 0 reset \u2022 z split \u2022 s/space toggle \u2022 enter done"
											: "\u2191\u2193 nav \u2022 +/- zoom \u2022 z split \u2022 s/space toggle \u2022 enter done"
										: "\u2191\u2193 nav \u2022 z zoom \u2022 s/space toggle \u2022 o open \u2022 d delete \u2022 nn delete all \u2022 enter done"
								)
						);
					} else {
						lines.push(" " + theme.fg("success", `\u2713 ${stagedCount} staged`));
						if (zoomSelectionLocked) {
							lines.push(" " + theme.fg("warning", "Zoom lock: press 0 to reset before using \u2191\u2193 to select other screenshots"));
						}
						lines.push(
							" " +
								theme.fg(
									"dim",
									previewZoom
										? supportsKittyInspector
											? "\u2191\u2193\u2190\u2192 pan \u2022 +/- zoom \u2022 [ ] nav \u2022 0 reset \u2022 z split \u2022 x clear all \u2022 enter done"
											: "\u2191\u2193 nav \u2022 +/- zoom \u2022 z split \u2022 x clear all \u2022 enter done"
										: "z zoom \u2022 s/space toggle \u2022 x clear all \u2022 d delete \u2022 nn nuke \u2022 enter done"
								)
						);
					}
					lines.push(border);

					return lines;
				},
				invalidate() {
					// Nothing to invalidate
				},
				handleInput(data: string) {
					const screenshots = getCurrentScreenshots();

					// Helper to clean up displayed image before exiting
					function cleanupImage() {
						if (lastRenderedPath) {
							process.stdout.write(deleteKittyImage(KITTY_IMAGE_ID));
							lastRenderedPath = "";
							lastRenderedFrameKey = "";
						}
					}

					// Handle nuke confirmation
					if (nukeWarning) {
						if (data === "n" || data === "N") {
							// Double-n confirmed - nuke all files in current source
							const tabScreenshots = tabs[activeTab].screenshots;
							for (const screenshot of [...tabScreenshots]) {
								try {
									unlinkSync(screenshot.path);
									forgetThumbnail(screenshot.path);
									stagedImages.delete(screenshot.path);
								} catch {
									// Silently fail for individual files
								}
							}
							tabScreenshots.length = 0; // Clear the array

							// Check if there are other non-empty tabs
							const nonEmptyTabIndex = tabs.findIndex((t, i) => i !== activeTab && t.screenshots.length > 0);
							if (nonEmptyTabIndex !== -1) {
								activeTab = nonEmptyTabIndex;
								cursor = 0;
								scrollOffset = 0;
								resetZoomViewport();
							} else {
								cleanupImage();
								done(null); // No more screenshots anywhere
								return;
							}

							nukeWarning = false;
							cursor = 0;
							scrollOffset = 0;
							resetZoomViewport();
							tui.requestRender();
						} else {
							// Any other key cancels nuke
							nukeWarning = false;
							tui.requestRender();
						}
						return;
					}

					// Ctrl+T to cycle tabs
					if (matchesKey(data, Key.ctrl("t"))) {
						if (tabs.length > 1) {
							activeTab = (activeTab + 1) % tabs.length;
							cursor = 0;
							scrollOffset = 0;
							resetZoomViewport();
							tui.requestRender();
						}
						return;
					}

					// First n press - show warning
					if (data === "n" || data === "N") {
						nukeWarning = true;
						tui.requestRender();
						return;
					}

					if (data === "z" || data === "Z") {
						cleanupImage();
						previewZoom = !previewZoom;
						resetZoomViewport();
						tui.requestRender();
						return;
					}

					if (previewZoom) {
						if (data === "+" || data === "=") {
							if (setZoomLevel(zoomLevel + ZOOM_LEVEL_STEP)) {
								tui.requestRender();
							}
							return;
						}

						if (data === "-" || data === "_") {
							if (setZoomLevel(zoomLevel - ZOOM_LEVEL_STEP)) {
								tui.requestRender();
							}
							return;
						}

						if (data === "0") {
							if (zoomLevel !== 1 || panX !== 0 || panY !== 0) {
								resetZoomViewport();
								tui.requestRender();
							}
							return;
						}

						if (data === "[" || data === "{") {
							if (moveCursor(-1)) {
								tui.requestRender();
							}
							return;
						}

						if (data === "]" || data === "}") {
							if (moveCursor(1)) {
								tui.requestRender();
							}
							return;
						}

						if (matchesKey(data, Key.left)) {
							if (panViewport(-1, 0)) {
								tui.requestRender();
							}
							return;
						}

						if (matchesKey(data, Key.right)) {
							if (panViewport(1, 0)) {
								tui.requestRender();
							}
							return;
						}

						if (matchesKey(data, Key.up)) {
							const didPan = panViewport(0, -1);
							if (didPan) {
								tui.requestRender();
								return;
							}

							if (supportsKittyInspector && zoomLevel > ZOOM_LEVEL_MIN) {
								return;
							}

							if (moveCursor(-1)) {
								tui.requestRender();
							}
							return;
						}

						if (matchesKey(data, Key.down)) {
							const didPan = panViewport(0, 1);
							if (didPan) {
								tui.requestRender();
								return;
							}

							if (supportsKittyInspector && zoomLevel > ZOOM_LEVEL_MIN) {
								return;
							}

							if (moveCursor(1)) {
								tui.requestRender();
							}
							return;
						}
					}

					if (matchesKey(data, Key.up)) {
						if (moveCursor(-1)) {
							tui.requestRender();
						}
					} else if (matchesKey(data, Key.down)) {
						if (moveCursor(1)) {
							tui.requestRender();
						}
					} else if (matchesKey(data, Key.space) || data === "s" || data === "S") {
						// Toggle stage/unstage current screenshot
						if (screenshots[cursor]) {
							toggleStageScreenshot(screenshots[cursor]);
							tui.requestRender();
						}
					} else if (matchesKey(data, Key.enter)) {
						// Close selector (images already staged via s/space)
						cleanupImage();
						done([]);
					} else if (matchesKey(data, Key.escape)) {
						cleanupImage();
						done(null);
					} else if (data === "o") {
						// Open in default image viewer
						if (screenshots[cursor]) {
							openFile(screenshots[cursor].path, ctx);
						}
					} else if (data === "x" || data === "X") {
						// Clear all staged screenshots
						if (stagedImages.size > 0) {
							clearedStagedCount = stagedImages.size;
							stagedImages.clear();
							tui.requestRender();
						}
					} else if (data === "d" || data === "D") {
						// Delete the screenshot file from disk
						if (screenshots.length === 0) return;

						const screenshot = screenshots[cursor];
						try {
							unlinkSync(screenshot.path);
							forgetThumbnail(screenshot.path);
							stagedImages.delete(screenshot.path);

							// Remove from current tab's screenshots
							const tabScreenshots = tabs[activeTab].screenshots;
							const idx = tabScreenshots.findIndex((s) => s.path === screenshot.path);
							if (idx !== -1) {
								tabScreenshots.splice(idx, 1);
							}

							// Adjust cursor if needed
							if (tabScreenshots.length === 0) {
								// Check if there are other non-empty tabs
								const nonEmptyTabIndex = tabs.findIndex((t, i) => i !== activeTab && t.screenshots.length > 0);
								if (nonEmptyTabIndex !== -1) {
									activeTab = nonEmptyTabIndex;
									cursor = 0;
									scrollOffset = 0;
									resetZoomViewport();
								} else {
									cleanupImage();
									done(null); // No more screenshots, close
									return;
								}
							} else {
								if (cursor >= tabScreenshots.length) {
									cursor = tabScreenshots.length - 1;
								}
								if (scrollOffset > 0 && scrollOffset >= tabScreenshots.length - LIST_VISIBLE_ITEMS + 1) {
									scrollOffset = Math.max(0, tabScreenshots.length - LIST_VISIBLE_ITEMS);
								}
								resetZoomViewport();
							}

							tui.requestRender();
						} catch {
							// Silently fail if deletion fails
						}
					}
				},
			};
			});
		} finally {
			requestPreviewRender = null;
		}

		if (stagedImages.size === 0 && clearedStagedCount > 0) {
			ctx.ui.notify(
				`Cleared ${clearedStagedCount} staged screenshot${clearedStagedCount === 1 ? "" : "s"}`,
				"info"
			);
		}

		if (result !== null && stagedImages.size > 0) {
			const label = stagedImages.size === 1 ? "screenshot" : "screenshots";
			ctx.ui.notify(`${stagedImages.size} ${label} staged. Type your message and send.`, "info");
		}
	}
}
