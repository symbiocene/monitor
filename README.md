# Sundial

An independent hourly reading of Claude. It answers one question with data: does Claude's answer quality or speed change with the time of day?

Sundial is not affiliated with Anthropic.

## How it works

Every hour, at 17 minutes past, a scheduled job:

1. asks Claude the same 12 questions through Claude Code's headless mode (`claude -p`), with tools switched off and the effort setting pinned;
2. grades each answer with plain code, since every question has one exact answer;
3. appends one line per answer to `data/runs/<date>.jsonl`;
4. rebuilds `site/data/summary.json` and publishes the site.

The site compares each hour of the week with the model's own average, sets each weekday's peak hours against the quiet hours of the same day, and reports the result with its 95% interval.

## What it costs

No API bill. The probe signs in with your Claude plan's own token, so each reading draws on the plan's usage allowance. GitHub runs the schedule and hosts the page on its free tier for public repositories.

A reading is 12 questions per model. At one model and one reading an hour that is 288 questions a day. If that eats too much of your plan, edit `sundial.config.json`: lower `effort`, list fewer `suite.families`, or change the schedule in `.github/workflows/reading.yml` to every two hours (`17 */2 * * *`). A reading that hits the plan's limit stops early and is left out of the results.

Check Anthropic's terms for your plan before running this on a schedule.

## Set it up

1. Create a **public** GitHub repository and push this folder to its `main` branch.
2. On your own computer, run `claude setup-token` and copy the token it prints. It lasts one year.
3. In the repository, open Settings, Secrets and variables, Actions, and add a repository secret named `CLAUDE_CODE_OAUTH_TOKEN` with that token.
4. Open Settings, Pages, and set the source to **GitHub Actions**.
5. Open the Actions tab, pick **Hourly reading**, and run it once by hand. From then on it runs every hour.

The site ships with simulated sample data and a banner that says so. The first real reading replaces it.

Optional:

- Put the repository's address in `repoUrl` in `sundial.config.json` so the site links to it.
- Add models to `models`. Use full model names, because aliases such as `sonnet` move when a new model ships.
- Run `npm run calibrate` once on your own computer. It asks 108 questions and picks, for each kind of question, the difficulty where the model is right about half the time. Those questions show a change most clearly.

## Run it on your own computer

```
npm test             # check the code
npm run probe:dry    # print the questions and their answers, call nothing
npm run probe        # take one reading with your local Claude Code login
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
| `probe/run.mjs` | One reading |
| `probe/calibrate.mjs` | Finds the rungs near a 50% pass rate |
| `scripts/aggregate.mjs` | Turns the answer log into the summary the site reads |
| `scripts/fetch-status.mjs` | Copies Anthropic's public status feed for the timeline |
| `scripts/simulate.mjs` | Simulated sample data, flagged as such |
| `site/` | The page: `index.html`, `app.css`, `app.js`, no build step |
| `.github/workflows/reading.yml` | The hourly schedule and the deploy |

## Reading the results honestly

- One account, one data centre, Claude Code's headless mode. The chat apps add their own instructions and may behave differently.
- Puzzles stand in for real work.
- Small effects need time. With 12 questions an hour, one week can detect a gap of about seven points between peak and quiet hours, and a month about four.
- Speed is output tokens divided by the whole reply time, so it includes the wait before the first token.
- Changing the question set, the effort or the model starts a new series. The question set's version is stored with every answer.

## Licence

MIT. Claude is a trademark of Anthropic, PBC.
