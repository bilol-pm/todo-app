"""Texts the bot sends. The texts of the app itself are in frontend/texts.js."""

BOT_TEXTS = {
    "en": {
        "start": "Add your tasks in the app. I will message you here before they are due.",
        "open": "Open tasks",
        "mark_done": "Mark done",
        "marked_done": "Marked done",
        "missing": "This task no longer exists",
        "overdue": "Overdue",
        "now": "Due now",
        "minutes": "Due in {} min",
        "hours": "Due in {} h",
        "days": "Days left: {}",
    },
    "ru": {
        "start": "Добавляйте задачи в приложении. Я напомню о них здесь до срока.",
        "open": "Открыть задачи",
        "mark_done": "Выполнено",
        "marked_done": "Задача выполнена",
        "missing": "Этой задачи больше нет",
        "overdue": "Просрочено",
        "now": "Срок наступил",
        "minutes": "Осталось {} мин",
        "hours": "Осталось {} ч",
        "days": "Осталось дней: {}",
    },
    "uz": {
        "start": "Vazifalarni ilovada qo'shing. Muddati kelishidan oldin shu yerda eslataman.",
        "open": "Vazifalarni ochish",
        "mark_done": "Bajarildi",
        "marked_done": "Vazifa bajarildi",
        "missing": "Bu vazifa endi mavjud emas",
        "overdue": "Muddati o'tgan",
        "now": "Vaqti keldi",
        "minutes": "{} daqiqa qoldi",
        "hours": "{} soat qoldi",
        "days": "{} kun qoldi",
    },
}


def pick_language(*choices):
    """Return the first supported language, for example 'ru' from 'ru-RU'."""
    for choice in choices:
        if isinstance(choice, str) and choice[:2].lower() in BOT_TEXTS:
            return choice[:2].lower()
    return "en"
