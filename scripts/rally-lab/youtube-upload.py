"""Upload a club video to Amer's YouTube channel as UNLISTED. Lab tool, runs on the Mac.

usage: python3 youtube-upload.py <video> "<title>" ["<description>"]
Prints the video id and link. Re-running for a file that was already uploaded
(same name + size) prints the saved link instead of uploading it again.

One-time setup (see scripts/rally-lab/README.md, "YouTube uploads"):
  pip3 install --user google-api-python-client google-auth-oauthlib
  OAuth client JSON (Desktop app) at ~/.config/smashlab-youtube/client_secret.json
The first run opens a browser to approve; the token is kept in
~/.config/smashlab-youtube/token.json. Both files are secrets: never commit them.
Quota: an upload costs 1,600 of the free 10,000 units a day (about 6 videos a day).
"""
import json, os, sys
from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload

CONF = os.path.expanduser("~/.config/smashlab-youtube")
SCOPES = ["https://www.googleapis.com/auth/youtube.upload"]
LOG = os.path.join(CONF, "uploaded.json")


def creds():
    tok = os.path.join(CONF, "token.json")
    c = Credentials.from_authorized_user_file(tok, SCOPES) if os.path.exists(tok) else None
    if c and c.expired and c.refresh_token:
        try:
            c.refresh(Request())
        except Exception:
            # The app is in Google's "testing" mode: approval lapses after 7 days.
            print("Approval expired (it lasts 7 days). A browser window opens: press Allow.", file=sys.stderr)
            c = None
    if not c or not c.valid:
        flow = InstalledAppFlow.from_client_secrets_file(os.path.join(CONF, "client_secret.json"), SCOPES)
        c = flow.run_local_server(port=0, prompt="consent")
    os.makedirs(CONF, exist_ok=True)
    with open(tok, "w") as f:
        f.write(c.to_json())
    os.chmod(tok, 0o600)
    return c


def main():
    video, title = sys.argv[1], sys.argv[2]
    desc = sys.argv[3] if len(sys.argv) > 3 else "Club badminton session. Analysed with SmashLab."
    key = f"{os.path.basename(video)}|{os.path.getsize(video)}"
    log = json.load(open(LOG)) if os.path.exists(LOG) else {}
    if key in log:
        print(f"already uploaded: https://youtu.be/{log[key]}  id={log[key]}")
        return
    yt = build("youtube", "v3", credentials=creds())
    body = {
        "snippet": {"title": title[:100], "description": desc, "categoryId": "17"},  # 17 = Sports
        "status": {"privacyStatus": "unlisted", "selfDeclaredMadeForKids": False},
    }
    req = yt.videos().insert(part="snippet,status", body=body,
                             media_body=MediaFileUpload(video, chunksize=16 * 1024 * 1024, resumable=True))
    res = None
    while res is None:
        status, res = req.next_chunk()
        if status:
            print(f"{int(status.progress() * 100)}%", file=sys.stderr, flush=True)
    vid = res["id"]
    log[key] = vid
    with open(LOG, "w") as f:
        json.dump(log, f, indent=1)
    print(f"uploaded (unlisted): https://youtu.be/{vid}  id={vid}")


if __name__ == "__main__":
    main()
