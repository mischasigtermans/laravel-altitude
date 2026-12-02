import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
# Claude Code moves hook context past 10.000 characters into a file and shows the session a preview.
LIMIT = 9_500
WINS = 'The preferences of the person you work for. Where a line differs from the working rules above, USER.md wins.'


def config_folder():
    return Path(os.environ.get('ALTITUDE_HOME') or os.environ.get('CLAUDE_CONFIG_DIR') or Path.home() / '.claude').expanduser()


def user_text():
    path = config_folder() / 'USER.md'
    try:
        return path, path.read_text(encoding='utf-8').strip()
    except (OSError, UnicodeDecodeError):
        return path, ''


def main():
    try:
        event = json.load(sys.stdin).get('hook_event_name') or 'SessionStart'
    except (ValueError, AttributeError):
        event = 'SessionStart'
    context = (HERE / 'core.md').read_text(encoding='utf-8').strip()
    path, user = user_text()
    if user:
        if len(context) + len(user) > LIMIT:
            user = f'It is too long to load here. Read it at {path} before you start.'
        context = f'{context}\n\n# USER.md\n\n{WINS}\n\n{user}'
    print(json.dumps({'hookSpecificOutput': {'hookEventName': event, 'additionalContext': context}}))


if __name__ == '__main__':
    main()
