# Part 1: The extension and the rules engine

This guide is for the team member presenting the browser side of PermissionSpy: how the extension sees what a page does, how the rule-based score works, and the security decisions behind both. Read it with the code open. Every claim points to a file.

## 1. The one-minute version

PermissionSpy is a Manifest V3 Chrome extension.

1. A small script runs **inside every page before the page's own code**. It wraps the three browser APIs that trigger permission prompts: geolocation, camera/microphone (`getUserMedia`) and notifications.
2. Whenever the page calls one of them, we record the call and whether the user had just clicked. Then we call the real function, so the page works normally.
3. When you open the popup, a second script reads:
   - the permission **states** from the browser itself;
   - the third-party domains the page loaded;
   - the page text;
   - the privacy-policy link.
4. The popup turns this evidence into a 0–100 score. Every point comes with a plain-language reason.

## 2. Files to know

| File | What it does |
|---|---|
| [manifest.json](../extension/manifest.json) | Declares the extension: permissions `storage` + `activeTab`, two content scripts, the popup, the service worker, the CSP |
| [src/content/hooks-main.js](../extension/src/content/hooks-main.js) | Runs in the page's own JavaScript world (MAIN) and wraps the APIs |
| [src/content/collector.js](../extension/src/content/collector.js) | Runs in the extension's isolated world; collects evidence; answers the popup |
| [src/shared/evidence.js](../extension/src/shared/evidence.js) | Validates the hook's messages; summarises them as requested / without click / used |
| [src/background/service-worker.js](../extension/src/background/service-worker.js) | Keeps iframe events per tab; stores the opt-in baseline |
| [src/engine/rules.js](../extension/src/engine/rules.js) | Rules R1–R5 |
| [src/engine/risk.js](../extension/src/engine/risk.js) | Combines rules and ML parts with caps; levels; configurations C0–C4 |
| [src/engine/domains.js](../extension/src/engine/domains.js) | Tracker matching against EasyPrivacy |
| [src/popup/](../extension/src/popup/) | The pipeline (`report.js`) and the UI (`popup.js`) |
| [test/engine.test.js](../extension/test/engine.test.js), [e2e/controlled.test.js](../extension/e2e/controlled.test.js) | Unit tests and the real-browser test on pages A–C |

## 3. How it works, step by step

### 3.1 Two "worlds"

Chrome runs content scripts in an **isolated world**. They share the page's DOM but not its JavaScript variables. That is safe, but it means an isolated script cannot change the page's `navigator.geolocation`. So we use two scripts:

- **`hooks-main.js` runs in the MAIN world** (`"world": "MAIN"` in the manifest). It can replace `Geolocation.prototype.getCurrentPosition` and the others, but it has no access to `chrome.*` APIs. It reports with `window.postMessage`.
- **`collector.js` runs in the isolated world.** It listens for those messages and can use `chrome.runtime`.

Both run at `document_start`, before any page script. Otherwise the page could call the API before we wrap it.

### 3.2 The wrapper (hooks-main.js)

For `getUserMedia` the wrapper:

1. posts `{kind: 'request', api: 'getUserMedia', audio, video, gesture}`, where `gesture = navigator.userActivation.isActive` (true right after a click or key press);
2. calls the original function and **returns the original promise unchanged**;
3. on a *side branch* of that promise, posts `{kind: 'result', ok: true}` if it resolves. This is how we know the camera or microphone was actually **used**, not just requested.

Everything is in `try/catch`, because a bug here must never break a website.

### 3.3 Requested vs granted vs used

The proposal insists these are kept separate, and the popup shows them separately:

