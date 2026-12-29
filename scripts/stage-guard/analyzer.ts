import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";

export interface ComplexityInfo {
    metric: string;
    score: number;
    name?: string;
}

export interface Diagnostic {
    path: string;
    line: number;
    rule: string;
    severity: string;
    message: string;
    column?: number;
    endLine?: number;
    evidenceLines?: number[];
    previousReason?: (line: string) => boolean;
    complexity?: ComplexityInfo;
    alwaysInScope?: boolean;
}

export interface Input {
    dir: string;
    temp: string;
    paths: string[];
    signal: AbortSignal;
}

export interface Report {
    diagnostics: Diagnostic[];
    covers: (previous: string, current: string, rule: string) => boolean;
}

export interface Check {
    name: string;
    run: () => Promise<Report>;
}

export const tools = join(import.meta.dirname, "node_modules/.bin");

function parseJson<T>(source: string, text: string, schema: z.ZodType<T>): T {
    try {
        return schema.parse(JSON.parse(text));
    } catch (error) {
        if (error instanceof z.ZodError) error.message = source + ": " + z.prettifyError(error);
        if (error instanceof SyntaxError) error.message = source + ": " + error.message;
        throw error;
    }
}

export function readConfig<T>(file: string, schema: z.ZodType<T>): T {
    return parseJson(file, readFileSync(file, "utf8"), schema);
}

interface RunOptions {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
}

let outputSequence = 0;

// slop-scan can exit before flushing a pipe. A regular file also avoids subprocess buffer limits.
export async function analyzeRaw(
    input: Input,
    tool: string,
    args: string[],
    accept = [0],
    options: RunOptions = {},
) {
    const file = join(input.temp, basename(tool) + "-" + (++outputSequence) + ".out");
    const fd = openSync(file, "w");
    let stderr = "";
    let exitCode: number | null = null;
    try {
        const child = spawn(tool, args, {
            cwd: options.cwd ?? input.dir,
            env: options.env ?? process.env,
            signal: input.signal,
            stdio: ["ignore", fd, "pipe"],
        });
        if (!child.stderr) throw new Error("Missing stderr pipe for " + tool);
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
            stderr += chunk;
        });
        await once(child, "close");
        exitCode = child.exitCode;
        if (exitCode === null || !accept.includes(exitCode)) {
            throw new Error([child.signalCode ?? "exit " + exitCode, stderr.trim()].join(" "));
        }
    } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") {
            error.message += tool.startsWith(tools)
                ? ". Run npm ci in scripts/stage-guard."
                : ". Install " + tool + " on PATH. See scripts/stage-guard/README.md.";
        }
        throw error;
    } finally {
        closeSync(fd);
    }
    return { stdout: readFileSync(file, "utf8"), stderr, exitCode };
}

export async function analyze<T>(
    input: Input,
    tool: string,
    args: string[],
    schema: z.ZodType<T>,
    accept = [0],
) {
    const { stdout } = await analyzeRaw(input, tool, args, accept);
    return parseJson(basename(tool), stdout, schema);
}
