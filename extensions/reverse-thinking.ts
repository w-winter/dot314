import { getSupportedThinkingLevels, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { persistentMode, restoreAstraGuard, setPersistent, supportsPersistent } from "./_shared/astra-persistent.ts";

export default function reverseThinkingShortcut(pi: ExtensionAPI) {
  restoreAstraGuard(pi);

  function cyclePersistent(ctx: ExtensionContext, direction: "forward" | "reverse"): boolean {
    // Without Pi Codex Provider, Astra keeps Pi's native cycle.
    if (!supportsPersistent(pi, ctx)) return false;
    const active = persistentMode(pi, ctx) !== "off";
    const forward = direction === "forward";
    const level = pi.getThinkingLevel();
    const atBoundary = forward ? level === "max" : level === "low" || level === "minimal";
    if (!active && !atBoundary) return false;
    try {
      if (active) {
        setPersistent(pi, ctx, "off");
        const next = forward ? "low" : "max";
        pi.setThinkingLevel(next);
        ctx.ui.notify(`Thinking: ${next}`);
      } else {
        setPersistent(pi, ctx, "astra");
      }
    } catch (error) {
      ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
    }
    return true;
  }

  // Pi reserves the forward shortcut. Handling it in the editor leaves picker shortcuts intact.
  pi.on("resources_discover", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    const previous = ctx.ui.getEditorComponent();
    ctx.ui.setEditorComponent((tui, theme, keybindings) => {
      const editor = previous ? previous(tui, theme, keybindings) : new CustomEditor(tui, theme, keybindings);
      const handleInput = editor.handleInput.bind(editor);
      editor.handleInput = data => {
        if (keybindings.matches(data, "app.thinking.cycle") && cyclePersistent(ctx, "forward")) return;
        handleInput(data);
      };
      return editor;
    });
  });

  pi.registerShortcut("shift+alt+tab", {
    description: "Cycle thinking level backward",
    handler: (ctx) => {
      if (cyclePersistent(ctx, "reverse")) return;
      const model = ctx.model;
      const levels: ModelThinkingLevel[] = model ? getSupportedThinkingLevels(model) : ["off"];

      const current = pi.getThinkingLevel();
      const currentIndex = Math.max(0, levels.indexOf(current));
      const previousIndex = (currentIndex - 1 + levels.length) % levels.length;

      pi.setThinkingLevel(levels[previousIndex]);
      ctx.ui.notify(`Thinking: ${levels[previousIndex]}`);
    },
  });
}
