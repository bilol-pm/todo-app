import hashlib
import hmac
import json
import sys
import unittest
from pathlib import Path
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).parent.parent / "backend" / "worker"))
from logic import ValidationError, parse_task, sort_tasks, time_left, verify_init_data
from texts import BOT_TEXTS, pick_language

TOKEN = "123:test"
NOW = 1_800_000_000
DAY = 86400


def signed(token=TOKEN, auth_date=NOW, user_id=42):
    fields = {"auth_date": str(auth_date), "query_id": "q",
              "user": json.dumps({"id": user_id, "first_name": "Ali & Vali"})}
    text = "\n".join(f"{k}={fields[k]}" for k in sorted(fields))
    secret = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
    fields["hash"] = hmac.new(secret, text.encode(), hashlib.sha256).hexdigest()
    return urlencode(fields)


class LoginTests(unittest.TestCase):
    def test_valid(self):
        self.assertEqual(verify_init_data(signed(), TOKEN, NOW), 42)

    def test_rejected(self):
        for name, data in {
            "other bot": signed(token="999:other"),
            "changed user": signed().replace("42", "43"),
            "too old": signed(auth_date=NOW - DAY - 1),
            "empty": "",
            "non-ascii hash": "hash=%C3%A9",
        }.items():
            with self.subTest(name):
                self.assertIsNone(verify_init_data(data, TOKEN, NOW))


class TaskTests(unittest.TestCase):
    def test_reminder_time(self):
        task = parse_task({"title": " Call ", "priority": 1, "due_at": NOW, "remind_before": 15})
        self.assertEqual((task["title"], task["remind_at"]), ("Call", NOW - 900))

    def test_no_date_means_no_reminder(self):
        task = parse_task({"title": "Call", "remind_before": 15})
        self.assertIsNone(task["remind_before"])
        self.assertIsNone(task["remind_at"])

    def test_bad_input(self):
        for bad in [[], {}, {"title": "  "}, {"title": "x" * 201}, {"title": "a", "priority": 4},
                    {"title": "a", "priority": True}, {"title": "a", "due_at": "soon"},
                    {"title": "a", "due_at": 1.5}, {"title": "a", "due_at": NOW, "remind_before": -1}]:
            with self.subTest(bad), self.assertRaises(ValidationError):
                parse_task(bad)

    def test_order(self):
        def task(id, priority, due=None, done=0):
            return {"id": id, "priority": priority, "due_at": due, "done": done}
        tasks = [task(1, 1, done=1), task(2, 3), task(3, 1), task(4, 3, NOW + 3600),
                 task(5, 2, NOW - 60), task(6, 1, NOW + 7200)]
        self.assertEqual([t["id"] for t in sort_tasks(tasks)], [6, 3, 5, 4, 2, 1])

    def test_time_left(self):
        for seconds, lang, text in [
            (0, "en", "Due now"), (900, "en", "Due in 15 min"), (3600, "ru", "Осталось 1 ч"),
            (DAY, "uz", "1 kun qoldi"), (-3600, "en", "Overdue"),
        ]:
            self.assertEqual(time_left(NOW + seconds, NOW, lang), text)

    def test_languages(self):
        self.assertEqual(pick_language(None, "ru-RU"), "ru")
        self.assertEqual(pick_language("uz", "ru"), "uz")
        self.assertEqual(pick_language(None, "de"), "en")
        for texts in BOT_TEXTS.values():
            self.assertEqual(texts.keys(), BOT_TEXTS["en"].keys())


if __name__ == "__main__":
    unittest.main()
