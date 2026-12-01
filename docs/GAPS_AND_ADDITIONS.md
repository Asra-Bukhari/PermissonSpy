# Gaps filled and additions

The proposal and implementation guide fix most of the design. This file lists every decision we made where they were silent, and every place we went beyond them, so each can be explained in the evaluation.

## Extension

| # | Gap or addition | What we did | Why |
|---|---|---|---|
| G1 | The guide's hooks record only *requests* | The hooks also record when a call **succeeds** (stream returned, success callback fired, notification permission granted) | The proposal requires keeping *requested*, *granted* and *used* separate. The browser gives "granted"; only the hook can see "used". |
| G2 | Requests made inside iframes | The collector also runs in all frames. Child frames forward validated events to the service worker, which keeps them per tab in `chrome.storage.session` | Each frame has its own `window`, so the top frame never sees an iframe's `postMessage`. |
| G3 | How untrusted hook messages are handled | Strict shape validation, only known fields copied, at most 200 events, re-validated in the worker (`shared/evidence.js`) | The page can forge messages (threat T1). |
| G4 | How the personal baseline gets data | When the user opts in, the top-frame collector sends a summary 5 s after load and the worker stores the hostname plus six counts | Recording only when the popup opens would take very long to reach the 50-page cold-start threshold. |
| G5 | R5 (no HTTPS) on test pages | `localhost` / `127.0.0.1` are not penalised | They are secure contexts used for the controlled pages; otherwise every controlled page would gain 10 points. |
| G6 | Tracker list licence | `build-trackers.mjs` (Node) fetches EasyPrivacy at build time, skips `$domain=`-restricted rules, retries on network errors | Same approach as the guide's Python script, but needs no Python just to build the extension. The list is never committed. |
| G7 | Popup injection risk | All page-derived text is rendered via `textContent` | Titles and policy text are attacker-controlled (threat T4). |
| G8 | Report caching | Cached per origin **and configuration**, without page text | Instant reopen without storing page content. |
| G9 | Evaluation driver | Instead of only a manual "developer button", the popup has an evaluation mode (`?tab=<id>&eval=1`) driven by Playwright (`scripts/run-scans.mjs`) | Every configuration sees an identical scan, and the 29-site run is repeatable. |
| G10 | Notification state cross-check | If `permissions.query({name:'notifications'})` fails, fall back to `Notification.permission` | Suggested in the guide's testing notes. |
| G11 | Policy fetch details | Max 2 MB, HTML/text only, `<li>` that wrap paragraphs skipped, duplicates removed, header/footer/nav/forms removed | Bounds latency and avoids counting the same text twice. |
| G12 | Settings shortcut | Verified that Chromium lets an extension open `chrome://settings/content/siteDetails?site=…` via `chrome.tabs.create`; the copy-address fallback is kept | Fallback in case a Chrome version blocks it. |

## Test set and evaluation

| # | Gap or addition | What we did |
|---|---|---|
| E1 | Which 30 sites | Three per category from the Tranco list (ID N2V3W, 1 Dec 2026), English homepages. Sites likely to block automation (reuters.com, etsy.com, walmart.com) and the login-walled x.com were avoided; a few hard cases (login walls, marketing pages, a text-light portal) were kept on purpose. See `eval/sites.csv`. |
| E2 | Site 2 excluded | theguardian.com stays in the fixed list but is excluded from automated scans at the team's request after the ClickFix encounter (SECURITY_ANALYSIS.md §6). Results are reported for 29 live sites. |
| E3 | Labels | One member rated each site's **overall risk** (low/medium/high) before seeing tool output. Because there is one rater and the labels are risk levels rather than categories, kappa is not computed; we compare the tool's level with the rating. Multi-rater labelling is future work. |
| E4 | Controlled page content | Written by us: A is a bicycle-history article, B a lemon-drizzle-cake recipe that requests three permissions at load, C a sleep-tips article that loads four analytics libraries (unconfigured, so they send no measurements) and five public CDN assets. |
| E5 | Cookie banners | Never clicked during scans (the protocol asks for one consistent rule). |
