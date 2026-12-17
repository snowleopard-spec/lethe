# Lethe — setup on the main account

Lethe is a single Mac app, `Lethe.app`. There's no server, no port and no background
process. The `pygolab` account builds it and publishes it to `/Users/Shared/Lethe.app`.
On the main account, the install script checks that copy and installs it into your own
`~/Applications`.

You don't need the repo, GitHub access, Python, Node or npm on the main account. Don't
run `npm install` or any build there.

Published next to the app:

- `/Users/Shared/Lethe-install.sh`: the install script (`scripts/install-lethe.sh` in
  the repo);
- `/Users/Shared/Lethe-SETUP.md`: this file.

---

## First install

In Terminal, on the main account:

**1. Read the script once** (recommended), so you know what you're running:

```sh
less /Users/Shared/Lethe-install.sh
```

Press `q` to quit.

**2. Keep your own copy of it:**

```sh
mkdir -p ~/bin && cp /Users/Shared/Lethe-install.sh ~/bin/lethe-install.sh
```

**3. Run your copy:**

```sh
bash ~/bin/lethe-install.sh
```

It prints each check with `ok`, then the version and the CDHash, then asks
`Install it? [y/N]`. Type `y`. It installs `~/Applications/Lethe.app` and opens it.

If any line says **STOP**, nothing was installed: don't work around it, report what it
said.

**4. Keep Lethe in the Dock:** right-click its Dock icon → Options → Keep in Dock.

Why your own copy: `/Users/Shared` is writable by the `pygolab` account, so a script run
straight from there could be changed without you noticing, and its checks would mean
nothing. Your copy in `~/bin` only changes when you replace it.

Don't run the script with `sudo`.

## Updates

After a new build is published on `pygolab`:

1. Quit Lethe (⌘Q).
2. Run:

   ```sh
   bash ~/bin/lethe-install.sh
   ```

   and type `y` when asked.

That's all. The installed app is only replaced once the new copy has passed every
check, so a failed update leaves your working Lethe as it was.

If a build comes with a changed install script, compare before replacing your copy:

```sh
diff ~/bin/lethe-install.sh /Users/Shared/Lethe-install.sh
```

No output means it's unchanged. If it changed, read the difference, then copy it again
with step 2 of *First install*.

## Opening Lethe day to day

Click it in the Dock. Nothing to run. Each session starts fresh: Lethe keeps nothing
between sessions.

---

## First run checks

1. **If macOS blocks the app** ("cannot be opened" or "unidentified developer"):
   right-click `~/Applications/Lethe.app` in Finder → Open → Open. This is needed
   at most once. (A copy made between accounts on the same Mac isn't marked as
   downloaded, so normally no prompt appears.)
2. **Check the version:** click the **?** button. The help dialog ends with a line
   like `Version 0.2.0+f1f58ec`; the part after `+` is the git commit it was built
   from, and should match the build published on `pygolab`.
3. **One test redaction:** open a PDF you don't mind about (⌘O or drag it onto the
   window), mark some text, click **Redact & verify**, then **Download**. The copy
   lands in Downloads as `<name>_redacted.pdf` (or `<name>_redacted (1).pdf` if that
   name is taken: Lethe never overwrites a file).
4. **Once:** open that redacted copy in Preview and in Adobe Acrobat Reader and check
   it looks right in both.

## After an update: note any prompts

The app is signed locally ("ad-hoc"), so macOS may treat each update as a new app.
After an update, if macOS shows a prompt when Lethe opens (for example about Lethe
accessing its data, or "differs from the previous version"), allow it and tell the
`pygolab` side what it said. If prompts appear on every update, a local signing
certificate fixes it (SPEC_B B3.1).

---

## What the script checks

For reference: the script runs these steps for you.

1. **Copy** `/Users/Shared/Lethe.app` to `~/Applications/Lethe.app.new` (with `ditto`).
   It checks the copy, not the original, so nothing in `/Users/Shared` can change
   between the check and the app you run.
2. **Check the copy:**
   - **Signature** (`codesign --verify --deep --strict`): no file changed since the
     app was signed on `pygolab`.
   - **One executable,** `Contents/MacOS/Lethe`: no hidden extra programs.
   - **No nested code:** no apps, helpers, services or libraries inside the bundle.
   - **Exactly four permissions,** all `true`:
     - `app-sandbox`: the app runs in the macOS App Sandbox;
     - `network.client`: needed by Apple's web view to load anything at all, even the
       app's own pages; Lethe blocks the network itself (see below);
     - `files.user-selected.read-only`: it can read only the PDF you open or drop;
     - `files.downloads.read-write`: it can save the redacted copy to Downloads.

     Anything else, such as `network.server` or a `temporary-exception` key, stops the
     install.
3. **Show** the version and the CDHash (the app's fingerprint). You can compare the
   CDHash with the one `publish-local.sh` printed on `pygolab`; it only catches a
   half-finished or wrong copy.
4. **Ask,** then replace `~/Applications/Lethe.app` with the checked copy and open it.

To see the permissions yourself:
`codesign -d --entitlements - ~/Applications/Lethe.app`.

What the checks can't tell you: whether the app's code is honest. They prove the app
has the intended permissions and arrived intact. The network blocking is tested on
`pygolab` before every publish.

## How Lethe stays offline

Apple's web view won't load anything unless the app has network permission, so the
sandbox can't be the network block. Lethe blocks the network in its own code:

- one strict Content-Security-Policy on everything it loads, including the background
  workers that run the PDF engines;
- it loads nothing but its own pages, opens no windows, and refuses any other
  navigation, so it can't hand a web address to your browser;
- it saves only its own redacted files, and only to Downloads;
- no default right-click menu (which offers *Search with Google* and *Share*).

Every build is tested on `pygolab` by a version of the app that tries to reach the
internet in every way it can; every attempt must fail before a build is published.

Optional extra layer: an outbound firewall such as LuLu (free, open source) can block
all of Lethe's connections at OS level. Lethe never needs the internet, so a
"block all" rule for it is safe. (Not yet tested with Lethe.)

## Uninstall

```sh
rm -rf ~/Applications/Lethe.app ~/Library/Containers/com.lethe.app ~/bin/lethe-install.sh
```

Then remove it from the Dock.
