import assert from "node:assert/strict";
import test from "node:test";
import { fixture, scan } from "./repo.ts";

test("TypeScript permits domain names, guards, parsers, typed unions, and preserved causes", (t) => {
    const { write, stage, staged } = fixture(t);
    write(
        "valid.ts",
        [
            "export const responseShape = { ok: true } as const;",
            "export function isUser(value: unknown): value is { id: string } {",
            '    return typeof value === "object" && value !== null && "id" in value;',
            "}",
            "export function assertName(value: unknown): asserts value is string {",
            '    if (typeof value !== "string") throw new Error("Expected string");',
            "}",
            "export function parseLabel(raw: unknown): string {",
            '    if (typeof raw !== "string") throw new Error("Expected label string");',
            "    return raw;",
            "}",
            "export function formatValue(value: string | number): string {",
            '    return typeof value === "string" ? value : String(value);',
            "}",
            "export function schedule(callback: () => unknown): void {",
            "    callback();",
            "}",
            "class AppError extends Error {}",
            "export function wrapStandard(work: () => string): string {",
            "    try {",
            "        return work();",
            "    } catch (err) {",
            '        throw new Error("Standard load failed", { cause: err });',
            "    }",
            "}",
            "export function wrapCustom(work: () => string): string {",
            "    try {",
            "        return work();",
            "    } catch (err) {",
            '        throw new AppError("Custom load failed", { cause: err });',
            "    }",
            "}",
        ].join("\n"),
    );
    const valid = stage("valid.ts");
    assert.equal(valid.code, 0, valid.output);
    assert.equal(staged(), "valid.ts\0");

    write(
        "invalid.ts",
        [
            "class AppError extends Error {}",
            "export function passThrough(input: unknown) { return input; }",
            "export function parseUnparsed(raw: unknown): unknown { return raw; }",
            "export function load(): unknown { return 1; }",
            "export function probe(input: unknown): boolean {",
            '    return typeof input === "string";',
            "}",
            "export function loseStandard(work: () => string): string {",
            "    try { return work(); } catch (err) { throw new Error('lost standard error'); }",
            "}",
            "export function loseCustom(work: () => string): string {",
            "    try { return work(); } catch (err) { throw new AppError('lost custom error'); }",
            "}",
            "export function wrongCause(work: () => string, other: Error): string {",
            "    try { return work(); } catch (err) { throw new Error('wrong cause', { cause: other }); }",
            "}",
            "export function defaultReturn(work: () => string): string | null {",
            "    try { return work(); } catch { return null; }",
            "}",
        ].join("\n"),
    );
    const invalid = stage("invalid.ts");
    assert.equal(invalid.code, 1, invalid.output);
    assert.match(invalid.output, /invalid\.ts:2\t.*no-unknown-parameters/);
    assert.match(invalid.output, /invalid\.ts:3\t.*no-unknown-parameters/);
    assert.match(invalid.output, /invalid\.ts:4\t.*no-unknown-returns/);
    assert.match(invalid.output, /invalid\.ts:6:.*no-runtime-typeof/);
    assert.match(invalid.output, /invalid\.ts:9\t.*preserve-caught-error|invalid\.ts:9\t.*error-obscuring/);
    assert.match(invalid.output, /invalid\.ts:12\t.*error-obscuring/);
    assert.match(invalid.output, /invalid\.ts:15\t.*preserve-caught-error|invalid\.ts:15\t.*error-obscuring/);
    assert.match(invalid.output, /invalid\.ts:18\t.*error-obscuring/);
});

test("custom errors must forward the options containing the caught cause", (t) => {
    const { write, stage, run, git } = fixture(t);
    write("errors.ts", [
        "export class TaskError extends Error {",
        "    constructor(code: number, message: string, ids: string[], options: ErrorOptions) {",
        "        super(message, options);",
        "    }",
        "}",
    ].join("\n"));
    const source = [
        'import { TaskError } from "./errors";',
        "export function read(work: () => string) {",
        "    try { return work(); } catch (cause) {",
        '        throw new TaskError(1, "read", [], { cause });',
        "    }",
        "}",
    ].join("\n");
    write("read.ts", source);
    const valid = stage("read.ts", "errors.ts");
    assert.equal(valid.code, 0, valid.output);
    assert.equal(run(scan, "--staged").code, 0);
    git("commit", "-qm", "forward error options");

    write("read.ts", source.replace("[], { cause }", "[], { cause: other }"));
    const lost = stage("read.ts");
    assert.equal(lost.code, 1, lost.output);
    assert.match(lost.output, /error-obscuring/);
});

test("slop-in-diff checks TypeScript typeof while allowing declared unions", (t) => {
    const { write, run, git } = fixture(t);
    write("runtime.ts", [
        "declare const raw: unknown;",
        'export const bad = typeof raw === "string";',
        'export const good = (key: number | string) => typeof key === "string" ? key : String(key);',
    ].join("\n"));
    git("update-index", "--add", "--", "runtime.ts");
    const result = run(scan, "--staged");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /runtime\.ts:2:.*no-runtime-typeof/);
    assert.doesNotMatch(result.output, /runtime\.ts:3:.*no-runtime-typeof/);
});

