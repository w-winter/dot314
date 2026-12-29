import { execFile, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getImageDimensions as getTerminalImageDimensions } from "@earendil-works/pi-tui";
import { globSync } from "glob";
import { Type } from "typebox";
import { Check } from "typebox/value";

export interface ScreenshotInfo {
	path: string;
	name: string;
	mtime: Date;
	size: number;
}

interface SourceTab {
	label: string;
	pattern: string;
	screenshots: ScreenshotInfo[];
}

interface Config {
	sources?: string[];
}

const SCREENSHOT_PATTERNS = [
	// macOS patterns
	/^Screenshot\s/i, // English: "Screenshot 2024-01-30..."
	/^Capture\s/i, // French: "Capture d'ecran..."
	/^Scherm/i, // Dutch: "Schermafbeelding..."
	/^Bildschirmfoto/i, // German
	/^Captura\s/i, // Spanish
	/^Istantanea/i, // Italian
	// Linux patterns (various screenshot tools)
	/^screenshot/i, // Generic
	/^\d{4}-\d{2}-\d{2}[_-]\d{2}[_-]\d{2}/i, // GNOME: "2024-01-30_12-30-45.png"
	/^flameshot/i, // Flameshot
	/^spectacle/i, // KDE Spectacle
	/^scrot/i, // Scrot
	/^maim/i, // Maim
	/^grim/i, // Grim (Wayland)
];

/**
 * Detect the platform.
 */
const isMacOS = process.platform === "darwin";
const isLinux = process.platform === "linux";

/**
 * Expand ~ to home directory.
 */
export function expandPath(path: string): string {
	if (path.startsWith("~/")) {
		return join(homedir(), path.slice(2));
	}
	return path;
}

const GLOB_CHARACTERS = /[*?[\]{}!]/;

/**
 * Get the default screenshot directory based on platform.
 */
export function getDefaultScreenshotDir(): string {
	if (isMacOS) {
		const result = spawnSync("defaults", ["read", "com.apple.screencapture", "location"], { encoding: "utf-8" });
		if (result.status === 0 && existsSync(result.stdout.trim())) return result.stdout.trim();
		return join(homedir(), "Desktop");
	}

	if (isLinux) {
		// Common Linux screenshot directories
		const linuxDirs = [
			join(homedir(), "Pictures", "Screenshots"),
			join(homedir(), "Pictures"),
			join(homedir(), "Screenshots"),
			join(homedir(), "Desktop"),
		];
		for (const dir of linuxDirs) {
			if (existsSync(dir)) {
				return dir;
			}
		}
	}

	// Fallback for any platform
	return join(homedir(), "Desktop");
}

/**
 * Open a file with the default system viewer.
 */
export function openFile(path: string, ctx: ExtensionContext): void {
	if (!isMacOS && !isLinux) return;
	execFile(isMacOS ? "open" : "xdg-open", [path], (error) => {
		if (error) ctx.ui.notify("Could not open " + basename(path), "error");
	});
}

const Settings = Type.Object({
	"pi-screenshots": Type.Optional(Type.Object({ sources: Type.Optional(Type.Array(Type.String())) })),
});

export function loadConfig(): Config {
	const settingsPath = join(homedir(), ".pi", "agent", "settings.json");
	if (!existsSync(settingsPath)) return {};
	const settings: unknown = JSON.parse(readFileSync(settingsPath, "utf-8"));
	if (!Check(Settings, settings)) throw new Error("pi-screenshots.sources must be an array of paths.");
	return settings["pi-screenshots"] ?? {};
}

/**
 * Check if a filename looks like a screenshot.
 */
function isScreenshotName(name: string): boolean {
	return SCREENSHOT_PATTERNS.some((pattern) => pattern.test(name));
}

function getScreenshotsFromSource(source: string): ScreenshotInfo[] {
	const expanded = expandPath(source);
	let paths: string[];
	if (GLOB_CHARACTERS.test(expanded)) {
		paths = globSync(expanded, { nodir: true })
			.filter((path) => /\.(png|jpe?g|webp)$/i.test(path))
			.map((path) => resolve(path));
	} else {
		if (!existsSync(expanded)) return [];
		paths = readdirSync(expanded)
			.filter((name) => name.toLowerCase().endsWith(".png") && isScreenshotName(name))
			.map((name) => join(expanded, name));
	}

	const screenshots: ScreenshotInfo[] = [];
	for (const path of paths) {
		const stats = statSync(path, { throwIfNoEntry: false });
		if (stats) screenshots.push({ path, name: basename(path), mtime: stats.mtime, size: stats.size });
	}
	return screenshots;
}