| Term | Source | Example wording |
|---|---|---|
| Granted | `navigator.permissions.query()`: the browser's own setting | "Camera access is already granted to this site." |
| Requested | Our hook saw the call | "This page asked for microphone access (not granted)." |
| Without a click | Hook saw the call while `userActivation.isActive` was false | "It asked for location access without any click from you." |
| Used | The call succeeded (hook's result message) | Shown as "Used" in the table |

On test page B the browser auto-denied every prompt. The **state** was "Blocked", yet the page had **requested** three permissions without a click. A tool that only read states would have called it clean.

### 3.4 Third parties and trackers

The collector reads `performance.getEntriesByType('resource')`, the browser's list of every file the page loaded. It reduces each URL to its *registrable domain* with the `tldts` library (`cdn.example.co.uk` → `example.co.uk`) and drops the page's own domain. Then each domain is checked against the EasyPrivacy list. `domains.js` walks up parent domains (`a.b.tracker.com` → `b.tracker.com` → `tracker.com`).

We say "contacts N third-party domains", never "is tracking you". A CDN serving a font is a third party but not a tracker.

### 3.5 The rules

[rules.js](../extension/src/engine/rules.js):

| ID | Signal | Points |
|---|---|---|
| R1 | Granted: camera 20, microphone 20, location 15, notifications 8. Half if only requested. | up to 20 each |
| R2 | Requested without a click | 10 each |
| R3 | Camera + microphone + location all granted | 10 |
| R4a | Third-party domains | 1 each, max 10 |
| R4b | Known trackers | 3 each, max 15 |
| R5 | No HTTPS (localhost exempt) | 10 |

The whole rules part is **capped at 50**. The ML parts have their own caps (25 + 15 + 10), so the total is at most 100. Levels: Low < 30 ≤ Medium < 60 ≤ High.

### 3.6 The popup pipeline

[report.js](../extension/src/popup/report.js) runs the same steps for the UI and for the evaluation:

1. `collectFromTab`: message the top frame's collector, add iframe events from the service worker, mark trackers.
2. `analyse(scan, config)`: run the ML layers that this configuration enables, then `assess()`.

The evaluation mode runs all five configurations on **the same** scan, so the comparison is fair.

## 4. Security decisions you should be able to defend

1. **Only `storage` and `activeTab`.** No `tabs`, no host permissions, no `webRequest`.
2. **The broad content-script match is the main trade-off.** Hooks must be present before the page runs, so the content scripts are registered on all sites, and Chrome warns "can read and change data on all websites". The alternative (inject only when the popup opens, using `activeTab`) would miss every request made at page load, which is exactly the suspicious case. We chose detection and documented the cost.
3. **Messages from the page are untrusted.** Any page script can `postMessage` a fake event. `parseHookMessage` accepts only the exact shape, copies only known fields and caps the count at 200. Permission *states* never come from the page.
4. **No `innerHTML` with page data.** Page titles and policy text are attacker-controlled; the popup uses `textContent`. The CSP `script-src 'self'` blocks inline scripts anyway.
5. **No network calls of our own, no remote code.** The only request is the cookieless, same-site policy fetch, made when the user opens the popup.

## 5. Likely examiner questions

**Why can't you just read permissions with `chrome.contentSettings`?**
That reads the user's *settings*, not what the page *did*. It also needs an extra permission. We get states from `navigator.permissions.query` inside the page, which needs no permission, and behaviour from the hooks.

**Can a malicious page fool your hooks?**
Yes, and we say so. It can forge messages, detect the wrapper with `Function.prototype.toString`, or grab an unwrapped function from a fresh iframe. Those attacks can hide *requests*, but the *granted* state comes from the browser and still counts (R1, R3).

**Why is `userActivation.isActive` a good signal?**
Browsers themselves require a recent click for some actions, such as opening pop-ups or fullscreen. A permission request at page load with no click is a known anti-pattern; Chrome even quiets notification prompts for such sites.

**Why cap the rules at 50?**
So that ML evidence is needed to reach High, and no single kind of signal dominates. Every point still has a reason attached.

**What happens on `chrome://` pages?**
Content scripts cannot run there by design. The popup says so.

**Does the extension slow pages down?**
The hooks are a few function wrappers. The collector reads resource timing only when asked. ML runs only in the popup.

**How do you know it works?**
`npm test` runs the unit tests. `npm run e2e` loads the real extension in Chromium and checks pages A–C. A has no events and scores Low everywhere. B has three requests without a click, is Medium on rules only and High once the necessity layer is on, and gets M2 from the policy check. C has at least 3 trackers separated from CDNs, stays Low until C3, and then M1 lifts it to Medium.

## 6. Demo checklist

1. `npm run serve`, then open `localhost:8080/a/`: Low, nothing flagged. Point at the permission table and the settings button.
2. Open `/b/` and block the prompts. The popup shows "Asked without a click" three times, the browser setting "Blocked", and the reasons with points.
3. Open the **Advanced** section and switch the engine to C0. The score drops to Medium: rules alone can't say "a recipe site doesn't need a microphone". That's the bridge to Part 2.
