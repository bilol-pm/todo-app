# Smart Task Scheduler

A Telegram Mini App for tasks. It shows the most important tasks first and sends reminders in Telegram. It runs on Cloudflare, so your computer does not need to be on.

<img src="docs/mini-app.jpg" alt="Task list in the Mini App" width="300">

## Features

- Add, edit, finish and delete tasks
- One card per task, with a colored bar for high, medium or low priority
- Sorted by priority, then by deadline
- Telegram reminders with a "Mark done" button
- Each person sees only their own tasks, using their Telegram account
- Light and dark theme with a sun and moon switch
- English, Russian and Uzbek, in the app and in the bot messages

## How it works

```
Telegram Mini App (frontend/)  ->  Cloudflare Worker in Python (backend/worker/)  ->  D1 database
Cloudflare Cron, every 5 minutes  ->  finds due reminders  ->  Telegram bot message
```

| Path | What it is |
|---|---|
| `frontend/` | The page: HTML, CSS and JavaScript |
| `backend/worker/entry.py` | API, bot and reminders |
| `backend/worker/logic.py` | Login check, task rules and order |
| `frontend/texts.js`, `backend/worker/texts.py` | Texts in the three languages |
| `backend/migrations/` | Database tables |
| `scripts/setup_bot.py` | Connects the bot to the deployed app |
| `tests/` | Tests for `logic.py`, and `api_check.py` for the whole server |
| `wrangler.jsonc` | Cloudflare settings |

The first versions of this project are still in `backend/`: the command-line app (`main.py`, `scheduler.py`) and the FastAPI server (`server.py`). The Mini App does not use them.

## Run on your computer

You need Node.js and Python. Copy `.dev.vars.example` to `.dev.vars`, then:

```
npm install
npm run db:local
npm run dev
```

Open http://localhost:8787. Run the tests with `npm test`, and check the whole server with `npm run test:api`.

## Deploy

1. In Telegram, open @BotFather, send `/newbot` and keep the token private.
2. Sign in to Cloudflare: `npx wrangler login`
3. Create the database: `npx wrangler d1 create smart-task-scheduler`. Put the `database_id` it prints into `wrangler.jsonc`.
4. Create the tables: `npm run db:remote`
5. Upload the app: `npm run deploy`. It prints the app address.
6. Save the bot token on Cloudflare: `npx wrangler secret put BOT_TOKEN`
7. Connect the bot: `python scripts/setup_bot.py`

After later changes, only `npm run deploy` is needed, plus `npm run db:remote` if you added a migration.

## API

Every request needs the header `Authorization: tma <Telegram initData>`.

| Method | Path | Description |
|---|---|---|
| GET | `/api/tasks` | List your tasks by priority and deadline |
| POST | `/api/tasks` | Create a task |
| PUT | `/api/tasks/{id}` | Update a task |
| DELETE | `/api/tasks/{id}` | Delete a task |
| PUT | `/api/language` | Set the language of bot messages: `{"lang": "uz"}` |

```json
{"title": "Buy milk", "description": "2 liters", "priority": 1, "due_at": 1800000000, "remind_before": 15}
```

`priority` is 1 (high) to 3 (low). `due_at` is in Unix seconds and `remind_before` is in minutes.
