import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Keyboard from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

const A11Y_APPLICATIONS_SCHEMA = "org.gnome.desktop.a11y.applications";

let settings;

// ---------------------------------------------------------------------------
// Extra keys to graft onto every text layout.
//
// GNOME 46+ rewrote keyboard.js to be data-driven: the native _addRowKeys()
// already wires up keyval keys, modifier latching and modifier-forwarding on
// commit. So instead of shipping a whole modified osk-layouts gresource and
// re-implementing the keyboard internals (the pre-46 approach), we just append
// one extra row built from these descriptors and let the stock keyboard do the
// rest.
//
//   - plain key:  { label, keyval: '0x....' }   -> native 'keyval' signal;
//                                                   keyval is a hex STRING so
//                                                   Key's parseInt(keyval,16) works.
//   - modifier:   { label, action: 'modifier', keyval: 0x.... }
//                                                 -> native _toggleModifier /
//                                                    _forwardModifiers; keyval is
//                                                    a NUMBER because it is passed
//                                                    straight to keyvalPress().
// ---------------------------------------------------------------------------
// Each set is a 3-grid-unit-wide block, one entry per keyboard row. Every row's
// block is padded to the same width so the native letters stay aligned.
//   - string key: { strings: ['|'] }  -> native 'commit' signal.
const BLOCK_COLS = 3;

// Keys that send a keyval go through a custom action (not native's keyval path)
// so we can forward any held modifiers around the keypress — native's keyval
// handler ignores modifiers, so Alt+Tab, Ctrl+arrow etc. wouldn't fire. Their
// keyval is a NUMBER (passed straight to keyvalPress).
const COMBO_ACTION = 'eosk-combo';
function comboKey(keyval, opts) {
  return {action: COMBO_ACTION, keyval, width: 1, ...opts};
}

// Standard set (text fields): Esc/Tab/Ctrl/Alt/Super + an inverted-T arrow
// cluster (↑ centred over ↓).
const TEXT_COLUMNS = [
  [comboKey(0xff1b, {label: 'Esc'}), comboKey(0xff09, {label: 'Tab'}),
   {label: 'Ctrl', action: 'modifier', keyval: 0xffe3, width: 1}],
  [{label: 'Alt', action: 'modifier', keyval: 0xffe9, width: 1},
   {label: 'Super', action: 'modifier', keyval: 0xffeb, width: 2}],
  // Arrows use the native symbolic icons (go-up/down/previous/next) so they
  // blend in. ↑ is centred over ↓ (leftOffset 1 → middle column); the row's
  // remaining width is absorbed by padding the first native key.
  [comboKey(0xff52, {iconName: 'go-up-symbolic', leftOffset: 1})],
  [comboKey(0xff51, {iconName: 'go-previous-symbolic'}),
   comboKey(0xff54, {iconName: 'go-down-symbolic'}),
   comboKey(0xff53, {iconName: 'go-next-symbolic'})],
];

// Terminal set: the native terminal (-extended) layout already provides
// Esc/Tab/Ctrl/Alt and arrows, so we drop those (no duplication) and offer keys
// it lacks: navigation + common shell symbols.
const TERM_COLUMNS = [
  [comboKey(0xff50, {label: 'Home', width: 1.5}), comboKey(0xff57, {label: 'End', width: 1.5})],
  [comboKey(0xff55, {label: 'PgUp', width: 1.5}), comboKey(0xff56, {label: 'PgDn', width: 1.5})],
  [{strings: ['|'], width: 1}, {strings: ['~'], width: 1}, {strings: ['`'], width: 1}],
  [{strings: ['/'], width: 1}, {strings: ['-'], width: 1}, {strings: ['_'], width: 1}],
];

// Forward held modifiers around a keyval press, mirroring the native commit
// path, so combos like Alt+Tab fire. Then clear the latched modifiers.
function wireCombo(keyboard, keyActor, keyval) {
  keyActor.connect('released', () => {
    const kc = keyboard._keyboardController;
    kc._forwardModifiers(keyboard._modifiers, Clutter.EventType.KEY_PRESS);
    kc.keyvalPress(keyval);
    kc.keyvalRelease(keyval);
    kc._forwardModifiers(keyboard._modifiers, Clutter.EventType.KEY_RELEASE);
    keyboard._disableAllModifiers();
  });
}

function columnsFor(purpose) {
  return purpose === Clutter.InputContentPurpose.TERMINAL ? TERM_COLUMNS : TEXT_COLUMNS;
}

// Fresh key objects per use (incl. a fresh strings array, which native mutates).
function cloneKey(k) {
  const c = {...k};
  if (k.strings)
    c.strings = [...k.strings];
  return c;
}
function rowExtras(columns, rowIndex) {
  return (columns[rowIndex] || []).map(cloneKey);
}
// The same keys flattened into one row (used in 'bottom'/portrait mode), with
// the centring offsets dropped so there are no gaps.
function flattenRow(columns) {
  return columns.flat().map(k => {
    const c = cloneKey(k);
    delete c.leftOffset;
    return c;
  });
}