/**
 * Create a short label from a source pattern.
 */
function createSourceLabel(source: string): string {
	const expanded = expandPath(source);

	if (GLOB_CHARACTERS.test(expanded)) {
		// For globs, use the directory part + pattern hint
		const dir = dirname(expanded.split("*")[0]);
		const dirName = basename(dir) || dir;
		return dirName.slice(0, 15);
	}

	// For directories, use the last component
	return basename(expanded).slice(0, 15);
}

/**
 * Format relative time (e.g., "2 minutes ago").
 */
export function formatRelativeTime(date: Date): string {
	const now = Date.now();
	const diff = now - date.getTime();

	const seconds = Math.floor(diff / 1000);
	const minutes = Math.floor(seconds / 60);
	const hours = Math.floor(minutes / 60);
	const days = Math.floor(hours / 24);

	if (days > 0) return days === 1 ? "yesterday" : `${days} days ago`;
	if (hours > 0) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
	if (minutes > 0) return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
	return "just now";
}

/**
 * Format file size.
 */
export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Load image as base64.
 */
export function loadImageBase64(path: string) {
	const buffer = readFileSync(path);
	const ext = path.toLowerCase();
	let mimeType = "image/png";
	if (ext.endsWith(".jpg") || ext.endsWith(".jpeg")) mimeType = "image/jpeg";
	else if (ext.endsWith(".webp")) mimeType = "image/webp";

	return {
		data: buffer.toString("base64"),
		mimeType,
	};
}

async function loadImageBase64Async(path: string): Promise<{ data: string; mimeType: string }> {
	const buffer = await readFile(path);
	const ext = path.toLowerCase();
	let mimeType = "image/png";
	if (ext.endsWith(".jpg") || ext.endsWith(".jpeg")) mimeType = "image/jpeg";
	else if (ext.endsWith(".webp")) mimeType = "image/webp";

	return {
		data: buffer.toString("base64"),
		mimeType,
	};
}

/**
 * Get source tabs based on configuration.
 */
export function getSourceTabs(config: Config): SourceTab[] {
	const sources = config.sources && config.sources.length > 0
		? [...config.sources]
		: [process.env.PI_SCREENSHOTS_DIR || getDefaultScreenshotDir()];

	return sources.map((source) => {
		const screenshots = getScreenshotsFromSource(source);
		// Sort by mtime descending (most recent first)
		screenshots.sort((a, b) => b.mtime.getTime() - a.mtime.getTime());

		return {
			label: createSourceLabel(source),
			pattern: source,
			screenshots,
		};
	});
}

// Helper to get image dimensions (for PNG/JPEG/WebP/GIF when available)
function getImageDimensions(base64Data: string, mimeType: string): { width: number; height: number } | null {
	const dims = getTerminalImageDimensions(base64Data, mimeType);
	return dims ? { width: dims.widthPx, height: dims.heightPx } : null;
}

