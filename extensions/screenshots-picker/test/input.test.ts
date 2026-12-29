import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";

import { contentText, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	initTheme,
	keyHint,
	keyText,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import queueSteerExtension from "../../pi-queue-steer/index.ts";
import screenshotsExtension from "../index.ts";

const RED = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFUlEQVQI12P8z8DwnwEJMDGgAcICAIPRAgYt167zAAAAAElFTkSuQmCC";
const BLUE = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFUlEQVQI12NkYPj/nwEJMDGgAcICAIHTAgaX7XV1AAAAAElFTkSuQmCC";

type PickerFactory = (
	tui: { requestRender(): void },
	theme: { fg(color: string, text: string): string },
	keybindings: undefined,
	done: (result: string[] | null) => void,
) => { handleInput(data: string): void };

test("screenshots appear with their delivered message when steering overtakes a follow-up", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "screenshots-picker-"));
	const previousHome = process.env.HOME;
	const previousScreenshotsDir = process.env.PI_SCREENSHOTS_DIR;
	process.env.HOME = home;
	process.env.PI_SCREENSHOTS_DIR = home;
	t.after(() => {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		if (previousScreenshotsDir === undefined) delete process.env.PI_SCREENSHOTS_DIR;
		else process.env.PI_SCREENSHOTS_DIR = previousScreenshotsDir;
		execFileSync("trash", [home]);
	});

	const red = "Screenshot red.png";
	const blue = "Screenshot blue.png";
	writeFileSync(join(home, red), Buffer.from(RED, "base64"));
	writeFileSync(join(home, blue), Buffer.from(BLUE, "base64"));
	utimesSync(join(home, red), 0, 0);
	const settingsManager = SettingsManager.inMemory({ terminal: { showImages: false } }, { projectTrusted: true });
	const resourceLoader = new DefaultResourceLoader({
		cwd: home,
		agentDir: home,
		settingsManager,
		noExtensions: true,
		noSkills: true,
		noContextFiles: true,
		extensionFactories: [queueSteerExtension, screenshotsExtension],
	});
	await resourceLoader.reload();
	const faux = fauxProvider({
		models: [{ id: "screenshots", input: ["text", "image"], inputLimits: { images: { resize: { maxWidth: 2 } } } }],
	});
	const modelRuntime = await ModelRuntime.create({
		authPath: join(home, "test-auth.json"),
		modelsPath: null,
		refreshOnCreate: false,
	});
	modelRuntime.registerNativeProvider(faux.provider);
	const sessionManager = SessionManager.inMemory(home);
	const { session } = await createAgentSession({
		cwd: home,
		agentDir: home,
		model: faux.getModel(),
		modelRuntime,
		resourceLoader,
		sessionManager,
		settingsManager,
		tools: [],
	});
	t.after(async () => {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	});
	initTheme("dark", false);
	const ui = { ...session.extensionRunner.getUIContext() };
	let keys: string[] = [];
	t.mock.method(ui, "custom", (factory: PickerFactory) => new Promise((done) => {
		const picker = factory({ requestRender() {} }, ui.theme, undefined, done);
		for (const key of keys) picker.handleInput(key);
		picker.handleInput("\r");
	}));
	const errors: string[] = [];
	await session.bindExtensions({ mode: "tui", uiContext: ui, onError: (error) => errors.push(error.error) });
	async function stage(...selection: string[]) {
		keys = selection;
		await session.prompt("/ss");
	}

	const received: [string, number][] = [];
	const expected = [
		["older", 0], ["direct", 1], ["steer", 1], ["follow-up", 1], ["command", 2], ["ordinary", 0],
	];
	faux.setResponses(expected.map(() => async (context) => {
		const user = context.messages.findLast((message) => message.role === "user");
		assert.ok(user);
		const prompt = contentText(user.content).split("\n")[0];
		const images = Array.isArray(user.content) ? user.content.filter((part) => part.type === "image") : [];
		received.push([prompt, images.length]);
		if (prompt === "direct") {
			await stage("s");
			await session.prompt("follow-up", { streamingBehavior: "followUp" });
			await stage("\x1b[B", "s");
			await session.prompt("steer", { streamingBehavior: "steer" });
			await stage("s", "\x1b[B", "s");
			await session.prompt("/followup command");
		}
		return fauxAssistantMessage("OK");
	}));

	const transcript: string[] = [];
	const options = { expanded: false, keyHint, keyText };
	session.subscribe((event) => {
		if (event.type === "message_start" && event.message.role === "user") {
			transcript.push(contentText(event.message.content).split("\n")[0]);
		}
		if (event.type === "entry_appended" && event.entry.type === "custom" && event.entry.customType === "screenshots-sent") {
			const render = session.extensionRunner.getEntryRenderer(event.entry.customType);
			const preview = render?.(event.entry, options, ui.theme);
			assert.ok(preview);
			transcript.push(...preview.render(80).map((line) => stripVTControlCharacters(line).trim()).filter(Boolean));
		}
	});
	await stage("s");
	await session.sendUserMessage("older");
	await session.prompt("direct");
	await session.prompt("ordinary");
	assert.deepEqual(errors, []);
	assert.deepEqual(received, expected);
	assert.deepEqual(transcript, [
		"older", "direct", blue, "steer", red, "follow-up", blue, "command", blue, red, "ordinary",
	]);
});
