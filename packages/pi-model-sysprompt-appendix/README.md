# Model system-prompt appendix for Pi (`pi-model-sysprompt-appendix`)

Adds a per-model "appendix" to Pi's system prompt as a `<model_context>` section.

Useful for model-specific calibration (e.g. adding model-targeted rules or identity steering).

## Install

From npm:

```bash
pi install npm:pi-model-sysprompt-appendix
```

From the dot314 git bundle (filtered install):

Add to `~/.pi/agent/settings.json` (or replace an existing unfiltered `git:github.com/w-winter/dot314` entry):

```json
{
  "packages": [
    {
      "source": "git:github.com/w-winter/dot314",
      "extensions": ["extensions/model-sysprompt-appendix/index.ts"],
      "skills": [],
      "themes": [],
      "prompts": []
    }
  ]
}
```

## Configuration

Edit `~/.pi/agent/extensions/model-sysprompt-appendix/config.json`.

### Fields

| Field | Type | Description |
|-------|------|-------------|
| `includeModelLine` | `boolean` (optional) | If `true` and a `models` key matches the current model, adds an `Active model: provider/id` line before the appendix text. Default: `false`. |
| `default` | `string` (optional) | Appendix text for models that match no `models` key. |
| `models` | `object` (optional) | Map of `provider/model-id` keys or patterns to model-specific appendix text. Takes priority over `default`. |

### Patterns

A `models` key is either an exact `provider/model-id` or a pattern in which `*` matches any run of characters, including `/`. For example, `*/claude-opus-4-5` matches that model from any provider, and `openai-codex/gpt-*` matches every `openai-codex` model whose ID starts with `gpt-`.

Each model gets the text of one key. An exact key wins over any pattern. Among matching patterns, the one with the most characters other than `*` wins, and a tie goes to the key listed first. You can therefore give a whole model family one text and override it for particular models.

### Example

```json
{
  "includeModelLine": true,
  "default": "Always use `trash` instead of `rm` for deletions.",
  "models": {
    "*/claude-*": "Do not write with mannered prose.",
    "*/claude-*-5-6": "Do not write with mannered prose. Always delegate scientific research work to other models.",
    "openai-codex/gpt-6.1-sol": "Default to one decisive path (no fallback/legacy/dual-mode)."
  }
}
```

#### How this works

With the config above:

- **Any Claude 5.6 model**, such as `pi-claude/claude-opus-5-6`, gets:
  ```markdown
  # Model Context
  Active model: pi-claude/claude-opus-5-6
  Do not write with mannered prose. Always delegate scientific research work to other models.
  ```

- **Any other Claude model**, such as `anthropic/claude-opus-5-5`, gets:
  ```markdown
  # Model Context
  Active model: anthropic/claude-opus-5-5
  Do not write with mannered prose.
  ```

- **GPT-6.1 Sol through the `openai-codex` provider** (`openai-codex/gpt-6.1-sol`) gets:
  ```markdown
  # Model Context
  Active model: openai-codex/gpt-6.1-sol
  Default to one decisive path (no fallback/legacy/dual-mode).
  ```

- **Any other model**, including GPT-6.1 Sol through another provider, gets:
  ```markdown
  # Model Context
  Always use `trash` instead of `rm` for deletions.
  ```

**Important**: Texts do not combine. A more specific key replaces a broader one, and `default` applies only when no `models` key matches. To give a model both its own text and the broader text, repeat the broader text in the model's entry, as the `*/claude-*-5-6` entry does.

### Older config file name

If `config.json` does not exist, the extension reads `model-sysprompt-appendix.json` from the same folder, with per-model text under an `exact` key instead of `models`. Support for that file ends in version 1.0.0. To switch, rename the file to `config.json` and rename its `exact` key to `models`.

## Usage

- Command: `/model-sysprompt-appendix reload`
- Command: `/model-sysprompt-appendix status`

Changes apply on the next agent turn (the appendix is injected on `before_agent_start`).
