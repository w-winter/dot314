import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { agentDir, cwd, extensions, linkInstalled, startCodex } from "../_shared/codex-test-session.mjs";

test("a fresh loop summarizes the patch and stops on the next read-only pass", async (t) => {
    linkInstalled("pi-prompt-template-model");
    symlinkSync(import.meta.dirname, join(extensions, "prompt-template-actions"));
    mkdirSync(join(agentDir, "prompts"));
    writeFileSync(join(agentDir, "prompts/improve.md"), "---\nmodel: openai-codex/gpt-6.3-astra\n---\nImprove the fixture.");
    const { session, codex, cell, answer } = await startCodex(t, [
        "-extensions/pi-prompt-template-model/index.ts", "extensions/prompt-template-actions/adapter.ts",
    ]);
    const input = "*** Begin Patch\n*** Add File: created.txt\n+hello\n*** End Patch";
    const read = 'text(await tools.exec_command({cmd:"cat created.txt"}))';
    codex.setResponses([
        cell("text(await tools.apply_patch(" + JSON.stringify(input) + "));" + read), answer("Patched"),
        cell(read), answer("Reviewed"),
        answer("Unexpected extra iteration"),
    ]);
    const sm = session.sessionManager;
    sm.appendCustomEntry("anchor", {});
    await session.prompt("/improve --loop 3 --fresh");
    assert.equal(readFileSync(join(cwd, "created.txt"), "utf8"), "hello\n");
    assert.equal(session.getLastAssistantText(), "Reviewed");
    const summary = sm.getBranch().find((entry) => entry.type === "branch_summary");
    assert.match(summary.summary, /modified .*created\.txt, ran 1 command/);
    const calls = sm.getEntries().flatMap((entry) =>
        entry.type === "message" && entry.message.role === "assistant"
            ? entry.message.content.filter((block) => block.type === "toolCall").map((block) => block.name) : []);
    assert.deepEqual(calls, ["exec", "exec"]);
});
