# Browser Pilot

Lets an AI agent control your real Chrome or Edge, with your tabs, profiles and logins. A browser extension carries out the actions, and a local [Playwright](https://playwright.dev) server gives the agent its tools over MCP.

## Set up

You need Node 20 or newer, and Chrome or Edge 125 or newer.

1. [Download the ZIP](https://github.com/mirzazaman/browser-pilot/archive/refs/heads/main.zip) and unpack it in your user folder, or `git clone https://github.com/mirzazaman/browser-pilot`. In that folder, run `npm install`, then `npm run setup`. It prints the exact paths to use.
2. In each browser profile you want to use, open `chrome://extensions` (in Edge, `edge://extensions`), turn on **Developer mode**, click **Load unpacked** and choose the `extension` folder.
3. Add the server to your agent. For Claude Code, run `npm run setup -- --claude` and start a new session.

That is all. The extension finds the agent by itself, every time. Keep this folder where it is, because Chrome loads the extension from it. If you move it, repeat steps 2 and 3.

## Use

Ask in plain words: "open my GitHub notifications in Chrome and summarise them". If several profiles are open, name the one you mean: "in my Work profile, …".

While an agent controls a tab, Chrome shows a "started debugging this browser" bar. Pressing **Cancel** on it pauses the agent. The toolbar button lets you:

- pause and resume everything
- see which tabs are controlled, and take one back
- name the profile
- block sites, such as your bank
- choose what agents may use. Cookies, site permissions, other extensions and clearing data are off at first.

## Tools

| Tool | What it does |
| --- | --- |
| `status`, `profiles` | Check the connection, open Chrome, list, choose or open a profile |
| `navigate` | Open a page and get an outline with a ref for every element |
| `act` | Click, fill, type, press, select, check, upload, drag, scroll, hover, wait. Many steps per call; returns only what changed |
| `snapshot`, `read_page`, `screenshot` | See the page as an outline (searchable), as Markdown, or as a picture |
| `dialog`, `evaluate`, `logs`, `emulate`, `save_pdf`, `cdp` | Answer dialogs, run JavaScript, see console and network, act as a phone, save a PDF, send raw DevTools commands |
| `tabs`, `windows` | Open, close, move, group, pin, mute, zoom, reopen |
| `bookmarks`, `history`, `downloads` | Search and manage |
| `cookies`, `browser_settings` | Off until you allow them |

Setting `CHROME_PILOT_ALLOW_CODE=1` for the server adds a `playwright` tool that runs any Playwright code. That code runs in Node with full access to your computer, so leave it off unless you need it.

## Limits

- Chrome does not let extensions control its own pages (`chrome://…`) or the Chrome Web Store. The agent can open them, but not read or click them.
- One tab can be controlled by one agent at a time, and not while DevTools-based extensions are using it.
- Uploads are limited to 45 MB per file.
- Incognito windows work only if you allow the extension there in `chrome://extensions`.

## Safety

- The server listens only on this computer (127.0.0.1, ports 17310 to 17319).
- The server puts a random key in `extension/pairing.json`. Both sides must prove they have it before anything happens, so websites and other programs cannot connect. Do not share that file.
- The pause button, blocked sites and permissions are enforced in the extension, not in the agent. Blocking covers tabs; a blocked site embedded as a frame inside another page can still be seen.
- A web page can contain text meant to trick an agent. Page content is marked as untrusted, but no marking is perfect, so watch what it does on important accounts.

## Store edition

`npm run store` builds the package for extension stores into `store/`, and [store/listing.md](store/listing.md) explains how to publish it for free. It is the same code with fewer permissions: no cookies, site permissions, other extensions, clearing data or reopening closed tabs, and bookmarks, history and downloads are off until the user switches them on. It cannot share a key file, so it asks the user to click Allow once per profile. Each store gives it an ID, which goes in `STORE_IDS` in `server/src/constants.js`.

## Privacy and licence

Nothing is sent to the developer. See the [privacy policy](docs/privacy-policy.html). Free to use under the [MIT licence](LICENSE).

## Development

`npm run store:images` redraws the store pictures. `npm test` runs everything against a throwaway Chrome profile. `HEADED=1` shows the windows. `CHROME_PATH` picks another Chrome.

```
extension/background.js   connection, tab control, enforcement of your settings
extension/chrome-api.js   the browser actions an agent may ask for
server/src/hub.js         finds profiles and picks the one in use
server/src/link.js        key check and messages
server/src/transport.js   makes the extension look like a browser to Playwright
server/src/pilot.js       tabs within one profile
server/src/actions.js     the steps of `act`
server/src/tools.js       the tools
```
