"""Gemini CLI's sign-in as the engine's lib/flowsignin.py gives it to the app: `gemini status`, `gemini key` (the key on
stdin) and `gemini google [project]` (a company account: a page to open, then its code). A key with "wrong" in it is
refused, and so are the code "personal", as Google refuses a personal account, and an account without its company's
project; the code "mistyped" gets a new page, as Gemini CLI gives one."""
import json, os, sys

GEMINI_ALONE = {}  # what the engine's lib/flowrunners.py takes from here


def main(what, project):
    signed_in = os.path.join(os.environ["FLOW_SETUP_STATE"], "signin.gemini")

    def keep(text):
        with open(signed_in, "w") as f:
            f.write(text)

    if what == "status":
        print(json.dumps({"signed_in": os.path.exists(signed_in), "method": None}))
    elif what == "key":
        key = sys.stdin.readline().strip()
        if "wrong" in key:
            print(json.dumps({"ok": False, "error": "Google didn't accept this key. Check that you copied all of it, and "
                                                    "that it can use the Gemini API."}))
            return 1
        keep("key " + key)
        print(json.dumps({"ok": True, "error": None}))
    elif what == "google":
        code, page = "mistyped", 0
        while code == "mistyped":
            page += 1
            print("\nPlease visit the following URL to authorize the application:\n")
            print("https://accounts.google.com/o/oauth2/v2/auth?client_id=stand-in&state=%d\n" % page)
            code = input("Enter the authorization code: ")
        if code == "personal":
            print("\nGoogle no longer lets personal accounts use Gemini CLI. Use a Gemini API key, or a company account "
                  "with Gemini Code Assist.")
            return 1
        if not project:
            print("\nThis account needs your company's Google Cloud project. Enter the project's ID, then sign in again.")
            return 1
        keep("google %s in %s" % (code, project))
    else:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None))
