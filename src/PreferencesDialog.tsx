import { useEffect, useRef, useState } from "react";
import { FolderOpen, RotateCcw, Settings2, X } from "lucide-react";
import { DEFAULT_ACCENT, hexToHsv, hsvToHex, isHexColor } from "./theme";

type Props = {
  accent: string;
  outputDir: string;
  busy: boolean;
  error: string;
  onAccentChange: (color: string) => void;
  onChooseFolder: () => Promise<void>;
  onClose: () => void;
};
export default function PreferencesDialog({
  accent,
  outputDir,
  busy,
  error,
  onAccentChange,
  onChooseFolder,
  onClose,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef(
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  const [hsv, setHsv] = useState(() => hexToHsv(accent));
  const [hex, setHex] = useState(accent.toUpperCase());
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      node.close();
      opener.current?.focus();
    };
  }, []);
  useEffect(() => {
    setHex(accent.toUpperCase());
  }, [accent]);
  function change(patch: Partial<typeof hsv>) {
    const next = { ...hsv, ...patch };
    setHsv(next);
    onAccentChange(hsvToHex(next.h, next.s, next.v));
  }
  function wheel(event: React.PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - bounds.left - bounds.width / 2;
    const y = event.clientY - bounds.top - bounds.height / 2;
    change({
      h: ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360,
      s: Math.min(100, (Math.hypot(x, y) / (bounds.width / 2)) * 100),
    });
  }
  const theta = (hsv.h * Math.PI) / 180;
  return (
    <dialog
      className="preferences-dialog"
      ref={dialog}
      aria-labelledby="preferences-title"
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const rect = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
          )
            onClose();
        }
      }}
    >
      <div className="preferences-heading">
        <div>
          <Settings2 size={21} />
          <h2 id="preferences-title">Settings</h2>
        </div>
        <button
          aria-label="Close settings"
          className="preferences-close"
          onClick={onClose}
          autoFocus
        >
          <X size={19} />
        </button>
      </div>
      <section className="preference-section">
        <div className="preference-label">
          <h3>Accent color</h3>
          <button
            className="reset-accent"
            onClick={() => {
              setHsv(hexToHsv(DEFAULT_ACCENT));
              onAccentChange(DEFAULT_ACCENT);
            }}
          >
            <RotateCcw size={13} /> Reset
          </button>
        </div>
        <p>Choose a color for buttons, highlights, and progress bars.</p>
        <div className="accent-controls">
          <div
            className="color-wheel"
            role="group"
            aria-label="Accent color wheel"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              wheel(event);
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                wheel(event);
            }}
            onPointerUp={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
          >
            <div
              className="wheel-darkness"
              style={{ opacity: 1 - hsv.v / 100 }}
            />
            <span
              className="wheel-handle"
              style={{
                left: `${50 + (Math.cos(theta) * hsv.s) / 2}%`,
                top: `${50 + (Math.sin(theta) * hsv.s) / 2}%`,
                backgroundColor: accent,
              }}
            />
          </div>
          <div className="color-sliders">
            {(["h", "s", "v"] as const).map((key, index) => (
              <label key={key}>
                <span>
                  {["Hue", "Saturation", "Brightness"][index]}
                  <small>
                    {Math.round(hsv[key])}
                    {key === "h" ? "°" : "%"}
                  </small>
                </span>
                <input
                  type="range"
                  min="0"
                  max={key === "h" ? 359 : 100}
                  value={hsv[key]}
                  onChange={(event) =>
                    change({ [key]: Number(event.target.value) })
                  }
                />
              </label>
            ))}
            <label className="hex-field">
              <span
                className="accent-sample"
                style={{ backgroundColor: accent }}
              />
              <input
                aria-label="Accent hex color"
                value={hex}
                maxLength={7}
                spellCheck={false}
                onChange={(event) => {
                  const value = event.target.value;
                  setHex(value);
                  if (isHexColor(value)) {
                    setHsv(hexToHsv(value));
                    onAccentChange(value.toLowerCase());
                  }
                }}
                onBlur={() => setHex(accent.toUpperCase())}
              />
            </label>
          </div>
        </div>
      </section>
      <section className="preference-section save-preference">
        <h3>Save converted ads to</h3>
        <p>
          {busy
            ? "You can change the folder when the current export finishes."
            : "New exports are saved here. Your choice is remembered."}
        </p>
        <div className="saved-location" title={outputDir}>
          <FolderOpen size={18} />
          <span>{outputDir || "Choose a folder in the desktop app"}</span>
        </div>
        <button
          className="change-folder-button"
          disabled={busy}
          onClick={() => void onChooseFolder()}
        >
          <FolderOpen size={16} /> Change save folder
        </button>
        {error && (
          <p className="preference-error" role="alert">
            {error}
          </p>
        )}
      </section>
      <div className="preferences-footer">
        <span>Changes are saved automatically.</span>
        <button className="convert-button" onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  );
}
