- `encryption.json`: made by SimpleDiscordCrypt 1.7.5.0 with made-up keys
  (`node tests/run.mjs --make-vectors`).
- `servers.json`, `permissions.json`: made-up servers and who may do what in
  them, worked out by discord.py under dpytest. In `permissions.json` its extra
  rules (no sending without seeing, and so on) are off, as in Discord's own app.