// For right-hand placement: pad each row out to this many grid units before
// the block, so the right column stays vertically aligned across rows.
const RIGHT_TARGET_COLS = 11;

// Resolve the configured placement, expanding 'auto' by orientation.
function resolvePosition() {
  let pos = settings.get_string('extra-keys-position');
  if (pos === 'auto') {
    const m = Main.layoutManager.keyboardMonitor;
    pos = (m && m.width > m.height) ? 'left' : 'bottom'; // landscape→side, portrait→row
  }
  return pos;
}

// Indicator
let OSKIndicator = GObject.registerClass(
  {GTypeName: "OSKIndicator"},
  class OSKIndicator extends PanelMenu.Button {
    _init(ref_this) {
      super._init(0.0, `${ref_this.metadata.name} Indicator`, false);

      let icon = new St.Icon({
        icon_name: "input-keyboard-symbolic",
        style_class: "system-status-icon",
      });

      this.add_child(icon);

      this.connect("button-press-event", function (_actor, event) {
        let button = event.get_button();
        if (button == 1)
          toggleOSK();
        if (button == 3)
          ref_this.openPreferences();
      });

      this.connect("touch-event", function () {
        toggleOSK();
      });
    }
  }
);

function toggleOSK() {
  if (Main.keyboard._keyboard !== null) {
    if (Main.keyboard._keyboard._keyboardVisible)
      return Main.keyboard.close();
    Main.keyboard.open(Main.layoutManager.bottomIndex);
  }
}

// Extension
export default class enhancedosk extends Extension {
  enable() {
    this._injectionManager = new InjectionManager();

    settings = this.getSettings("org.gnome.shell.extensions.enhancedosk");

    this.currentSeat = Clutter.get_default_backend().get_default_seat();
    this.backup_touchMode = this.currentSeat.get_touch_mode;

    this._oskA11yApplicationsSettings = new Gio.Settings({
      schema_id: A11Y_APPLICATIONS_SCHEMA,
    });

    Main.layoutManager.removeChrome(Main.layoutManager.keyboardBox);

    if (settings.get_boolean("show-statusbar-icon")) {
      this._indicator = new OSKIndicator(this);
      Main.panel.addToStatusArea("OSKIndicator", this._indicator);
    }

    if (settings.get_boolean("force-touch-input"))
      this.currentSeat.get_touch_mode = () => true;

    this.tryDestroyKeyboard();
    this.enable_overrides();

    this._settingsHandlerIds = [
      settings.connect("changed::show-statusbar-icon", () => {
        if (settings.get_boolean("show-statusbar-icon")) {
          this._indicator = new OSKIndicator(this);
          Main.panel.addToStatusArea("OSKIndicator", this._indicator);
        } else if (this._indicator != null) {
          this._indicator.destroy();
          this._indicator = null;
        }
      }),
      settings.connect("changed::force-touch-input", () => {
        if (settings.get_boolean("force-touch-input"))
          this.currentSeat.get_touch_mode = () => true;
        else
          this.currentSeat.get_touch_mode = this.backup_touchMode;
      }),
    ];

    Main.keyboard._syncEnabled();

    Main.layoutManager.addTopChrome(Main.layoutManager.keyboardBox, {
      affectsStruts: settings.get_boolean("resize-desktop"),
      trackFullscreen: false,
    });
  }

  disable() {
    Main.layoutManager.removeChrome(Main.layoutManager.keyboardBox);

    this.currentSeat.get_touch_mode = this.backup_touchMode;

    this.tryDestroyKeyboard();

    if (this._indicator instanceof OSKIndicator) {
      this._indicator.destroy();
      this._indicator = null;
    }

    this._settingsHandlerIds?.forEach(id => settings.disconnect(id));
    this._settingsHandlerIds = null;

    settings = null;
    this._oskA11yApplicationsSettings = null;
    this.currentSeat = null;

    this.disable_overrides();

    Main.keyboard._syncEnabled();

    Main.layoutManager.addTopChrome(Main.layoutManager.keyboardBox);
  }

