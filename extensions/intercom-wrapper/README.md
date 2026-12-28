# Intercom commands

Use `/handover` to [start a linked child session](../handover/README.md). Use `/intercom-handover` to send a summary and next task to another session through [pi-intercom](https://github.com/nicobailon/pi-intercom).

Add this entry to the `packages` array in `~/.pi/agent/settings.json`:

```json
{ "source": "npm:pi-intercom", "extensions": [] }
```

Pi installs the package and loads its skills. The empty `extensions` list lets this wrapper load Intercom once and rename its command. Run `pi update npm:pi-intercom` to update the package, then `/reload` in Pi.
