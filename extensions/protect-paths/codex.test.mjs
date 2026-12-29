import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cwd, extensions, linkInstalled, startCodex } from "../_shared/codex-test-session.mjs";

test("Pi applies installed guard policies to Codex calls, including after reload", async (t) => {
    mkdirSync(join(cwd, "sub"));
    linkInstalled("pi-guardrails");
    symlinkSync(import.meta.dirname, join(extensions, "protect-paths"));
    writeFileSync(join(cwd, "public.txt"), "test fixture");
    writeFileSync(join(cwd, "sub/private.txt"), "test fixture");
    writeFileSync(join(cwd, "sub/local.txt"), "test fixture");
    writeFileSync(join(extensions, "guardrails.json"), JSON.stringify({
        version: "0.19.0",
        features: { policies: true, permissionGate: true, pathAccess: true },
        policies: { rules: [{
            id: "fixture", patterns: [{ pattern: "private.txt" }, { pattern: "sub/local.txt" }], protection: "noAccess",
        }] },
        permissionGate: { autoDenyPatterns: [{ pattern: "deny-fixture" }] },
        pathAccess: { mode: "block" },
    }));
    const { session, codex, cell, answer } = await startCodex(t, [
        "!extensions/pi-guardrails/**", "-extensions/protect-paths/index.ts", "extensions/protect-paths/codex.ts",
    ]);
    const check = (toolName, input) => session.extensionRunner.emitToolCall({
        type: "tool_call", toolCallId: "cell/1", parentToolCallId: "cell", toolName, input,
    });
    const patch = (body) => check("apply_patch", { input: "*** Begin Patch\n" + body + "\n*** End Patch" });

    assert.equal((await check("read", { path: "sub/private.txt" }))?.block, true);
    assert.equal((await check("bash", { command: "deny-fixture" }))?.block, true);
    assert.equal((await check("view_media", { path: "sub/private.txt" }))?.block, true);
    assert.equal((await check("exec_command", { cmd: "cat private.txt", workdir: "sub" }))?.block, true);
    assert.equal((await check("exec_command", { cmd: "cat local.txt", workdir: "sub" }))?.block, true);
    assert.equal((await check("exec_command", { cmd: "echo hi > x.js", workdir: "node_modules/pkg" }))?.block, true);
    assert.equal((await check("exec_command", { cmd: "rg hello", workdir: "node_modules/pkg" }))?.block, undefined);
    assert.equal((await check("exec_command", { cmd: "cat ../public.txt", workdir: "sub" }))?.block, undefined);
    assert.equal((await check("exec_command", { cmd: "deny-fixture" }))?.block, true);
    assert.equal((await check("exec_command", { cmd: "brew install fixture" }))?.block, true);
    assert.equal((await check("exec_command", { cmd: "pwd", workdir: ".." }))?.block, true);
    assert.equal((await patch("*** Delete File: sub/private.txt"))?.block, true);
    assert.equal((await patch("*** Update File: ok\n*** Move to: sub/private.txt\n@@\n-old\n+new"))?.block, true);
    assert.equal((await patch("*** Add File: ok\n+*** Delete File: sub/private.txt"))?.block, undefined);
    assert.equal((await check("exec_command", { cmd: "pwd", workdir: "sub" }))?.block, undefined);
    assert.equal((await check("view_media", { path: "ok.png" }))?.block, undefined);
    await session.reload();
    const input = "*** Begin Patch\n*** Add File: ok\n+first\n*** Add File: node_modules/pkg/x\n+second\n*** End Patch";
    const code = "text(await tools.apply_patch(" + JSON.stringify(input) + "))";
    codex.setResponses([cell(code), answer("done")]);
    await session.prompt("Run the patch fixture");
    const result = session.messages.find((message) => message.role === "toolResult" && message.toolName === "exec");
    assert.match(JSON.stringify(result?.content), /node_modules directory is protected/);
    assert.equal(existsSync(join(cwd, "ok")), false);
});
