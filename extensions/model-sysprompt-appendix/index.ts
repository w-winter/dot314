import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";

type SysPromptAppendixConfig = {
  // `provider/model-id` patterns, where `*` matches any run of characters, mapped to appendix text
  models: Record<string, string>;
  // appendix text for models that match no `models` key
  default: string;
  // adds an "Active model: ..." line only when a `models` key matches
  includeModelLine: boolean;
};

type LoadedConfig = { path: string | undefined; config: SysPromptAppendixConfig };

const ModelTexts = Type.Record(Type.String(), Type.String());
const ConfigFile = Type.Object({
  includeModelLine: Type.Optional(Type.Boolean()),
  default: Type.Optional(Type.String()),
  models: Type.Optional(ModelTexts),
});
// Versions 0.1.x of pi-model-sysprompt-appendix read only model-sysprompt-appendix.json, with an `exact` key in
// place of `models`. That file is read only when config.json is absent, so existing installs keep working.
const LegacyConfigFile = Type.Object({
  includeModelLine: Type.Optional(Type.Boolean()),
  default: Type.Optional(Type.String()),
  exact: Type.Optional(ModelTexts),
});

const CONFIG_FILE = "config.json";
const LEGACY_CONFIG_FILE = "model-sysprompt-appendix.json";

function getAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
}

function readConfigFile<T extends TSchema>(configPath: string, schema: T): Static<T> {
  const value: unknown = JSON.parse(fs.readFileSync(configPath, "utf-8"));
  if (Value.Check(schema, value)) return value;
  const problems = Value.Errors(schema, value).map((error) => `${error.instancePath || "/"} ${error.message}`);
  throw new Error(`Invalid model-sysprompt-appendix config at ${configPath}: ${problems.join("; ")}`);
}

function toConfig(file: Static<typeof ConfigFile>): SysPromptAppendixConfig {
  return { models: file.models ?? {}, default: file.default ?? "", includeModelLine: file.includeModelLine ?? false };
}

function loadConfig(configDir: string): LoadedConfig {
  const configPath = path.join(configDir, CONFIG_FILE);
  if (fs.existsSync(configPath)) return { path: configPath, config: toConfig(readConfigFile(configPath, ConfigFile)) };

  const legacyPath = path.join(configDir, LEGACY_CONFIG_FILE);
  // compat-ok: 0.1.x installs keep model-sysprompt-appendix.json with an `exact` key. Delete in 1.0.0.
  if (fs.existsSync(legacyPath)) {
    const { exact, ...settings } = readConfigFile(legacyPath, LegacyConfigFile);
    return { path: legacyPath, config: toConfig({ ...settings, models: exact }) };
  }

  return { path: undefined, config: toConfig({}) };
}

function matchesPattern(pattern: string, modelKey: string): boolean {
  const escapedPattern = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escapedPattern.replace(/\*/g, ".*")}$`).test(modelKey);
}

function countLiteralCharacters(pattern: string): number {
  return pattern.replaceAll("*", "").length;
}

/**
 * Returns the `models` key that applies to `modelKey`: the exact key if present, otherwise the matching
 * wildcard pattern with the most non-`*` characters. Ties go to the pattern listed first.
 */
function findModelKey(models: Record<string, string>, modelKey: string): string | undefined {
  if (Object.hasOwn(models, modelKey)) return modelKey;

  let bestPattern: string | undefined;
  for (const pattern of Object.keys(models)) {
    if (!pattern.includes("*") || !matchesPattern(pattern, modelKey)) continue;
    if (bestPattern === undefined || countLiteralCharacters(pattern) > countLiteralCharacters(bestPattern)) {
      bestPattern = pattern;
    }
  }
  return bestPattern;
}

export default function (pi: ExtensionAPI) {
  const configDir = path.join(getAgentDir(), "extensions", "model-sysprompt-appendix");
  let loaded = loadConfig(configDir);

  pi.registerCommand("model-sysprompt-appendix", {
    description: "Model-aware system prompt appendix (reload/status)",
    handler: async (args, ctx) => {
      const cmd = args.trim();
      if (cmd === "reload") {
        loaded = loadConfig(configDir);
        ctx.ui.notify(`Reloaded ${loaded.path ?? `${configDir} (no config file)`}`, "info");
        return;
      }
      if (cmd === "status") {
        const modelKey = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "";
        const matchedKey = modelKey ? findModelKey(loaded.config.models, modelKey) : undefined;
        const match = matchedKey === undefined ? "default" : `key ${matchedKey}`;
        ctx.ui.notify(
          `Model: ${modelKey || "(no model)"} | match: ${match} | config: ${loaded.path ?? "(none)"}`,
          "info",
        );
        return;
      }
      ctx.ui.notify("Usage: /model-sysprompt-appendix reload | /model-sysprompt-appendix status", "info");
    },
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const { config } = loaded;
    const modelKey = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "";
    const matchedKey = modelKey ? findModelKey(config.models, modelKey) : undefined;

    const syspromptAppendix = matchedKey === undefined ? config.default : config.models[matchedKey];

    const modelLine =
      config.includeModelLine && matchedKey !== undefined
        ? `Active model: ${modelKey}\n`
        : "";

    if (!syspromptAppendix && !modelLine) return;

    // A section rather than a returned systemPrompt, which would replace the whole prompt and drop other extensions' sections.
    event.systemPromptOptions.sections.model_context = `# Model Context\n${modelLine}${syspromptAppendix}`.trimEnd();
  });
}
