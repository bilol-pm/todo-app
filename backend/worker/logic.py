"""App rules in plain Python: no Cloudflare imports, so they are easy to test."""
import hashlib
import hmac
import json
from urllib.parse import parse_qsl

LOGIN_MAX_AGE = 24 * 60 * 60
DAY = 24 * 60 * 60
MAX_TITLE = 200
MAX_DESCRIPTION = 1000
MAX_REMIND_BEFORE = 7 * 24 * 60  # minutes
MAX_TIME = 4102444800  # year 2100


class ValidationError(Exception):
    pass


# ---------- Telegram login ----------

def verify_init_data(init_data, bot_token, now):
    """Return the Telegram user id if init_data is really signed by Telegram, else None."""
    fields = dict(parse_qsl(init_data, keep_blank_values=True))
    received = fields.pop("hash", "")
    check_string = "\n".join(f"{key}={fields[key]}" for key in sorted(fields))
    secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    expected = hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected.encode(), received.encode()):
        return None
    try:
        if now - int(fields["auth_date"]) > LOGIN_MAX_AGE:
            return None
        return int(json.loads(fields["user"])["id"])
    except (KeyError, ValueError, TypeError):
        return None


def webhook_secret(bot_token):
    """Telegram sends this back with every bot update, so nobody else can fake one."""
    return hashlib.sha256(b"webhook:" + bot_token.encode()).hexdigest()


# ---------- Tasks ----------

def _whole_number(value, low, high):
    return type(value) is int and low <= value <= high


def parse_task(data):
    """Check task data from the app and return clean values."""
    if not isinstance(data, dict):
        raise ValidationError("Send the task as a JSON object")

    title = data.get("title")
    if not isinstance(title, str) or not title.strip():
        raise ValidationError("Enter a title")
    title = title.strip()
    if len(title) > MAX_TITLE:
        raise ValidationError(f"Keep the title under {MAX_TITLE} characters")

    description = data.get("description") or ""
    if not isinstance(description, str) or len(description) > MAX_DESCRIPTION:
        raise ValidationError(f"Keep the notes under {MAX_DESCRIPTION} characters")

    priority = data.get("priority", 2)
    if not _whole_number(priority, 1, 3):
        raise ValidationError("Priority must be 1, 2 or 3")

    due_at = data.get("due_at")
    if due_at is not None and not _whole_number(due_at, 0, MAX_TIME):
        raise ValidationError("The due date is not valid")

    remind_before = data.get("remind_before")
    if remind_before is not None and not _whole_number(remind_before, 0, MAX_REMIND_BEFORE):
        raise ValidationError("The reminder time is not valid")
    if due_at is None:
        remind_before = None

    return {
        "title": title,
        "description": description.strip() or None,
        "priority": priority,
        "done": 1 if data.get("done") is True else 0,
        "due_at": due_at,
        "remind_before": remind_before,
        "remind_at": None if remind_before is None else due_at - remind_before * 60,
    }


def smart_key(task, now):
    """Sort key: the lowest comes first. Priority (1-3) plus how close the deadline is."""
    due = task["due_at"]
    if due is None:
        closeness = 2
    elif due <= now:
        closeness = -1
    elif due - now <= DAY:
        closeness = 0
    elif due - now <= 3 * DAY:
        closeness = 1
    else:
        closeness = 2
    return (
        task["done"],
        task["priority"] + closeness,
        due if due is not None else MAX_TIME,
        task["id"],
    )


def smart_sort(tasks, now):
    return sorted(tasks, key=lambda task: smart_key(task, now))


# ---------- Reminder text ----------

def _plural(count, word):
    return f"{count} {word}" if count == 1 else f"{count} {word}s"


def time_left(due_at, now):
    minutes = round((due_at - now) / 60)
    if minutes < -5:
        return "Overdue"
    if minutes <= 0:
        return "Due now"
    if minutes < 60:
        return f"Due in {_plural(minutes, 'minute')}"
    hours = round(minutes / 60)
    if hours < 24:
        return f"Due in {_plural(hours, 'hour')}"
    return f"Due in {_plural(round(minutes / 1440), 'day')}"


def reminder_text(task, now):
    lines = [f"⏰ {task['title']}", time_left(task["due_at"], now)]
    if task["description"]:
        lines += ["", task["description"]]
    return "\n".join(lines)