export function createThumbnails(requestPreviewRender: () => void) {
	// Lazy-load thumbnails (load on demand, skip files > 5MB)
	const MAX_THUMB_SIZE = 5 * 1024 * 1024; // 5MB
	const SYNC_THUMB_SIZE = 300 * 1024; // Keep small previews snappy
	const thumbnails: Map<string, { data: string; mimeType: string } | null> = new Map();
	const thumbnailLoads: Map<string, Promise<void>> = new Map();
	const imageDimensionsCache: Map<string, { width: number; height: number } | null> = new Map();

	const isThumbnailLoading = thumbnailLoads.has.bind(thumbnailLoads);

	function startThumbnailLoad(screenshot: ScreenshotInfo): void {
		if (thumbnails.has(screenshot.path) || thumbnailLoads.has(screenshot.path)) {
			return;
		}

		if (screenshot.size > MAX_THUMB_SIZE) {
			thumbnails.set(screenshot.path, null);
			return;
		}

		const loadPromise = loadImageBase64Async(screenshot.path)
			.then((img) => {
				thumbnails.set(screenshot.path, img);
				imageDimensionsCache.delete(screenshot.path);
			})
			.catch(() => {
				thumbnails.set(screenshot.path, null);
				imageDimensionsCache.delete(screenshot.path);
			})
			.finally(() => {
				thumbnailLoads.delete(screenshot.path);
				requestPreviewRender();
			});

		thumbnailLoads.set(screenshot.path, loadPromise);
	}

	function loadThumbnail(screenshot: ScreenshotInfo): { data: string; mimeType: string } | null {
		if (thumbnails.has(screenshot.path)) {
			return thumbnails.get(screenshot.path) || null;
		}
		if (screenshot.size > MAX_THUMB_SIZE) {
			thumbnails.set(screenshot.path, null);
			return null;
		}

		// Small files are loaded synchronously for immediate preview.
		if (screenshot.size <= SYNC_THUMB_SIZE) {
			try {
				const img = loadImageBase64(screenshot.path);
				thumbnails.set(screenshot.path, img);
				return img;
			} catch {
				thumbnails.set(screenshot.path, null);
				return null;
			}
		}

		// Larger files are loaded asynchronously to avoid UI stalls.
		startThumbnailLoad(screenshot);

		if (thumbnails.has(screenshot.path)) {
			return thumbnails.get(screenshot.path) || null;
		}

		return null;
	}

	function getScreenshotDimensions(screenshot: ScreenshotInfo): { width: number; height: number } | null {
		if (imageDimensionsCache.has(screenshot.path)) {
			return imageDimensionsCache.get(screenshot.path) || null;
		}

		const thumb = loadThumbnail(screenshot);
		if (!thumb) {
			// Cache null only when loading finished and no preview is available.
			if (thumbnails.has(screenshot.path) && !isThumbnailLoading(screenshot.path)) {
				imageDimensionsCache.set(screenshot.path, null);
			}
			return null;
		}

		const dims = getImageDimensions(thumb.data, thumb.mimeType);
		imageDimensionsCache.set(screenshot.path, dims);
		return dims;
	}

	function forgetThumbnail(path: string) {
		thumbnails.delete(path);
		imageDimensionsCache.delete(path);
	}

	return { isThumbnailLoading, loadThumbnail, getScreenshotDimensions, forgetThumbnail };
}

export function encodeKittyWithCrop(
	base64Data: string,
	options: {
		columns: number;
		rows: number;
		imageId: number;
		cropX: number;
		cropY: number;
		cropWidth: number;
		cropHeight: number;
	}
): string {
	const CHUNK_SIZE = 4096;
	const params = [
		"a=T",
		"f=100",
		"q=2",
		`c=${Math.max(1, Math.floor(options.columns))}`,
		`r=${Math.max(1, Math.floor(options.rows))}`,
		`i=${options.imageId}`,
		`x=${Math.max(0, Math.floor(options.cropX))}`,
		`y=${Math.max(0, Math.floor(options.cropY))}`,
		`w=${Math.max(1, Math.floor(options.cropWidth))}`,
		`h=${Math.max(1, Math.floor(options.cropHeight))}`,
	];

	if (base64Data.length <= CHUNK_SIZE) {
		return `\x1b_G${params.join(",")};${base64Data}\x1b\\`;
	}

	const chunks: string[] = [];
	let offset = 0;
	let firstChunk = true;

	while (offset < base64Data.length) {
		const chunk = base64Data.slice(offset, offset + CHUNK_SIZE);
		const isLast = offset + CHUNK_SIZE >= base64Data.length;

		if (firstChunk) {
			chunks.push(`\x1b_G${params.join(",")},m=1;${chunk}\x1b\\`);
			firstChunk = false;
		} else if (isLast) {
			chunks.push(`\x1b_Gm=0;${chunk}\x1b\\`);
		} else {
			chunks.push(`\x1b_Gm=1;${chunk}\x1b\\`);
		}

		offset += CHUNK_SIZE;
	}

	return chunks.join("");
}