  enable_overrides() {
    // Keyboard size (landscape / portrait height %).
    this._injectionManager.overrideMethod(
      Keyboard.Keyboard.prototype, '_relayout',
      originalMethod => {
        return function (...args) {
          let monitor = Main.layoutManager.keyboardMonitor;
          if (!monitor) return;
          this.width = monitor.width;
          const pct = monitor.width > monitor.height
            ? settings.get_int("landscape-height")
            : settings.get_int("portrait-height");
          // Floor at the content's preferred minimum so a small percentage (or
          // our taller augmented layout) can't clip the keys. (Native clamps too.)
          const [minHeight] = this.get_preferred_height(-1);
          this.height = Math.max((monitor.height * pct) / 100, minHeight);

          if (settings.get_boolean("show-suggestions"))
            this._suggestions?.show();
          else
            this._suggestions?.hide();
        };
      });

    // Ignore / force touch input.
    this._injectionManager.overrideMethod(
      Keyboard.KeyboardManager.prototype, '_lastDeviceIsTouchscreen',
      originalMethod => {
        return function (...args) {
          if (!this._lastDevice)
            return false;
          let deviceType = this._lastDevice.get_device_type();
          return settings.get_boolean("ignore-touch-input")
            ? false
            : deviceType === Clutter.InputDeviceType.TOUCHSCREEN_DEVICE;
        };
      });

    // Decide placement for this build; left/right are done per-row in
    // _addRowKeys, bottom is appended as a whole row after the native build.
    this._injectionManager.overrideMethod(
      Keyboard.Keyboard.prototype, '_updateLayout',
      originalMethod => {
        return function (groupName, purpose) {
          // Only augment the text keyboard, not the digits/number/phone/
          // email/url keypads (which have their own purpose-specific models).
          const P = Clutter.InputContentPurpose;
          const isText = purpose === P.NORMAL || purpose === P.ALPHA ||
            purpose === P.PASSWORD || purpose === P.TERMINAL;

          this._eoskMode = isText ? resolvePosition() : 'off';
          this._eoskColumns = columnsFor(purpose);
          this._eoskLayout = null;
          this._eoskRow = 0;

          // The native _modifierKeys map is never reset and accumulates refs to
          // destroyed keys across rebuilds. Because we add modifiers to every
          // layout (not just terminals), that would leave _setModifierEnabled
          // iterating disposed actors. Reset it; the build below repopulates it.
          this._modifierKeys = new Map();

          originalMethod.call(this, groupName, purpose);

          // Drop any latched modifier whose key isn't in the rebuilt layout, so
          // native _disableAllModifiers never iterates a missing _modifierKeys
          // entry.
          if (this._modifiers) {
            for (const keyval of [...this._modifiers]) {
              if (!this._modifierKeys[keyval])
                this._modifiers.delete(keyval);
            }
          }

          if (this._eoskMode === 'bottom' && this._layers) {
            for (const levelName in this._layers) {
              const levelLayout = this._layers[levelName];
              levelLayout.appendRow();
              this._eoskBottomRow = true;
              this._addRowKeys(flattenRow(this._eoskColumns), levelLayout, isText);
              this._eoskBottomRow = false;
            }
          }
        };
      });

    // For left/right placement, prepend/append the per-row block. A new
    // KeyContainer marks a new level, so the row counter restarts there.
    this._injectionManager.overrideMethod(
      Keyboard.Keyboard.prototype, '_addRowKeys',
      originalMethod => {
        return function (keys, layout, emojiVisible) {
          const mode = this._eoskMode;
          let mine = null;   // our key descriptors added in this call, in order
          let atEnd = false; // appended (right) vs prepended/whole (left/bottom)

          if (mode === 'left' || mode === 'right') {
            if (this._eoskLayout !== layout) {
              this._eoskLayout = layout;
              this._eoskRow = 0;
            }
            const extras = rowExtras(this._eoskColumns, this._eoskRow++);
            if (extras.length) {
              if (mode === 'left') {
                // Pad the first native key so the letters always begin at
                // column BLOCK_COLS, whatever this row's block width is.
                const used = extras.reduce(
                  (s, k) => s + (k.leftOffset ?? 0) + (k.width ?? 1), 0);
                const pad = Math.max(0, BLOCK_COLS - used);
                keys = keys.map((k, i) =>
                  i === 0 ? {...k, leftOffset: (k.leftOffset ?? 0) + pad} : k);
                keys = [...extras, ...keys];
              } else {
                // Right: push the block flush to a fixed column to stay aligned.
                const native = keys.reduce(
                  (s, k) => s + (k.width ?? 1) + (k.leftOffset ?? 0), 0);
                const pad = Math.max(0, RIGHT_TARGET_COLS - native);
                extras[0].leftOffset = (extras[0].leftOffset ?? 0) + pad;
                keys = [...keys, ...extras];
                atEnd = true;
              }
              mine = extras;
            }
          } else if (mode === 'bottom' && this._eoskBottomRow) {
            // _updateLayout routes our flattened bottom row through here.
            mine = keys;
          }

          const before = layout.get_n_children();
          const ret = originalMethod.call(this, keys, layout, emojiVisible);

          // Wire modifier-forwarding onto the keyval keys we added.
          if (mine) {
            const added = layout.get_children().slice(before);
            const block = atEnd ? added.slice(-mine.length) : added.slice(0, mine.length);
            mine.forEach((desc, i) => {
              if (desc.action === COMBO_ACTION && block[i])
                wireCombo(this, block[i], desc.keyval);
            });
          }
          return ret;
        };
      });
  }

  disable_overrides() {
    this._injectionManager.clear();
    this._injectionManager = null;
  }

  // In case the keyboard is currently disabled in accessibility settings,
  // _destroyKeyboard() yields a TypeError ("this.actor is null").
  tryDestroyKeyboard() {
    try {
      Main.keyboard._keyboard.destroy();
      Main.keyboard._keyboard = null;
    } catch (e) {
      if (e instanceof TypeError)
        return false;
      throw e;
    }
    return true;
  }
}
