import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import intercom from "../../npm/node_modules/pi-intercom/index.ts";

export default function (pi: ExtensionAPI) {
  return intercom({
    ...pi,
    registerCommand(name, options) {
      if (name !== "handover") return pi.registerCommand(name, options);
      pi.registerCommand("intercom-handover", {
        ...options,
        description: options.description?.replaceAll("/handover", "/intercom-handover"),
      });
    },
  });
}
