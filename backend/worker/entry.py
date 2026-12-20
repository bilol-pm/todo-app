"""Cloudflare Worker: the API for the Mini App, the Telegram bot and the reminders."""
import hmac
import json
import time
from urllib.parse import urlsplit

from js import JSON
from pyodide.ffi import jsnull
from workers import Response, WorkerEntrypoint, fetch

from logic import (
    ValidationError,
    parse_task,
    reminder_text,
    sort_tasks,
    verify_init_data,
    webhook_secret,
)
from texts import BOT_TEXTS, pick_language

TASK_COLUMNS = "id, title, description, priority, done, due_at, remind_before"
MAX_OPEN_TASKS = 300
DONE_TASKS_SHOWN = 50
# The free plan allows 50 outgoing calls per run, and each reminder uses two.
REMINDERS_PER_RUN = 20
# The check runs every 5 minutes. Looking 4 minutes ahead stops reminders being late.
LOOK_AHEAD = 4 * 60
DAY = 24 * 60 * 60


class HttpError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


class Default(WorkerEntrypoint):
    # ---------- Web requests ----------

    async def fetch(self, request):
        try:
            path = urlsplit(request.url).path
            if path == "/telegram/webhook" and request.method == "POST":
                return await self.handle_bot_update(request)
            if path == "/api/tasks" or path.startswith("/api/tasks/"):
                return await self.handle_tasks(request, path)
            if path == "/api/language" and request.method == "PUT":
                return await self.save_language(request)
            raise HttpError(404, "Not found")
        except HttpError as error:
            return Response.json({"error": error.message}, status=error.status)
        except ValidationError as error:
            return Response.json({"error": str(error)}, status=422)

    async def handle_tasks(self, request, path):
        user_id = self.require_user(request)
        method = request.method

        if path == "/api/tasks":
            if method == "GET":
                return await self.list_tasks(user_id)
            if method == "POST":
                return await self.create_task(user_id, await self.read_json(request))
            raise HttpError(405, "Method not allowed")

        task_id = path.removeprefix("/api/tasks/")
        if not (task_id.isascii() and task_id.isdigit() and len(task_id) < 16):
            raise HttpError(404, "Task not found")
        if method == "PUT":
            return await self.update_task(user_id, int(task_id), await self.read_json(request))
        if method == "DELETE":
            return await self.delete_task(user_id, int(task_id))
        raise HttpError(405, "Method not allowed")

    def require_user(self, request):
        # For work on your own computer only: see .dev.vars.example.
        dev_user = getattr(self.env, "DEV_USER_ID", None)
        if dev_user and urlsplit(request.url).hostname in ("localhost", "127.0.0.1"):
            return int(dev_user)

        scheme, _, init_data = (request.headers.get("Authorization") or "").partition(" ")
        user_id = None
        if scheme == "tma":
            user_id = verify_init_data(init_data, self.bot_token(), int(time.time()))
        if user_id is None:
            raise HttpError(401, "Open the app from Telegram again")
        return user_id

    def bot_token(self):
        token = getattr(self.env, "BOT_TOKEN", None)
        if not token:
            raise HttpError(500, "BOT_TOKEN is not set on the server")
        return token

    async def read_json(self, request):
        try:
            return json.loads(await request.text())
        except ValueError:
            raise HttpError(400, "The request is not valid JSON")

    # ---------- Tasks ----------

    async def list_tasks(self, user_id):
        tasks = await self.query(
            f"""SELECT {TASK_COLUMNS} FROM tasks WHERE user_id = ?1 AND done = 0
            UNION ALL
            SELECT * FROM (SELECT {TASK_COLUMNS} FROM tasks WHERE user_id = ?1 AND done = 1
                           ORDER BY id DESC LIMIT {DONE_TASKS_SHOWN})""",
            user_id,
        )
        return Response.json(sort_tasks(tasks))

    async def create_task(self, user_id, data):
        task = parse_task(data)
        now = int(time.time())
        rows = await self.query(
            f"""INSERT INTO tasks (user_id, title, description, priority, done, due_at,
                                   remind_before, remind_at, reminded, created_at)
            SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
            WHERE (SELECT COUNT(*) FROM tasks WHERE user_id = ?1 AND done = 0) < {MAX_OPEN_TASKS}
            RETURNING {TASK_COLUMNS}""",
            user_id, task["title"], task["description"], task["priority"], task["done"],
            task["due_at"], task["remind_before"], task["remind_at"],
            self.too_late(task, now), now,
        )
        if not rows:
            raise HttpError(409, f"You have {MAX_OPEN_TASKS} open tasks. Finish or delete some first")
        return Response.json(rows[0], status=201)

    async def update_task(self, user_id, task_id, data):
        task = parse_task(data)
        # A changed reminder time makes the reminder active again.
        rows = await self.query(
            f"""UPDATE tasks SET title = ?1, description = ?2, priority = ?3, done = ?4,
                due_at = ?5, remind_before = ?6, remind_at = ?7,
                reminded = CASE WHEN remind_at IS ?7 THEN reminded ELSE ?8 END
            WHERE id = ?9 AND user_id = ?10
            RETURNING {TASK_COLUMNS}""",
            task["title"], task["description"], task["priority"], task["done"],
            task["due_at"], task["remind_before"], task["remind_at"],
            self.too_late(task, int(time.time())), task_id, user_id,
        )
        if not rows:
            raise HttpError(404, "Task not found")
        return Response.json(rows[0])

    async def delete_task(self, user_id, task_id):
        rows = await self.query(
            "DELETE FROM tasks WHERE id = ? AND user_id = ? RETURNING id", task_id, user_id
        )
        if not rows:
            raise HttpError(404, "Task not found")
        return Response.json({"deleted": task_id})

    @staticmethod
    def too_late(task, now):
        """1 if the deadline has already passed, so no reminder is needed."""
        return 1 if task["due_at"] is not None and task["due_at"] <= now else 0

    # ---------- Language ----------

    async def save_language(self, request):
        user_id = self.require_user(request)
        data = await self.read_json(request)
        lang = data.get("lang") if isinstance(data, dict) else None
        if not isinstance(lang, str) or lang not in BOT_TEXTS:
            raise HttpError(422, "This language is not supported")
        await self.query(
            """INSERT INTO users (user_id, lang) VALUES (?1, ?2)
            ON CONFLICT (user_id) DO UPDATE SET lang = ?2""",
            user_id, lang,
        )
        return Response.json({"lang": lang})

    async def bot_texts(self, person):
        """Texts in the language chosen in the app, or else the one set in Telegram."""
        rows = await self.query("SELECT lang FROM users WHERE user_id = ?", person["id"])
        return BOT_TEXTS[pick_language(rows[0]["lang"] if rows else None, person.get("language_code"))]

    # ---------- Telegram bot ----------

    async def handle_bot_update(self, request):
        received = request.headers.get("X-Telegram-Bot-Api-Secret-Token") or ""
        if not hmac.compare_digest(received.encode(), webhook_secret(self.bot_token()).encode()):
            raise HttpError(403, "Forbidden")

        update = await self.read_json(request)
        if "callback_query" in update:
            await self.finish_from_button(update["callback_query"])
        elif (update.get("message") or {}).get("chat", {}).get("type") == "private":
            message = update["message"]
            texts = await self.bot_texts(message.get("from") or message["chat"])
            await self.telegram("sendMessage", {
                "chat_id": message["chat"]["id"],
                "text": texts["start"],
                "reply_markup": {"inline_keyboard": [[{
                    "text": texts["open"],
                    "web_app": {"url": f"https://{urlsplit(request.url).netloc}/"},
                }]]},
            })
        return Response.json({"ok": True})

    async def finish_from_button(self, callback):
        action, _, task_id = (callback.get("data") or "").partition(":")
        texts = await self.bot_texts(callback["from"])
        answer = texts["missing"]
        if action == "done" and task_id.isdigit():
            rows = await self.query(
                "UPDATE tasks SET done = 1 WHERE id = ? AND user_id = ? RETURNING title",
                int(task_id), callback["from"]["id"],
            )
            if rows:
                answer = texts["marked_done"]
                message = callback.get("message")
                if message:
                    await self.telegram("editMessageText", {
                        "chat_id": message["chat"]["id"],
                        "message_id": message["message_id"],
                        "text": f"✅ {rows[0]['title']}",
                    })
        await self.telegram("answerCallbackQuery", {
            "callback_query_id": callback["id"], "text": answer,
        })

    # ---------- Reminders: Cloudflare runs this every 5 minutes ----------

    async def scheduled(self, controller, env, ctx):
        now = int(time.time())
        tasks = await self.query(
            f"""SELECT id, tasks.user_id, title, description, due_at, lang
            FROM tasks LEFT JOIN users ON users.user_id = tasks.user_id
            WHERE done = 0 AND reminded = 0 AND remind_at IS NOT NULL
              AND remind_at <= ? AND remind_at > ?
            ORDER BY remind_at LIMIT {REMINDERS_PER_RUN}""",
            now + LOOK_AHEAD, now - DAY,
        )
        for task in tasks:
            lang = pick_language(task["lang"])
            try:
                status = await self.telegram("sendMessage", {
                    "chat_id": task["user_id"],
                    "text": reminder_text(task, now, lang),
                    "reply_markup": {"inline_keyboard": [[
                        {"text": BOT_TEXTS[lang]["mark_done"], "callback_data": f"done:{task['id']}"},
                    ]]},
                })
            except Exception as error:
                print(f"Reminder for task {task['id']} failed: {type(error).__name__}")
                continue
            # Try again in 5 minutes if Telegram is busy or down, or rejects the token.
            # 400 and 403 mean the person never started the bot or blocked it.
            if status == 200 or status in (400, 403):
                await self.query("UPDATE tasks SET reminded = 1 WHERE id = ?", task["id"])

    # ---------- Helpers ----------

    async def telegram(self, method, payload):
        base = getattr(self.env, "TELEGRAM_API", None) or "https://api.telegram.org"
        response = await fetch(
            f"{base}/bot{self.bot_token()}/{method}",
            method="POST",
            headers={"Content-Type": "application/json"},
            body=json.dumps(payload),
        )
        if response.status != 200:
            print(f"Telegram {method} returned {response.status}")
        return response.status

    async def query(self, sql, *values):
        """Run SQL and return the rows as a list of dicts."""
        # D1 needs a JavaScript null. A Python None would arrive as undefined.
        values = [jsnull if value is None else value for value in values]
        result = await self.env.DB.prepare(sql).bind(*values).all()
        return json.loads(JSON.stringify(result.results))
