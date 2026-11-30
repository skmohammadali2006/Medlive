#!/usr/bin/env python3
"""Patch Dioxus-generated Android mipmap and adaptive launcher icons before Gradle packaging."""

from pathlib import Path
import sys
from PIL import Image

DENSITIES = {
    "mdpi": (48, 108),
    "hdpi": (72, 162),
    "xhdpi": (96, 216),
    "xxhdpi": (144, 324),
    "xxxhdpi": (192, 432),
}

ADAPTIVE_XML = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
"""

BACKGROUND_COLORS_XML = """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#FFFFFF</color>
</resources>
"""


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(f"Usage: {sys.argv[0]} <source_png> <android_res_dir>")

    source_path = Path(sys.argv[1])
    res_dir = Path(sys.argv[2])
    if not source_path.is_file():
        raise SystemExit(f"Icon source not found: {source_path}")
    if not res_dir.is_dir():
        raise SystemExit(f"Android res directory not found: {res_dir}")

    src = Image.open(source_path).convert("RGBA")

    # Remove Dioxus template vector foregrounds/backgrounds so @mipmap/ic_launcher_foreground wins cleanly.
    for obsolete in (
        res_dir / "drawable" / "ic_launcher_foreground.xml",
        res_dir / "drawable" / "ic_launcher_background.xml",
        res_dir / "drawable-v24" / "ic_launcher_foreground.xml",
    ):
        if obsolete.exists():
            obsolete.unlink()

    for density, (legacy_px, adaptive_px) in DENSITIES.items():
        mipmap_dir = res_dir / f"mipmap-{density}"
        mipmap_dir.mkdir(parents=True, exist_ok=True)

        for obsolete_webp in mipmap_dir.glob("ic_launcher*.webp"):
            obsolete_webp.unlink()

        legacy_icon = src.resize((legacy_px, legacy_px), Image.Resampling.LANCZOS)
        legacy_icon.save(mipmap_dir / "ic_launcher.png", format="PNG")
        legacy_icon.save(mipmap_dir / "ic_launcher_round.png", format="PNG")

        # Place icon inside Android adaptive icon 72dp safe zone on a transparent 108dp canvas.
        fg_size = max(1, round(adaptive_px * 0.72))
        fg_art = src.resize((fg_size, fg_size), Image.Resampling.LANCZOS)
        fg_canvas = Image.new("RGBA", (adaptive_px, adaptive_px), (255, 255, 255, 0))
        offset = (adaptive_px - fg_size) // 2
        fg_canvas.paste(fg_art, (offset, offset), fg_art)
        fg_canvas.save(mipmap_dir / "ic_launcher_foreground.png", format="PNG")

    values_dir = res_dir / "values"
    values_dir.mkdir(parents=True, exist_ok=True)
    (values_dir / "ic_launcher_background.xml").write_text(BACKGROUND_COLORS_XML, encoding="utf-8")

    anydpi_dir = res_dir / "mipmap-anydpi-v26"
    anydpi_dir.mkdir(parents=True, exist_ok=True)
    (anydpi_dir / "ic_launcher.xml").write_text(ADAPTIVE_XML, encoding="utf-8")
    (anydpi_dir / "ic_launcher_round.xml").write_text(ADAPTIVE_XML, encoding="utf-8")
    print(f"Patched Android launcher icons in {res_dir} using {source_path}")


if __name__ == "__main__":
    main()
