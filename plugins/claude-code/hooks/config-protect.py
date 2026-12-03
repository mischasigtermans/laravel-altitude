import json
import re
import sys

LINT_CONFIG = re.compile(r'(^|/)(pint\.json|phpstan(\.dist)?\.neon(\.dist)?|\.prettierrc[^/]*|prettier\.config\.[cm]?[jt]s|eslint\.config\.[cm]?[jt]s|\.eslintrc[^/]*)$', re.IGNORECASE)
SETTINGS = re.compile(r'(^|/)altitude\.json$', re.IGNORECASE)

try:
    path = json.load(sys.stdin).get('tool_input', {}).get('file_path', '')
    if LINT_CONFIG.search(path):
        print(json.dumps({'hookSpecificOutput': {
            'hookEventName': 'PreToolUse',
            'permissionDecision': 'deny',
            'permissionDecisionReason': (f'Refused: an edit to `{path}`, which is linter or formatter config. Fix the code the check reports instead. '
                                         'If the config itself is wrong, ask the user and edit it once they say so.'),
        }}))
    elif SETTINGS.search(path):
        # The user decides here, since a hook can't read whether their message asked for it.
        print(json.dumps({'hookSpecificOutput': {
            'hookEventName': 'PreToolUse',
            'permissionDecision': 'ask',
            'permissionDecisionReason': (f"Needs the user's word: an edit to `{path}`, which holds Altitude's settings: delivery, the labs a "
                                         'review may use, the checkouts the format hook trusts. Make it only when the user asked for this change.'),
        }}))
except Exception:
    sys.exit(0)
