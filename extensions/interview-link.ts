import { type ChannelListener, tracingChannel } from "node:diagnostics_channel";
import { readFileSync } from "node:fs";
import { Server } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hyperlink, stripTerminalSequences, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { Check } from "typebox/value";

const ENTRY = "interview-link";
type InterviewLink = { title: string; port: number };

const ListenEvent = Type.Object({ server: Type.Unknown() });
const LoopbackAddress = Type.Object({ address: Type.Literal("127.0.0.1"), port: Type.Integer() });
const registryPath = join(homedir(), ".pi", "interview-sessions.json");
const Registry = Type.Object({
	sessions: Type.Array(Type.Object({ title: Type.String(), url: Type.String() })),
});

function interviewAt(port: number): InterviewLink | undefined {
	const registry: unknown = JSON.parse(readFileSync(registryPath, "utf8"));
	if (!Check(Registry, registry)) throw new Error("Invalid interview registry");
	const prefix = `http://localhost:${port}/?session=`;
	const interview = registry.sessions.findLast(({ url }) => url.startsWith(prefix));
	if (interview) return { title: interview.title, port };
}

export default function (pi: ExtensionAPI) {
	pi.registerEntryRenderer<InterviewLink>(ENTRY, ({ data }, _options, theme) => {
		if (!data) return;
		const title = stripTerminalSequences(data.title).replace(/\s+/g, " ");
		const url = `http://localhost:${data.port}/`;
		const link = hyperlink(theme.fg("mdLink", theme.underline(url)), url);
		return new Text(theme.fg("accent", `Interview ready: ${title}`) + `\n${link}`, 0, 0);
	});

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		const calls = new Set<string>();
		const bound = tracingChannel("net.server.listen").asyncEnd;

		// pi-interview writes the shared registry in its listening callback. Match only ports this Pi process opened.
		const onBound: ChannelListener = (event) => {
			if (!Check(ListenEvent, event) || !(event.server instanceof Server)) return;
			const { server } = event;
			server.once("listening", () => {
				const address = server.address();
				if (!calls.size || !Check(LoopbackAddress, address)) return;
				try {
					const link = interviewAt(address.port);
					if (link) pi.appendEntry(ENTRY, link);
				} catch {
					ctx.ui.notify(`Could not show the interview link. Check ${registryPath}.`, "warning");
				}
			});
		};

		pi.on("tool_call", (event) => {
			if (event.toolName !== "interview") return;
			if (!calls.size) bound.subscribe(onBound);
			calls.add(event.toolCallId);
		});

		pi.on("tool_execution_end", (event) => {
			if (calls.delete(event.toolCallId) && !calls.size) bound.unsubscribe(onBound);
		});

		pi.on("session_shutdown", () => {
			calls.clear();
			bound.unsubscribe(onBound);
		});
	});
}
