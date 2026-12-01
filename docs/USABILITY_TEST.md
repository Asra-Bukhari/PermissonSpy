# Usability check: task sheet and questionnaire

**Goal:** find out whether first-time users understand PermissionSpy's report well enough to act on it.

**Participants:** 5 classmates who have not used or seen PermissionSpy before.

**Time:** about 10 minutes per person.

**Status:** *pending. Results are filled in by the team after the sessions.*

## Facilitator setup (before each session)

1. Use a Chrome profile with PermissionSpy loaded (`extension/dist`) and pinned to the toolbar.
2. Run `npm run serve` in `extension/` so the controlled pages are available at `http://localhost:8080/`.
3. In the popup's **Advanced** section, set the engine to **C3** (the default).
4. Open `http://localhost:8080/b/` (the recipe blog) in a new tab. When Chrome shows permission prompts, click **Block** on each one, so every participant starts from the same state.
5. Have a stopwatch ready and a copy of the answer sheet below.

Do not explain what the tool does beyond the script below. If the participant asks a question, answer "What would you do if I weren't here?" and write the question down.

## Script (read aloud)

> "This is a browser extension that looks at websites and tells you about privacy risks. I'd like you to use it on the page that's open and answer three short questions. There are no wrong answers: we're testing the tool, not you. Please think aloud as you go."

## Tasks

Start the stopwatch when the participant first clicks the PermissionSpy icon.

| # | Task / question | Correct answer | Record |
|---|---|---|---|
| Q1 | "How risky does PermissionSpy think this page is, and what is the main reason?" | High (or the level shown). Any of: it asked for location/microphone/notifications without a click; a recipe site rarely needs the microphone/location; the policy doesn't mention location. | Correct / partly / wrong; time (s) |
| Q2 | "Did this page actually get access to your microphone?" | **No.** The setting is "Blocked"; the page only *asked* for it, and that was without a click. Tests whether the requested / granted / used distinction is understood. | Correct / wrong; time (s) |
| Q3 | "Suppose you wanted to stop this site from ever asking for your location. Show me how you would do that." | Clicks **Change these in Chrome's site settings** and finds Location on the settings page. | Completed / needed help / failed; time (s) |

Stop the stopwatch after Q3. Then ask the participant to fill in the questionnaire.

## Questionnaire (participant fills in)

On a scale from 1 (strongly disagree) to 5 (strongly agree):

| # | Statement | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|---|
| S1 | I understood why the page got its risk level. | | | | | |
| S2 | The reasons were written in plain language. | | | | | |
| S3 | I could tell the difference between a site *asking* for a permission and *having* it. | | | | | |
| S4 | I trusted the risk level. | | | | | |
| S5 | I would know how to change a site's permissions after using this. | | | | | |
| S6 | The popup showed too much information. | | | | | |

Open questions:

- O1. What, if anything, was confusing?
- O2. Would you keep this extension installed? Why or why not?

*Optional, if time allows:* the 10-item System Usability Scale (SUS), Brooke 1996. Score it with the standard formula: odd items (score − 1), even items (5 − score), sum × 2.5.

## Results (to be filled in by the team)

| Participant | Q1 | Q2 | Q3 | Total time (s) | S1 | S2 | S3 | S4 | S5 | S6 | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|
| P1 | | | | | | | | | | | |
| P2 | | | | | | | | | | | |
| P3 | | | | | | | | | | | |
| P4 | | | | | | | | | | | |
| P5 | | | | | | | | | | | |

**Summary to report in SECURITY_ANALYSIS.md §4.7:**
- correct answers per question (out of 5);
- median total time;
- median score per statement;
- recurring confusions, with direct quotes where useful.

With five participants, report counts ("4 of 5"), not percentages, and make no statistical claims.

## Consent and privacy

Tell participants that no personal data is recorded, only their answers and times, and that they can stop at any time. Do not use their own browser profile or accounts.
