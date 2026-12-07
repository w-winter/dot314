import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { contentText, fauxAssistantMessage, fauxProvider, type ImageContent } from "@earendil-works/pi-ai";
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

const IMAGE: ImageContent = {
	type: "image",
	mimeType: "image/png",
	data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAEElEQVR4AQEFAPr/AP8AAP8FAAH/+lyI0QAAAABJRU5ErkJggg==",
};

for (const resource of ["skill", "template"] as const) {
	for (const delivery of ["steer", "followUp", "command", "idle"] as const) {
		test(`expands a queued ${resource} through ${delivery} delivery`, async (t) => {
			const directory = await mkdtemp(join(tmpdir(), "pi-queue-steer-expansion-"));
			let session: AgentSession | undefined;
			try {
				const skillFile = join(directory, "SKILL.md");
				const promptFile = join(directory, "review.md");
				await writeFile(skillFile, "---\nname: review\ndescription: Review a change\n---\nRead the change carefully.\n");
				await writeFile(promptFile, "---\ndescription: Review a change\n---\nReview $1 with $2.\n");
				await mkdir(join(directory, ".pi"));
				await writeFile(
					join(directory, ".pi", "settings.json"),
					JSON.stringify({ steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" }),
				);

				const text = resource === "skill"
					? "/skill:review check arguments"
					: '/review "src/my file.ts" care';
				const inputText: string[] = [];
				const errors: string[] = [];
				const providerInputs: string[][] = [];
				let queued = false;
				const observe = (pi: ExtensionAPI): void => {
					pi.on("input", (event) => {
						if (event.source === "extension") inputText.push(event.text);
					});
					pi.on("agent_start", async () => {
						if (queued || delivery === "idle") return;
						queued = true;
						assert.ok(session);
						if (delivery === "command") {
							await session.prompt(`/followup ${text}`);
						} else {
							await session.prompt(text, { streamingBehavior: delivery, images: [IMAGE] });
						}
					});
				};
				const settings = SettingsManager.inMemory(
					{ compaction: { enabled: false } },
					{ projectTrusted: true },
				);
				const loader = new DefaultResourceLoader({
					cwd: directory,
					agentDir: directory,
					settingsManager: settings,
					noExtensions: true,
					noSkills: true,
					noPromptTemplates: true,
					noThemes: true,
					noContextFiles: true,
					additionalSkillPaths: [skillFile],
					additionalPromptTemplatePaths: [promptFile],
					extensionFactories: [observe, queueSteerExtension],
				});
				await loader.reload();
				const faux = fauxProvider({
					models: [{ id: "queue-expansion", input: ["text", "image"] }],
				});
				faux.setResponses(Array.from({ length: delivery === "idle" ? 1 : 2 }, () => (context) => {
					providerInputs.push(
						context.messages.filter((message) => message.role === "user").map((message) => contentText(message.content)),
					);
					return fauxAssistantMessage("Done.");
				}));
				const runtime = await ModelRuntime.create({
					authPath: join(directory, "test-auth.json"),
					modelsPath: null,
					refreshOnCreate: false,
				});
				runtime.registerNativeProvider(faux.provider);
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
				await session.prompt(delivery === "idle" ? `/followup ${text}` : "Start working.");
				await settled;

				assert.deepEqual(errors, []);
				assert.ok(inputText.includes(text), "the slash command must remain unexpanded until dispatch");
				const users = session.messages.filter((message) => message.role === "user");
				assert.equal(users.length, delivery === "idle" ? 1 : 2);
				const delivered = users.at(-1);
				assert.ok(delivered);
				const expanded = contentText(delivered.content);
				if (resource === "skill") {
					assert.ok(expanded.includes("Read the change carefully."));
					assert.ok(expanded.includes("check arguments"));
					assert.ok(expanded.includes(skillFile));
					assert.ok(!expanded.includes("description: Review a change"));
				} else {
					assert.equal(expanded, "Review src/my file.ts with care.");
				}
				assert.equal(providerInputs.length, delivery === "idle" ? 1 : 2);
				assert.equal(providerInputs.at(-1)?.at(-1), expanded);
				if (delivery === "steer" || delivery === "followUp") {
					assert.ok(Array.isArray(delivered.content));
					assert.deepEqual(delivered.content.filter((part) => part.type === "image"), [IMAGE]);
				}
				t.diagnostic(JSON.stringify({ resource, delivery, userPrompts: providerInputs }));
			} finally {
				await session?.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				session?.dispose();
				execFileSync("trash", [directory]);
			}
		});
	}
}
