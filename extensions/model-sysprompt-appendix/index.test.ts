import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";

type ConfigFileName = "config.json" | "model-sysprompt-appendix.json";
type ConfigFileContent = {
    includeModelLine?: boolean;
    default?: string;
    models?: Record<string, string>;
    exact?: Record<string, string>;
};

const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const agentDirs: string[] = [];

afterEach(() => {
    process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    for (const directory of agentDirs.splice(0)) rmSync(directory, { recursive: true });
});

/** Writes the given config files, loads the extension through Pi, and returns the model_context section for a `provider/id`. */
async function loadAppendix(
    files: Partial<Record<ConfigFileName, ConfigFileContent>>,
): Promise<(modelKey: string) => Promise<string | undefined>> {
    const agentDir = realpathSync(mkdtempSync(join(tmpdir(), "model-sysprompt-appendix-")));
    agentDirs.push(agentDir);
    const configDir = join(agentDir, "extensions", "model-sysprompt-appendix");
    mkdirSync(configDir, { recursive: true });
    for (const [fileName, content] of Object.entries(files)) {
        writeFileSync(join(configDir, fileName), JSON.stringify(content));
    }
    process.env.PI_CODING_AGENT_DIR = agentDir;

    const loaded = await discoverAndLoadExtensions([import.meta.dirname], agentDir, agentDir);
    assert.deepEqual(loaded.errors, []);
    const handler = loaded.extensions[0]?.handlers.get("before_agent_start")?.[0];
    assert.ok(handler);

    return async (modelKey) => {
        const [provider, id] = modelKey.split("/");
        const sections: Record<string, string> = {};
        await handler({ systemPromptOptions: { sections } }, { model: { provider, id } });
        return sections.model_context;
    };
}

describe("model-sysprompt-appendix", () => {
    it("prefers an exact key, then the most specific matching wildcard, then default", async () => {
        const appendixFor = await loadAppendix({
            "config.json": {
                default: "default text",
                models: {
                    "*/claude-*": "claude family",
                    "*/claude-opus-5*": "opus 5 family",
                    "anthropic/claude-opus-5-5": "exact opus 5.5",
                },
            },
        });

        assert.equal(await appendixFor("anthropic/claude-opus-5-5"), "# Model Context\nexact opus 5.5");
        assert.equal(await appendixFor("pi-claude/claude-opus-5-5"), "# Model Context\nopus 5 family");
        assert.equal(await appendixFor("pi-claude/claude-sonnet-5-5"), "# Model Context\nclaude family");
        assert.equal(await appendixFor("openai-codex/gpt-6-astra"), "# Model Context\ndefault text");
    });

    it("reads config.json instead of the legacy file when both exist", async () => {
        const appendixFor = await loadAppendix({
            "config.json": { models: { "anthropic/*": "from config.json" } },
            "model-sysprompt-appendix.json": { exact: { "anthropic/claude-opus-5-5": "from legacy file" } },
        });

        assert.equal(await appendixFor("anthropic/claude-opus-5-5"), "# Model Context\nfrom config.json");
    });

    it("applies a legacy model-sysprompt-appendix.json with its exact key", async () => {
        const appendixFor = await loadAppendix({
            "model-sysprompt-appendix.json": {
                includeModelLine: true,
                exact: { "anthropic/claude-opus-5-5": "from legacy file" },
            },
        });

        assert.equal(
            await appendixFor("anthropic/claude-opus-5-5"),
            "# Model Context\nActive model: anthropic/claude-opus-5-5\nfrom legacy file",
        );
    });
});
