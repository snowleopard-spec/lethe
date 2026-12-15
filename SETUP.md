# Setting up Lethe on the main account

A one-time walkthrough, about 10 minutes. Do every step **logged in as the main account**,
in Terminal, unless a step says otherwise.

How the pieces fit:

```
pygolab account                          main account
────────────────                         ─────────────────────────────────────────
code + tests                             ~/Library/Application Support/Lethe/serve.py
  │  npm run publish-local                 (your own reviewed copy, run by launchd)
  ▼                                          │ serves, read-only
/Users/Shared/lethe/  ◀──────────────────────┘
  (the built app)                        http://127.0.0.1:8765  →  Lethe app in the Dock
```

The main account never builds anything. It only needs the system Python, which
`/usr/bin/python3` already provides. It does not need Node, npm or the internet.

---

## 0. Check that a build is published

```sh
ls -l /Users/Shared/lethe/index.html
```

If it says *No such file*, switch to the `pygolab` account, run
`npm run publish-local` in the lethe repo, and come back.

## 1. Get the repo

First time:

```sh
mkdir -p ~/Projects && cd ~/Projects
git clone git@github.com:snowleopard-spec/lethe.git
cd lethe
```

Later, to update it:

```sh
cd ~/Projects/lethe && git pull
```

The repo is private, so the main account needs its own GitHub access, through an SSH
key added to GitHub or `gh auth login`. If `git clone` says *Permission denied
(publickey)*, set that up first. From the repo this account only needs
`serve/serve.py`, `serve/com.lethe.serve.plist` and this file.

## 2. Review `serve.py` and keep your own copy

`serve.py` is about 40 lines, standard library only. Read it before you run it:

```sh
less serve/serve.py
```

What to check: it binds to `127.0.0.1` (never `0.0.0.0`), it only serves files
(it has no upload or POST handling), and it sends the Content-Security-Policy header.

Then copy it to a folder this account owns:

```sh
mkdir -p ~/Library/Application\ Support/Lethe
cp serve/serve.py ~/Library/Application\ Support/Lethe/serve.py
```

From now on the launch agent runs **this copy**. A later `git pull` or publish never
changes it. You decide when to update it (see "Updating" below).

## 3. Try it by hand once

```sh
/usr/bin/python3 ~/Library/Application\ Support/Lethe/serve.py
```

It should print `Lethe on http://127.0.0.1:8765`. Open that address in your browser
and you should see the "Drop a PDF here" screen. Then stop the server with **Ctrl-C**.

If it says *Address already in use*, something is already on port 8765. Find it with
`lsof -nP -iTCP:8765 -sTCP:LISTEN` and stop it, because the app must use exactly
this port.

## 4. Install the launch agent

This starts the server at login and restarts it if it ever stops. The app has no
offline cache, so it needs the server running.

```sh
mkdir -p ~/Library/LaunchAgents
sed "s/MAIN_USER/$(whoami)/" serve/com.lethe.serve.plist > ~/Library/LaunchAgents/com.lethe.serve.plist
plutil -lint ~/Library/LaunchAgents/com.lethe.serve.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.lethe.serve.plist
```

Check that it's running:

```sh
launchctl print gui/$(id -u)/com.lethe.serve | grep -E "state|pid"
curl -sI http://127.0.0.1:8765/ | head -1
```

You should see `state = running` and `HTTP/1.0 200 OK`.

If the state is not `running`, read the log at `/tmp/com.lethe.serve.log`. The usual
causes are a typo in the path to `serve.py` (check with
`grep -A1 python3 ~/Library/LaunchAgents/com.lethe.serve.plist`) or a missing
`/Users/Shared/lethe/index.html` (step 0). The server refuses to start without
`index.html`, and launchd retries every 10 seconds, so it recovers by itself once
a build is published.

macOS may show a notification such as *"python3" added a background item*. That's
expected. You can see it under System Settings → General → Login Items.

## 5. Install it as an app

Open `http://127.0.0.1:8765`, then:

- **Chrome:** ⋮ menu → *Cast, save, and share* → *Install page as app…*
- **Edge:** ⋯ menu → *Apps* → *Install this site as an app*
- **Safari:** *File* → *Add to Dock…*

Lethe now opens in its own window from the Dock or Launchpad.

## 6. First run

1. Open a PDF that has nothing sensitive in it. Drop it on the window or press ⌘O.
2. Type a word in **Find & mark all** and press Enter, or drag across words.
3. Click **Redact & verify**. After a few seconds you should see **VERIFIED**.
4. Click **Download**. You get `<name>_redacted.pdf` in Downloads, and your original
   is untouched.
5. Open the redacted file once in **Preview** and once in **Adobe Acrobat Reader**,
   and check that it opens without warnings. This is the last acceptance check in
   the spec (§13.2), which only you can do.

The **?** button in the top bar explains the checks and the known limits.

---

## Updating

**The app:** in the `pygolab` account, run `npm run publish-local`, then in the main
account close and reopen Lethe (or press ⌘R). Nothing else is needed.

**`serve.py`:** this changes rarely. After a `git pull`, check whether it changed:

```sh
cd ~/Projects/lethe && git pull
diff serve/serve.py ~/Library/Application\ Support/Lethe/serve.py && echo "no change"
```

If it changed, review the difference, copy it over as in step 2, and restart the agent:

```sh
launchctl kickstart -k gui/$(id -u)/com.lethe.serve
```

## Stop, start, uninstall

```sh
launchctl bootout gui/$(id -u)/com.lethe.serve                                             # stop (until next login)
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.lethe.serve.plist  # start again

# remove completely
launchctl bootout gui/$(id -u)/com.lethe.serve
rm ~/Library/LaunchAgents/com.lethe.serve.plist
rm -r ~/Library/Application\ Support/Lethe
```

Then remove the app from the browser: open it, use the window's ⋮ menu, and
choose *Uninstall*.
