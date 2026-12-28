import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { contentText, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
	type AgentSession,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import queueSteerExtension from "../index.ts";

interface Turn {
	model: string;
	prompts: string[];
}

async function checkTurns(
	t: TestContext,
	first: string,
	expected: Turn[],
	configure: (pi: ExtensionAPI, session: AgentSession) => void,
): Promise<void> {
	const directory = await mkdtemp(join(tmpdir(), "pi-queue-steer-model-"));
	let session: AgentSession | undefined;
	try {
		const modes = { steeringMode: "all", followUpMode: "all" } as const;
		await mkdir(join(directory, ".pi"));
		await writeFile(join(directory, ".pi", "settings.json"), JSON.stringify(modes));
		const template = join(directory, "review.md");
		await writeFile(template, "Review $1.");
		const faux = fauxProvider({ models: [{ id: "opus" }, { id: "astra" }] });
		const errors: string[] = [];
		const turns: Turn[] = [];
		const observe = (pi: ExtensionAPI): void => {
			pi.on("session_start", () => {
				assert.ok(session);
				configure(pi, session);
			});
		};
		const settings = SettingsManager.inMemory({ ...modes, compaction: { enabled: false } }, { projectTrusted: true });
		const loader = new DefaultResourceLoader({
			cwd: directory,
			agentDir: directory,
			settingsManager: settings,
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
			additionalPromptTemplatePaths: [template],
			extensionFactories: [observe, queueSteerExtension],
		});
		await loader.reload();
		let seen = 0;
		faux.setResponses(expected.map(() => (context, _options, _state, model) => {
			const users = context.messages.filter((message) => message.role === "user");
			turns.push({ model: model.id, prompts: users.slice(seen).map((message) => contentText(message.content)) });
			seen = users.length;
			return fauxAssistantMessage("Done.");
		}));
		const runtime = await ModelRuntime.create({
			authPath: join(directory, "test-auth.json"),
			modelsPath: null,
			refreshOnCreate: false,
		});
		runtime.registerNativeProvider(faux.provider);
		// Registration starts a background check. Wait until /model can find the test models.
		await runtime.refresh({ allowNetwork: false });
		({ session } = await createAgentSession({
			cwd: directory,
			agentDir: directory,
			model: faux.getModel(),
			modelRuntime: runtime,
			resourceLoader: loader,
			settingsManager: settings,
			sessionManager: SessionManager.inMemory(directory),
			tools: [],
		}));
		await session.bindExtensions({
			mode: "print",
			onError: (error) => errors.push(error.error),
		});

		const activeSession = session;
		const settled = new Promise<void>((resolve) => {
			activeSession.subscribe((event) => {
				if (event.type === "agent_settled") resolve();
			});
		});
		await session.prompt(first);
		await settled;

		t.diagnostic(JSON.stringify({ turns }));
		assert.deepEqual(errors, []);
		assert.deepEqual(turns, expected);
		assert.equal(session.model?.id, expected.at(-1)?.model);
	} finally {
		await session?.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session?.dispose();
		execFileSync("trash", [directory]);
	}
}

for (const streamingBehavior of ["steer", "followUp"] as const) {
	test(`all mode splits ${streamingBehavior} rows only when the model changes`, async (t) => {
		await checkTurns(t, "Start", [
			{ model: "opus", prompts: ["Start"] },
			{ model: "opus", prompts: ["Before switching"] },
			{ model: "astra", prompts: ["Hello Astra", "Review checkout.", "One more thing"] },
			{ model: "opus", prompts: ["Back to Opus"] },
		], (pi, session) => {
			const off = pi.on("agent_start", async () => {
				off();
				for (const text of [
					"Before switching",
					"/model faux/astra Hello Astra",
					"/model astra /review checkout",
					"One more thing",
					"/model faux/opus Back to Opus",
				]) {
					await session.prompt(text, { streamingBehavior });
				}
			});
		});
	});
}

test("a queued /model row cannot run an extension command or switch models on rejection", async (t) => {
	const executions: string[] = [];
	await checkTurns(t, "Start", [{ model: "opus", prompts: ["Start"] }], (pi, session) => {
		pi.registerCommand("record", { handler: async (args) => { executions.push(args); } });
		pi.on("agent_start", async () => {
			await session.prompt("/model faux/astra /record once", { streamingBehavior: "steer" });
		});
	});
	assert.deepEqual(executions, []);
});

test("input during an idle model switch waits for the first message", async (t) => {
	await checkTurns(t, "/followup /model faux/astra First", [
		{ model: "astra", prompts: ["First"] },
		{ model: "astra", prompts: ["Second"] },
		{ model: "opus", prompts: ["Third"] },
	], (pi, session) => {
		pi.on("model_select", async ({ model }) => {
			if (model.id !== "astra") return;
			await session.prompt("Second");
			await session.prompt("/followup /model faux/opus Third");
		});
	});
});
