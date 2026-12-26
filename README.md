# Factory board

A side pane for Claude Code that shows every job you have running as a track, a bit like a train line. You can see which stage each job has reached, which ones are stuck, and which ones are waiting for you.

- Projects with a job that needs you come first, then stuck, moving, waiting, and the ones with no news.
- A light runs along the track while a job is being worked on. It stays still if you have reduced motion turned on.
- Stages that need your OK are diamonds. The rest are circles.
- The board rereads your jobs every 5 seconds, and the header says if it has stopped updating.

The Claude desktop app draws the tracks. The terminal shows the same jobs in words.

## Install

At the prompt of a terminal session:

```
/plugin install factory-board --marketplace Mythicc123/factory-board
```

From a shell:

```bash
claude plugin install factory-board --marketplace Mythicc123/factory-board
```

In the desktop app, click + next to the prompt box, then Plugins, Add marketplace with `Mythicc123/factory-board`, then Add plugin.

Type `/board` to open it.

## Add a job

The board only reads jobs, so it is empty until something writes one. Each job is a JSON file in `~/.claude/work/goals`, and its name needs two hyphens in a row, such as `website--new-menu.json`:

```json
{
  "project": "Website",
  "job": "New menu page",
  "doing": "Adding the photos",
  "stages": [
    { "name": "Planned", "done": true },
    { "name": "Built", "done": false },
    { "name": "Live", "done": false }
  ],
  "updatedAt": "2026-12-26T09:00:00Z"
}
```

You can ask Claude to write these files and keep them up to date as it works.

`project`, `job` and `stages` are required. Set `updatedAt` each time the job changes: after three hours without a change, a moving job shows as "No news". These fields are optional:

| Field | What it does |
| --- | --- |
| `question` | Marks the job "Your turn" and shows the question. `by` adds a deadline. |
| `stuck` | Marks the job "Stuck" and shows why. `until` says when it frees up. |
| `waitingFor` | Marks the job "Waiting" and shows who or what for. `until` works here too. |
| `gates` | A list of the stage names that need your OK. |
| `chat` | `{ "id": "local_…", "name": "…" }`, a desktop app chat. Adds an "Open chat" button. |
| `closed` | `{ "at": "<time>", "why": "done" }` takes the job off the board. |

A job also leaves the board when all its stages are done.

## What it reads

Besides the job files, the board reads Claude Code's own session records and chat transcripts in `~/.claude`, to show what a moving job is doing right now. All of that happens on your computer. The mod makes no network requests.

## Licence

Copyright 2026 Meeko Estores.

You can install and use this for noncommercial purposes. You can't share copies of it, change it, or build something new from it. The full terms are in [LICENSE.md](LICENSE.md) (PolyForm Strict 1.0.0). For anything else, ask me first by opening an issue.
