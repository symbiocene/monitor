# Sundial

An independent monitor of Claude. It answers one question with data: does Claude's answer quality or speed change with the time of day?

Sundial is not affiliated with Anthropic.

## How it works

Every five minutes, 24 hours a day and seven days a week, a scheduled job:

1. asks each model the one question that is due, through Claude Code's headless mode (`claude -p`), with tools switched off. The set has 12 questions, so each is asked once an hour. Out of the box it probes Claude Fable 5.2 and Claude Sonnet 5.5;
2. grades the answer with plain code, since every question has one exact answer;
3. appends one line to `data/runs/<date>.jsonl` and commits it;
4. rebuilds the summary from the whole log and publishes the site.

A late or skipped run catches up on the questions it missed in that hour.

**Effort levels.** Each hour the 12 questions are dealt across the effort levels in `efforts` (low, medium and high by default) in a fresh random order. Every level is sampled around the clock, no question is tied to one level or one hour, and usage stays at one set an hour. Set `schedule.effortMode` to `every` to ask each question at every level each hour instead, at three times the usage.

**Around the clock.** There is no fixed "peak hours" window. Each hour, and each quarter of the day, is compared with the rest of the same day and averaged over days, so a model update or one bad day cannot tilt the result. Weekends are compared with weekdays, and every one of the 168 hours of the week is shown against the model's own average.

The site is a live console. It shows a 24-hour dial, the last 24 hours against the long-run average, a time series with 95% ranges, every hour of the week, each part of the day against the rest of that day, a breakdown by effort level, a per-question table and a feed of the latest answers. It checks for new data once a minute and flashes what changed.

## What it costs

No API bill. The probe signs in with your Claude plan's own token, so each question draws on the plan's usage allowance. GitHub runs the schedule and hosts the page on its free tier for public repositories.

The default settings are two models at 288 questions a day each, 576 in all, a third of them at high effort. Fable draws more of a plan's allowance than Sonnet. If that is too much, edit `sundial.config.json`: list one model, drop `high` from `efforts`, or list fewer `suite.families`. A question that hits the plan's limit is left out of the results, and a model your plan cannot use is skipped.

Check Anthropic's terms for your plan before running this on a schedule.

## Set it up

1. Create a **public** GitHub repository and push this folder to its `main` branch.
2. On your own computer, run `claude setup-token` and copy the token it prints. It lasts one year.
3. In the repository, open Settings, Secrets and variables, Actions, and add a repository secret named `CLAUDE_CODE_OAUTH_TOKEN` with that token.
4. Open Settings, Pages, and set the source to **GitHub Actions**.
5. Open the Actions tab, pick **Reading**, and run it once by hand. From then on it runs every five minutes.

The site ships with simulated sample data and a banner that says so. The first real answer replaces it.

Things to know:

- GitHub starts scheduled jobs late when it is busy, sometimes by ten minutes or more. The probe catches up, so each hour still gets its 12 questions.
- The answer log grows by one small commit every five minutes, about 105,000 commits a year. To commit less often, run the schedule hourly: set the cron to `17 * * * *` and `schedule.slotMinutes` to `60`, and each run asks the whole set at once.
- Put the repository's address in `repoUrl` in `sundial.config.json` so the site links to the raw data.
- Add models to `models`. Use full model names, because aliases such as `sonnet` move when a new model ships.
- Run `npm run calibrate` once on your own computer. It asks 108 questions and picks, for each kind of question, the difficulty where the model is right about half the time. Those questions show a change most clearly.

## Run it on your own computer

```
npm test             # check the code
npm run probe:dry    # print the questions and their answers, call nothing
npm run probe        # ask the whole set once with your local Claude Code login
npm run probe:slot   # ask only what is due in this five-minute slot
npm run aggregate    # rebuild site/data/summary.json from data/runs
npm run simulate     # write simulated sample data instead
npm run serve        # open http://localhost:4173
```

Node 22 or later. No dependencies.

## What is in the box

| Path | What it is |
| --- | --- |
| `probe/tasks.mjs` | The question generators: six kinds, six difficulty rungs each, all seeded |
| `probe/grade.mjs` | Reads the final `ANSWER:` line and compares it with the known answer |
| `probe/claude.mjs` | One headless Claude Code call, with timing and token counts |
| `probe/plan.mjs` | Which questions are due in the current slot of the hour |
| `probe/run.mjs` | One run of the probe |
| `probe/calibrate.mjs` | Finds the rungs near a 50% pass rate |
| `scripts/aggregate.mjs` | Turns the answer log into the summary the site reads |
| `scripts/fetch-status.mjs` | Copies Anthropic's public status feed for the site |
| `scripts/simulate.mjs` | Simulated sample data, flagged as such |
| `site/` | The console: `index.html`, `app.css`, `app.js`, no build step |
| `.github/workflows/reading.yml` | The five-minute schedule and the deploy |

## Reading the results honestly

- One account, one data centre, Claude Code's headless mode. The chat apps add their own instructions and may behave differently.
- Puzzles stand in for real work.
- Small effects need time. With 12 questions an hour, a quarter of the day can be told apart from the rest by about seven points after a week and about four after a month. A single hour, or a single effort level, needs several times longer.
- With 24 hours, four parts of the day and several effort levels all being compared, chance alone will make something stand out now and then. The site only calls an hour different when it clears a stricter bar than the usual 95%.
- Speed is output tokens divided by the whole reply time, so it includes the wait before the first token.
- The week grid colours an hour only as far as its gap from the average exceeds chance. A grey grid means no pattern.
- Changing the question set or the model starts a new series. The question set's version is stored with every answer.

## Licence

MIT. Claude is a trademark of Anthropic, PBC.
