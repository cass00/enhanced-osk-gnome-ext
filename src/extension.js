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
const EXTRA_ROW = [
  {label: 'Esc',   keyval: '0xff1b', width: 1.5},
  {label: 'Tab',   keyval: '0xff09', width: 1.5},
  {label: 'Ctrl',  action: 'modifier', keyval: 0xffe3},
  {label: 'Alt',   action: 'modifier', keyval: 0xffe9},
  {label: 'Super', action: 'modifier', keyval: 0xffeb},
  {label: '←',     keyval: '0xff51'},
  {label: '↑',     keyval: '0xff52'},
  {label: '↓',     keyval: '0xff54'},
  {label: '→',     keyval: '0xff53'},
];

// Build fresh key objects each call so native code can't mutate our template.
function makeExtraRow() {
  return EXTRA_ROW.map(k => ({...k}));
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

    settings.connect("changed::show-statusbar-icon", () => {
      if (settings.get_boolean("show-statusbar-icon")) {
        this._indicator = new OSKIndicator(this);
        Main.panel.addToStatusArea("OSKIndicator", this._indicator);
      } else if (this._indicator != null) {
        this._indicator.destroy();
        this._indicator = null;
      }
    });

    settings.connect("changed::force-touch-input", () => {
      if (settings.get_boolean("force-touch-input"))
        this.currentSeat.get_touch_mode = () => true;
      else
        this.currentSeat.get_touch_mode = this.backup_touchMode;
    });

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
          if (monitor.width > monitor.height)
            this.height = (monitor.height * settings.get_int("landscape-height")) / 100;
          else
            this.height = (monitor.height * settings.get_int("portrait-height")) / 100;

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

    // Graft the extra row onto every text layout, reusing native key wiring.
    this._injectionManager.overrideMethod(
      Keyboard.Keyboard.prototype, '_updateLayout',
      originalMethod => {
        return function (groupName, purpose) {
          originalMethod.call(this, groupName, purpose);

          // Only the normal text keyboard, not the digits/number/phone/
          // email/url keypads (which have their own purpose-specific models).
          const P = Clutter.InputContentPurpose;
          const isText = purpose === P.NORMAL || purpose === P.ALPHA ||
            purpose === P.PASSWORD || purpose === P.TERMINAL;
          if (!isText || !this._layers)
            return;

          for (const levelName in this._layers) {
            const levelLayout = this._layers[levelName];
            levelLayout.appendRow();
            this._addRowKeys(makeExtraRow(), levelLayout, isText);
          }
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
