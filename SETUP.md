# Lethe — setup on the main account

Lethe is a single Mac app, `Lethe.app`. There's no server, no port and no background
process. The `pygolab` account builds it and publishes it to `/Users/Shared/Lethe.app`;
the main account checks that copy and installs it into its own `~/Applications`.

You don't need the repo, GitHub access, Python, Node or npm on the main account. Don't
run `npm install` or any build there.

A copy of this file is published next to the app, as `/Users/Shared/Lethe-SETUP.md`,
with the install script, `/Users/Shared/Lethe-install.sh`.

---

## Install or update with the script (recommended)

`/Users/Shared/Lethe-install.sh` does the whole procedure below: copy, check, ask, swap,
open. It stops and installs nothing if any check fails.

**Once, the first time:** read the script, then keep your own copy and run that one:

```sh
less /Users/Shared/Lethe-install.sh          # read it (q to quit)
mkdir -p ~/bin
cp /Users/Shared/Lethe-install.sh ~/bin/lethe-install.sh
```

Why your own copy: `/Users/Shared` is writable by the `pygolab` account, so a script run
straight from there could be changed without you noticing, and the checks would mean
nothing. Your copy only changes when you replace it. If a later build comes with a new
version of the script, compare before replacing yours:
`diff ~/bin/lethe-install.sh /Users/Shared/Lethe-install.sh`.

**Every install or update:** quit Lethe (⌘Q), then

```sh
bash ~/bin/lethe-install.sh
```

It shows each check, the version and the CDHash, then asks `Install it? [y/N]`. Answer
`y`. Don't run it with `sudo`.

The manual steps below do exactly the same thing, if you'd rather run them by hand or
want to know what each check means.

## Install or update by hand (what the script does)

Quit Lethe first if it's running (⌘Q). Then, in Terminal on the main account, run the
three steps below. They're the same for the first install and for every update.

### 1. Copy it

```sh
mkdir -p ~/Applications
rm -rf ~/Applications/Lethe.app.new
ditto /Users/Shared/Lethe.app ~/Applications/Lethe.app.new
```

You check the copy, not the original, so nothing in `/Users/Shared` can change
between your check and the app you run.

### 2. Check the copy

```sh
codesign --verify --deep --strict ~/Applications/Lethe.app.new && echo "signature OK"
```

Expect: `signature OK`.

```sh
find ~/Applications/Lethe.app.new -type f -perm +111
```

Expect exactly one line, ending in `Contents/MacOS/Lethe`.

```sh
find ~/Applications/Lethe.app.new -mindepth 1 \( -name "*.app" -o -name "*.xpc" -o -name "*.dylib" -o -name "*.framework" \)
```

Expect no output.

```sh
codesign -d --entitlements - ~/Applications/Lethe.app.new
```

Expect exactly these four permissions (this is the real output of the current build):

```
[Dict]
	[Key] com.apple.security.app-sandbox
	[Value]
		[Bool] true
	[Key] com.apple.security.files.downloads.read-write
	[Value]
		[Bool] true
	[Key] com.apple.security.files.user-selected.read-only
	[Value]
		[Bool] true
	[Key] com.apple.security.network.client
	[Value]
		[Bool] true
```

What they mean:

- **app-sandbox:** the app runs in the macOS App Sandbox.
- **network.client:** needed by Apple's web view to load anything at all, even the
  app's own pages. Lethe blocks the network itself (see *How Lethe stays offline*).
- **files.user-selected.read-only:** it can read only the PDF you open or drop.
- **files.downloads.read-write:** it can save the redacted copy to Downloads.

If you see any other key, especially `network.server` or anything with
`temporary-exception`, **stop**: don't install it.

Optional: compare the fingerprint with the one `publish-local.sh` printed on
`pygolab`. This catches a half-finished copy, nothing more.

```sh
codesign -dvvv ~/Applications/Lethe.app.new 2>&1 | grep CDHash
```

### 3. Swap it in

```sh
rm -rf ~/Applications/Lethe.app && mv ~/Applications/Lethe.app.new ~/Applications/Lethe.app
open ~/Applications/Lethe.app
```

On the first install, keep it in the Dock: right-click its Dock icon → Options → Keep
in Dock.

---

## First run

1. **If macOS blocks the app** ("cannot be opened" or "unidentified developer"):
   right-click `~/Applications/Lethe.app` in Finder → Open → Open. This is needed
   at most once. (A copy made between accounts on the same Mac isn't marked as
   downloaded, so normally no prompt appears.)
2. **Check the version:** click the **?** button. The help dialog ends with a line
   like `Version 0.2.0+3119c27`; the part after `+` is the git commit it was built
   from.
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

---

## Only if you installed the old browser version

Earlier there was a browser version served by `serve.py`. If you set that up, remove it
after the new app works:

```sh
launchctl bootout gui/$(id -u)/com.lethe.serve
rm ~/Library/LaunchAgents/com.lethe.serve.plist
rm -r ~/Library/Application\ Support/Lethe
```

and remove the browser-installed Lethe app (Chrome: open it → ⋮ → Uninstall). If you
never set it up, skip this section.

## Uninstall

```sh
rm -rf ~/Applications/Lethe.app ~/Library/Containers/com.lethe.app
```

Then remove it from the Dock.
