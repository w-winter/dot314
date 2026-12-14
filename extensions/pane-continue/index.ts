import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export default function (pi: ExtensionAPI): void {
  // Rex's REX_BLOCK names the pane like Orca's ORCA_PANE_KEY, and keeps its ID across restarts.
  const paneKey = process.env.ORCA_PANE_KEY || process.env.REX_BLOCK;
  const ownerPid = process.env.ORCA_PI_STATUS_OWNED;
  const selfPid = String(process.pid);
  if (!paneKey || (ownerPid && ownerPid !== selfPid)) return;
  // Orca clears this owner marker when it spawns a separate terminal pane; Rex starts each pane without it.
  process.env.ORCA_PI_STATUS_OWNED = selfPid;

  const paneHash = createHash("sha256").update(paneKey).digest("hex");
  const recordDir = join(getAgentDir(), "cache", "pane-continue");
  const recordFile = join(recordDir, paneHash);
  const launchToken = process.env.ORCA_PI_RESUME_TOKEN ?? "";
  let recordedSessionFile: string | undefined;

  function rememberSession(ctx: ExtensionContext): void {
    if (ctx.mode !== "tui") return;
    const sessionFile = ctx.sessionManager.getSessionFile();
    if (!sessionFile || sessionFile === recordedSessionFile || !existsSync(sessionFile)) return;

    mkdirSync(recordDir, { recursive: true, mode: 0o700 });
    const temporaryFile = `${recordFile}.${process.pid}.tmp`;
    // NUL separators preserve session paths containing whitespace or shell syntax.
    writeFileSync(temporaryFile, `${launchToken}\0${sessionFile}\0`, { mode: 0o600 });
    renameSync(temporaryFile, recordFile);
    recordedSessionFile = sessionFile;
  }

  pi.on("session_start", (_event, ctx) => rememberSession(ctx));
  pi.on("message_end", (_event, ctx) => rememberSession(ctx));
  pi.on("session_shutdown", (_event, ctx) => rememberSession(ctx));
}
