"""Connect your Telegram bot to the deployed app. Run it once after the first deploy.

    python scripts/setup_bot.py
"""
import getpass
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "backend" / "worker"))
from logic import webhook_secret


def call(token, method, payload):
    request = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/{method}",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.load(response)["result"]
    except urllib.error.HTTPError as error:
        sys.exit(f"{method} failed: {json.load(error).get('description', error.code)}")
    except urllib.error.URLError as error:
        sys.exit(f"Could not reach Telegram: {error.reason}")


if __name__ == "__main__":
    token = getpass.getpass("Bot token from @BotFather (it stays hidden): ").strip()
    url = input("App address (https://...workers.dev): ").strip().rstrip("/")
    if not token or not url.startswith("https://"):
        sys.exit("Enter the token and an address that starts with https://")

    bot = call(token, "getMe", {})
    call(token, "setWebhook", {
        "url": f"{url}/telegram/webhook",
        "secret_token": webhook_secret(token),
        "allowed_updates": ["message", "callback_query"],
    })
    call(token, "setChatMenuButton", {
        "menu_button": {"type": "web_app", "text": "Tasks", "web_app": {"url": f"{url}/"}},
    })
    print(f"Ready. Open https://t.me/{bot['username']} and press Start.")
