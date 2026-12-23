# Publish Browser Pilot for free

Two free places, in this order:

1. **GitHub**: the download for Chrome users, and the server that everyone needs.
2. **Microsoft Edge Add-ons**: a real store with one-click install, for Edge users. [Registering is free](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/create-dev-account).

The Chrome Web Store charges a registration fee, so it is optional and last.

## 1. GitHub (done)

The repository is https://github.com/mirzazaman/browser-pilot and the privacy policy is at https://mirzazaman.github.io/browser-pilot/privacy-policy.html. Never publish `extension/pairing.json`: it is your private key, and `.gitignore` leaves it out.

Chrome users follow the README: download, `npm install`, `npm run setup`, then **Load unpacked**. They get every feature, with no Allow step.

## 2. Microsoft Edge Add-ons

1. Register at [Partner Center](https://partner.microsoft.com/dashboard/microsoftedge) with a personal Microsoft account, as an **Individual**. The country and account type cannot be changed later.
2. Click **Create new extension** and upload `browser-pilot-1.0.0.zip`.
3. **Find the extension's ID** in Partner Center. Put it in `STORE_IDS` in `server/src/constants.js`, for example `["abc…", process.env.CHROME_PILOT_STORE_ID]`, and push that to GitHub. Until then the store edition cannot connect, and the reviewer cannot test it. If no ID is shown before publishing, say so in the notes to the reviewer and add it as soon as it appears.
4. Fill in the pages with the texts below, then click **Publish**. Review [takes up to seven business days](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension).

**Availability:** Public, all markets

**Category:** Developer tools

**Description:**

> Browser Pilot lets an AI agent that runs on your computer use your browser for you, in the tabs and accounts you already have open.
>
> Ask your agent in plain words, such as "compare the prices in my open tabs" or "fill in this form with my details", and it can:
> • open pages and read them
> • click, type, choose options, upload files and scroll
> • take screenshots and organise tabs
> • use bookmarks, history and downloads, if you switch these on
>
> YOU STAY IN CONTROL
> • Nothing happens until you click Allow.
> • The browser shows a bar while a tab is being controlled.
> • Pause everything with one click, take back a single tab, or block sites such as your bank.
> • Withdraw your approval at any time.
>
> WHAT IT SHARES
> Browser Pilot sends the content of pages your agent works on, and the addresses and titles of your open tabs, to the Browser Pilot server program on your own computer. That program passes it to your agent, which may send it to the AI service it uses. The developer receives nothing.
>
> WHAT YOU NEED
> • The free Browser Pilot server on your computer: https://github.com/mirzazaman/browser-pilot
> • An AI agent that supports MCP, the Model Context Protocol
>
> Browser Pilot cannot control the browser's own settings pages or extension stores.

**Extension logo:** `logo-300.png`

**Small promotional tile:** `promo-440x280.png`

**Screenshots:** `screenshot-1.png`, `screenshot-2.png`, `screenshot-3.png`

**Single purpose:**

> Let an AI agent running on the user's own computer operate the user's browser on their behalf, after they approve it.

**Permission reasons:**

| Permission | Reason to paste |
| --- | --- |
| debugger | Core of the extension. It uses the Chrome DevTools Protocol to read a page's accessibility tree, take screenshots, and send real mouse and keyboard input to the tabs the user's agent works on. No other API can do this across frames and shadow DOM. The browser shows its debugging bar while it is in use. When the agent asks for it, short JavaScript expressions received from the user's own local server are evaluated in the page through this API; no code is fetched from the internet and none runs in the extension itself. |
| tabs | To list open tabs by title and address so the user can refer to them ("the tab with my invoice"), to open, close and arrange tabs, and to enforce the user's list of blocked sites. |
| tabGroups | Tabs opened by the agent are placed in one named group, so the user can see at a glance which tabs belong to it. |
| webNavigation | To notice when a tab the agent controls opens a pop-up or a link in a new tab, so the task can continue there. |
| storage | To save the user's settings, blocked sites and approval on this device. |
| alarms | To look for the local server again after the browser has put the extension's service worker to sleep. |
| bookmarks (optional) | Requested only when the user switches on Bookmarks. Lets the agent search and edit bookmarks when asked. |
| history (optional) | Requested only when the user switches on History. Lets the agent find a page the user visited earlier when asked. |
| downloads (optional) | Requested only when the user switches on Downloads. Lets the agent start a download and tell when it is finished. |
| Host permission 127.0.0.1 | To connect to the Browser Pilot server on the user's own computer. No other address is contacted. |

**Remote code:** choose **No**. Edge means code loaded from the internet, and the package loads none. The reason for `debugger` above openly explains the JavaScript that the user's own server can send.

**Data usage:** tick web history (tab addresses) and website content. If another category fits how you expect people to use it, tick that too: declaring more is safer than less.

**Privacy policy:** https://mirzazaman.github.io/browser-pilot/privacy-policy.html

**Notes for certification:**

> 1. Install Node 20 or newer. Download the server from https://github.com/mirzazaman/browser-pilot and run "npm install" in its folder.
> 2. Run "npx @modelcontextprotocol/inspector node server/index.js" and open the page it prints. This stands in for an AI agent.
> 3. Click Connect, then Tools, and run "navigate" with url "https://example.com".
> 4. Browser Pilot opens a window asking for approval. Click Allow. If the tool has already timed out, run it again.
> 5. The page opens in a new tab group and the tool returns its outline. Each element has a ref such as e6. Run "act" with steps [{"action":"click","target":"e6"}], using the ref of the link on the page, to see it click.
> 6. Click the toolbar button to see the controlled tab, Pause, blocked sites and Withdraw approval.

## 3. Optional, later: Chrome Web Store

Costs a one-time registration fee. The same zip, texts, screenshots and privacy policy work there. Add its Item ID to `STORE_IDS` as well. Two answers differ:

- **Remote code:** choose **Yes**, and explain that JavaScript expressions from the user's local server are evaluated through `chrome.debugger`, a use that Google's rules allow but want declared.
- **Privacy policy:** add this sentence, which Google asks for: "The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements."
