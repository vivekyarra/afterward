# Live log

This file records what really happened on live sites. Times are UTC.

## 2026-12-16

- **Deployed to Forge production** and installed on `one-atlas-qzsr.atlassian.net`.
- **Website released:** https://vivekyarra.github.io/afterward-site/
- **Bet #1 recorded, then launched.** Epic AFT-1: the install button at the top raises install clicks
  by 80%. It was accepted in the app before the PostHog flag `install-cta-top` was turned on, and the
  release *Website 1.0* was recorded in Jira. The window runs from 16 to 21 December.
- **Faults found by running it for real, and fixed the same day:** the Forge SQL module was not
  declared, so every screen failed; the settings page did not recognise itself; one query used a
  bound `LIMIT`; the flag's control group was counted as exposed; the next step for a release that
  raised bugs was wrong.
- **History imported:** 55 of 55 real releases: 20 within guardrail, 7 raised bug reports, 28 can't tell.
- **Agent tested:** 30 real answers, 29 passed. See `AGENT-EVAL.md`.
- **Bet #1, measurement corrected on day 1.** The first visitors showed that a click made before the flag
  answer arrives was not counted, and only for visitors without the new button. That would have favoured
  the change. Clicks are now counted per visitor, and the page asks again when the flag answer fails. The
  bet's target, window and design did not change. No click totals for either group had been looked at.
- **First visitors:** 52 by 16:08 India time, of whom 50 were placed in a group (32 without the button,
  18 with it). Most came from a college computer lab, so 49 of them share the same system, browser and
  screen size, on two networks. The analytics cannot tell identical lab computers apart from repeat
  visits on one computer; the lab is the project owner's account.

## Local development events (not live)

| Date | Event | Evidence |
|---|---|---|
| 2026-12-15/16 | Repository implementation, engine, backend, UI, connectors, docs | `npm run verify`, `npm run build:ui` |
| 2026-12-16 | Public Jira Dataset exported from the real Zenodo dump | `npm run dataset:export` log: 274,545 issues scanned, JRASERVER + CONFSERVER written |
| 2026-12-16 | Public backtest run over real release history | `docs/backtest/ledger.{md,html,json}`: 55 releases, 20 within guardrail, 7 raised, 28 can't tell |
| 2026-12-16 | Eval harness exercised in its honest empty state | `npm run eval` exits 1 with 0/30 real scenarios |

These are build and dataset events. They are not deployments and are not evidence of production use.

## Template for the first real deployment

Copy this block for each real event and fill it from the site's own logs. Do not pre-fill values.

```
### YYYY-MM-DD — <event>
- Site: https://<site>.atlassian.net
- App version / Forge app id:
- Action: forge deploy / forge install / release / first measurement
- Release or version: <project> <version>, released <date>
- Bet id / epic: <KEY>
- Verdict: <verdict> (<grade>) — effect <x>, 90% CI <lo> to <hi>
- Evidence: <Jira issue link, resolver log line, Ledger row>
- Operator:
```

## What must be true before a live row is added

1. The app was deployed and installed on the named site.
2. The release or go-live is a real event with a real date.
3. The verdict came from the deterministic engine on real data, not from a fixture.
4. The evidence link opens for someone else on the team.
5. The row includes misses and "Can't tell", not only hits.

If any of those is false, the row does not belong here.
