"""Antigravity's and Gemini CLI's sign-ins as the engine's lib/flowsignin.py gives them to the app: `<tool> status`,
`<tool> key` (the key on stdin), `antigravity google` (the tool's own sign-in: a page to open, then its code) and
`gemini google [project]` (a company account's). A key with "wrong" in it is refused, and so are, for Gemini CLI, the
code "personal", as Google refuses a personal account, and an account without its company's project. The code "mistyped"
gets a new page from Gemini CLI, and ends Antigravity's sign-in."""
import json, os, subprocess, sys

GEMINI_ALONE = {}  # what the engine's lib/flowrunners.py takes from here


def main(tool, what, project):
    signed_in = os.path.join(os.environ["FLOW_SETUP_STATE"], "signin." + tool)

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
    elif what == "google" and tool == "antigravity":
        if subprocess.run(["agy", "login", "--no-browser"], stderr=subprocess.STDOUT).returncode != 0:
            print("Google didn't accept that code. Start the sign-in again, and paste the whole code it shows.")
            return 1
        print("Antigravity is signed in.")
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
    sys.exit(main(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None))