test("TypeScript and JavaScript catch type escapes, lost errors, dropped promises, and dead branches", (t) => {
    const { write, stage, staged } = fixture(t);
    write(
        "defects.ts",
        [
            "export function escapeAny(input: any): number { return Number(input); }",
            "export function nonNull(input: string | undefined): number { return input!.length; }",
            "// @ts-ignore",
            "export const ignored = 1;",
            "export function largeTryEmptyCatch(a: () => void, b: () => void, c: () => void) {",
            "    try { a(); b(); c(); } catch {}",
            "}",
            "export function largeTryDropCause(a: () => void, b: () => void, c: () => void) {",
            "    try { a(); b(); c(); } catch (err) { throw new Error('dropped'); }",
            "}",
            "export function deadCode(flag: boolean): number {",
            "    if (flag) { return 1; } else if (flag) { return 2; }",
            "    if (true) { return 3; }",
            "    return 4;",
            "    const unreachable = 5;",
            "    return unreachable;",
            "}",
            "export function floating() {",
            "    Promise.resolve(1);",
            "}",
            "export function misused(items: string[]) {",
            "    items.forEach(async (item) => { await Promise.resolve(item); });",
            "}",
            "export function redundantCast(value: string): string {",
            "    // SAFETY: redundant cast should still be caught by typed lint",
            "    return value as string;",
            "}",
            'type Mode = "fast" | "safe";',
            "export function incompleteSwitch(mode: Mode): number {",
            '    switch (mode) { case "fast": return 1; }',
            "    return 0;",
            "}",
        ].join("\n"),
    );
    const defects = stage("defects.ts");
    assert.equal(defects.code, 1, defects.output);
    for (
        const pattern of [
            /defects\.ts:1\t.*no-explicit-any/,
            /defects\.ts:2\t.*no-non-null-assertion/,
            /defects\.ts:3\t.*ban-ts-comment/,
            /defects\.ts:6\t.*no-empty/,
            /defects\.ts:9\t.*preserve-caught-error/,
            /defects\.ts:12\t.*no-dupe-else-if/,
            /defects\.ts:13\t.*no-constant-condition/,
            /defects\.ts:15\t.*no-unreachable/,
            /defects\.ts:19:.*no-floating-promises/,
            /defects\.ts:22:.*no-misused-promises/,
            /defects\.ts:26:.*no-unnecessary-type-assertion/,
            /defects\.ts:30:.*switch-exhaustiveness-check/,
        ]
    ) assert.match(defects.output, pattern, defects.output);
    assert.equal(staged(), "");

    write(
        "clean.ts",
        [
            "export function loops(): number {",
            "    for (;;) { return 1; }",
            "}",
            'type Mode = "fast" | "safe";',
            "export function completeSwitch(mode: Mode): number {",
            '    switch (mode) { case "fast": return 1; case "safe": return 2; }',
            "}",
        ].join("\n"),
    );
    write(
        "clean.js",
        [
            "export function loops() {",
            "    while (true) { return 1; }",
            "}",
        ].join("\n"),
    );
    const clean = stage("clean.ts", "clean.js");
    assert.equal(clean.code, 0, clean.output);
});

test("node:test registrations pass floating-promise checks while dropped promises and focused tests block", (t) => {
    const { write, stage } = fixture(t);
    write(
        "ok.test.ts",
        [
            'import test, { describe, it } from "node:test";',
            'test("async top-level", async () => {',
            "    await Promise.resolve(1);",
            "});",
            'describe("suite", () => {',
            '    it("async case", async () => {',
            "        await Promise.resolve(2);",
            "    });",
            "});",
            'test("parent", async (t) => { await t.test("child", () => {}); });',
        ].join("\n"),
    );
    const ok = stage("ok.test.ts");
    assert.equal(ok.code, 0, ok.output);

    write(
        "bad.test.ts",
        [
            'import test from "node:test";',
            'test.only("focused dot only", () => {});',
            'test("focused option", { only: true }, () => {});',
            'test("dropped promise inside test", async () => {',
            "    Promise.resolve(1);",
            "});",
            'test("parent", (t) => {',
            '    t.test("dropped child", () => {});',
            "});",
        ].join("\n"),
    );
    const bad = stage("bad.test.ts");
    assert.equal(bad.code, 1, bad.output);
    assert.match(bad.output, /bad\.test\.ts:2\t.*focused/);
    assert.match(bad.output, /bad\.test\.ts:3\t.*focused/);
    assert.match(bad.output, /bad\.test\.ts:5:.*no-floating-promises/);
    assert.match(bad.output, /bad\.test\.ts:8:.*no-floating-promises/);
});
