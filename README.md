# enhanced-osk-gnome-ext

Makes Gnome's OnScreen Keyboard more usable.

Features:
* Adds extra keys to the OSK: Esc, Tab, Ctrl, Alt, Super and arrow keys
* Supports key combinations like `Ctrl + C`, `Alt + Tab`, `Ctrl + Shift + C`, etc.
* Works with **every** keyboard layout automatically — the keys are grafted onto
  whatever layout GNOME loads, so there's no per-language layout to maintain
* Configurable placement: a bottom row, or a column down the left/right side,
  or automatic (bottom in portrait, side column in landscape)
* Terminal-aware: in a terminal the native layout already provides
  Esc/Tab/Ctrl/Alt/arrows, so those are dropped and replaced with keys it lacks
  (Home/End/PgUp/PgDn and the `` | ~ ` / - _ `` symbols)
* Configurable keyboard size (landscape/portrait)
* Statusbar indicator to toggle keyboard
* Works in Gnome password modals

Supports GNOME Shell 46–50.

![Screenshot](screenshots/1.png)

This extension is a fork of [nick-shmyrev/improved-osk-gnome-ext](https://github.com/nick-shmyrev/improved-osk-gnome-ext) which is fork of [SebastianLuebke/improved-osk-gnome-ext](https://github.com/SebastianLuebke/improved-osk-gnome-ext).


## Installation

### From extensions.gnome.org

https://extensions.gnome.org/extension/6595/enhanced-osk/

### From source code
Clone the repo, change into its root directory, run `package-extension.sh`
and install the extension:

```console
git clone https://github.com/cass00/enhanced-osk-gnome-ext.git
cd ./enhanced-osk-gnome-ext
./package-extension.sh
gnome-extensions install enhancedosk@cass00.github.io.shell-extension.zip
```
After installing the extension, log out and back in to reload Gnome Shell. Then enable the extension.

```console
gnome-extensions enable enhancedosk@cass00.github.io
```

## FAQ
### Does my language layout need extra work to get the additional keys?
No. The extra keys are grafted onto whatever layout GNOME loads, so every
language layout is supported automatically — including ones added in future
GNOME releases.

### Where can I change the position of the extra keys?
In the extension preferences, under *Extra keys position*: a bottom row, a left
or right column, or *Automatic* (bottom row in portrait, side column in
landscape).

### I want to test this extension with a new version of Gnome.
To install the extension on an unsupported Gnome version, you can either add desired version number to `metadata.json` file and proceed with a manual installation,
or disable extension version check and then install from [extensions.gnome.org](https://extensions.gnome.org/extension/4413/enhanced-osk/):

```console
gsettings set org.gnome.shell disable-extension-version-validation true
```

See [TEST_CASES](https://github.com/cass00/enhanced-osk-gnome-ext/blob/master/TEST_CASES.md) for test cases.

### Extension is installed and activated, but keyboard layout doesn't change.
Gnome's default on-screen keyboard, on which this extension is based on,
uses `ibus` package, make sure you have it installed.

### Some symbols are missing...
The keyboard uses unicode characters, try installing `ttf-symbola` on archlinux (AUR)
or `ttf-ancient-fonts-symbola` on ubuntu/debian

## Alternatives
### [GJS OSK](https://extensions.gnome.org/extension/5949/gjs-osk/)
Full-size Onscreen Keyboard than can be dragged around the screen.