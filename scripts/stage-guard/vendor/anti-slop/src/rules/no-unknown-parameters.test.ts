import { RuleTester } from "oxlint/plugins-dev";

import { noUnknownParametersRule } from "./no-unknown-parameters.ts";

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });
const error = { messageId: "unknownParameter" };

tester.run("anti-slop/no-unknown-parameters", noUnknownParametersRule, {
  valid: [
    "function wrap(message: string, cause: unknown) { return new Error(message, { cause }); }",
    "function isUser(value: unknown): value is { id: string } { return Boolean(value); }",
    "function assertUser(value: unknown): asserts value is { id: string } { if (!value) throw new Error(); }",
    "function parseUser(raw: unknown): { id: string } { return { id: String(raw) }; }",
    "const decodeItem = (raw: unknown): string => String(raw);",
    "function validateConfig(raw: unknown): { ok: boolean } { return { ok: Boolean(raw) }; }",
  ],
  invalid: [
    { code: "function read(input: unknown) { return input; }", errors: [error] },
    { code: "function take(input: unknown): void {}", errors: [error] },
    { code: "function parseBad(raw: unknown): unknown { return raw; }", errors: [error] },
    { code: "function parseVoid(raw: unknown): void {}", errors: [error] },
    { code: "function parseAsyncBad(raw: unknown): Promise<unknown> { return Promise.resolve(raw); }", errors: [error] },
    { code: "function helper(raw: unknown): string { return String(raw); }", errors: [error] },
  ],
});
