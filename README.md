# SimpleBDCrypt

A [BetterDiscord](https://betterdiscord.app) plugin that encrypts your Discord
messages and files, so only people with the key can read them.

## Origins

This plugin is based on other people's work:

- **[SimpleDiscordCrypt](https://gitlab.com/An0/SimpleDiscordCrypt)** by An0.
  SimpleBDCrypt is a rewrite of it as a BetterDiscord plugin. It uses the same
  message format, key exchange and backups, so the two work together.
- **[DiscordCrypt](https://gitlab.com/leogx9r/DiscordCrypt)** by leogx9r, the
  original plugin that inspired SimpleDiscordCrypt.

## Status

Early and lightly tested. Keep a backup of your database.

## Install

Download `SimpleBDCrypt.plugin.js` from the
[releases](https://github.com/Levalicious/SimpleBDCrypt/releases) and put it in
BetterDiscord's plugins folder, then turn the plugin on in Discord's settings.

Or build it yourself. You need [Node.js](https://nodejs.org) and
[Yarn](https://yarnpkg.com).

```bash
yarn install
yarn build
```

This makes `SimpleBDCrypt.plugin.js`. Copy it to the plugins folder.

## Use

| To do this | Do that |
|---|---|
| Turn encryption on or off for a chat | Click the lock next to the chat's name |
| Open the menu | Right-click the lock |
| Pick a key | Use the list next to the lock |
| Trade keys with someone | Open a DM with them, then **Start Key Exchange** in the menu |
| Make a key for a server channel | **Create Group Key** in the menu |
| Share a key | Open a DM with the person, then **Share Keys** in the menu |
| Save an encrypted picture | Middle-click it |

The lock only affects what you send. Messages you have the key for are always
decrypted.

## Your database

Your keys are kept in a database on your computer. **If you lose it, you lose
access to your messages.**

- **Back it up** with **Export Database** in the menu. Ctrl+click it to get
  plain JSON instead.
- **Set a long password** with **Change Database Key**. Without one, anyone with
  the file has your keys. Short passwords are easy to guess.
- **Use one database.** On your other devices, import a copy and choose
  **Secondary**.

SimpleDiscordCrypt backups can be imported.

## Limits

With the lock on, these are blocked because they can't be encrypted:

- polls
- voice messages
- scheduled messages
- new forum posts

Stickers and slash commands are sent unencrypted. Each thread has its own lock,
which starts off.

Links to YouTube and Imgur in encrypted messages load previews from those sites.

## How it encrypts

Messages and files use AES-256-CBC. Keys are exchanged with ECDH on P-521. Both
are the same as in SimpleDiscordCrypt. Messages aren't signed, so a changed
message can't always be detected.

Servers listed in `src/blacklist.txt` are never encrypted.

## Development

```bash
yarn run check    # types
yarn lint         # oxlint
yarn build        # types, then SimpleBDCrypt.plugin.js
yarn test         # tests that a change could affect; needs a build
yarn test --all   # all tests
yarn test core    # only tests/core.test.ts
yarn bisect core  # which change since the last commit makes it fail
```

The tests run SimpleBDCrypt beside SimpleDiscordCrypt, so a change that stops
the two from understanding each other fails.

`yarn bisect core v0.0.1` looks at the changes since `v0.0.1` instead.

To release a version, set it in both `package.json` and `src/meta.txt`, commit,
then push a tag with the same number:

```bash
git tag -s v0.0.2 -m v0.0.2
git push origin v0.0.2
```

GitHub tests it and publishes the plugin file.

## License

[LGPL v3](LICENSE)
