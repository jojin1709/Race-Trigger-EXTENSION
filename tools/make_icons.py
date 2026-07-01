"""
Generates the Race Trigger extension icon set.

Renders a single high-resolution master (dark navy rounded-square badge with
a bold gold lightning bolt) and downsamples it with Lanczos filtering to
every size Chrome and Firefox look for, so the icon stays crisp instead of
looking blurry/muddy at 16px like a naively-scaled image would.
"""

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

MASTER = 1024
OUT_DIR = "icons"
SIZES = [16, 32, 48, 96, 128]

# Theme colors (matches styles.css / popup.html / panel.html)
BG_TOP_LEFT = (26, 26, 46)  # #1a1a2e
BG_BOTTOM_RIGHT = (13, 17, 23)  # #0d1117
RING = (88, 166, 255)  # #58a6ff accent blue
BOLT_FILL = (255, 209, 61)  # warm gold - reads clearly at 16px
BOLT_FILL_SHADOW = (196, 142, 10)
BOLT_OUTLINE = (20, 16, 4)


def diagonal_gradient(size, c1, c2):
    ramp = np.linspace(0, 1, size * 2)
    idx = np.add.outer(np.arange(size), np.arange(size))
    t = ramp[idx]
    r = (c1[0] + (c2[0] - c1[0]) * t).astype(np.uint8)
    g = (c1[1] + (c2[1] - c1[1]) * t).astype(np.uint8)
    b = (c1[2] + (c2[2] - c1[2]) * t).astype(np.uint8)
    arr = np.dstack([r, g, b])
    return Image.fromarray(arr, mode="RGB")


def bolt_polygon(cx, cy, scale):
    # Google Material "flash_on" glyph, defined on a 24x24 grid:
    # M7,2 V13 H10 V22 L17,10 H13 L17,2 H7 Z
    pts = [
        (7, 2),
        (7, 13),
        (10, 13),
        (10, 22),
        (17, 10),
        (13, 10),
        (17, 2),
        (7, 2),
    ]
    out = []
    for x, y in pts:
        # Center the 24x24 glyph box, then apply scale.
        out.append((cx + (x - 12) * scale, cy + (y - 12) * scale))
    return out


def make_master(detailed=True, bolt_scale_factor=0.62):
    S = MASTER
    corner_radius = int(S * 0.22)

    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # --- Background: rounded square, diagonal navy gradient ---
    bg_rgb = diagonal_gradient(S, BG_TOP_LEFT, BG_BOTTOM_RIGHT).convert("RGBA")
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, S - 1, S - 1], radius=corner_radius, fill=255
    )
    bg_rgb.putalpha(mask)
    canvas.alpha_composite(bg_rgb)

    if detailed:
        # --- Subtle top-left glow for depth (only survives downsampling at
        # larger sizes; at 16/32px it just turns into noise, so we skip it
        # for the "small" variant). ---
        glow = Image.new("L", (S, S), 0)
        ImageDraw.Draw(glow).ellipse(
            [-S * 0.35, -S * 0.35, S * 0.65, S * 0.65], fill=90
        )
        glow = glow.filter(ImageFilter.GaussianBlur(S * 0.12))
        glow_layer = Image.new("RGBA", (S, S), RING + (255,))
        glow_layer.putalpha(Image.composite(glow, Image.new("L", (S, S), 0), mask))
        canvas.alpha_composite(glow_layer)

    # --- Thin accent ring around the badge edge ---
    ring_layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    rd = ImageDraw.Draw(ring_layer)
    ring_width = max(2, int(S * (0.012 if detailed else 0.02)))
    rd.rounded_rectangle(
        [
            ring_width / 2,
            ring_width / 2,
            S - 1 - ring_width / 2,
            S - 1 - ring_width / 2,
        ],
        radius=corner_radius,
        outline=RING + (140,),
        width=ring_width,
    )
    canvas.alpha_composite(ring_layer)

    # --- Lightning bolt ---
    bolt_scale = S / 24 * bolt_scale_factor
    cx, cy = S / 2, S / 2 + S * 0.01

    if detailed:
        # Soft drop shadow, then shaded two-tone fill, then outline — reads
        # nicely once you have enough pixels to render the subtlety.
        shadow_layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        ImageDraw.Draw(shadow_layer).polygon(
            bolt_polygon(cx + S * 0.012, cy + S * 0.018, bolt_scale),
            fill=(0, 0, 0, 130),
        )
        shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(S * 0.01))
        canvas.alpha_composite(shadow_layer)

        bolt_layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        bd = ImageDraw.Draw(bolt_layer)
        outline_w = max(2, int(S * 0.018))
        bd.polygon(bolt_polygon(cx, cy, bolt_scale), fill=BOLT_FILL_SHADOW)
        bd.polygon(
            bolt_polygon(cx - S * 0.006, cy - S * 0.008, bolt_scale * 0.97),
            fill=BOLT_FILL,
        )
        bd.line(
            bolt_polygon(cx, cy, bolt_scale) + [bolt_polygon(cx, cy, bolt_scale)[0]],
            fill=BOLT_OUTLINE,
            width=outline_w,
            joint="curve",
        )
        canvas.alpha_composite(bolt_layer)
    else:
        # Flat, solid, high-contrast bolt — no outline stroke, since at
        # 16/32px a stroke thick enough to survive downsampling ends up
        # swallowing the whole thin glyph into a dark blob. Contrast against
        # the dark navy background is what keeps this legible instead.
        bolt_layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        bd = ImageDraw.Draw(bolt_layer)
        pts = bolt_polygon(cx, cy, bolt_scale)
        bd.polygon(pts, fill=BOLT_FILL)
        canvas.alpha_composite(bolt_layer)

    return canvas


def main():
    detailed_master = make_master(detailed=True, bolt_scale_factor=0.62)
    small_master = make_master(detailed=False, bolt_scale_factor=0.74)

    resample = getattr(getattr(Image, "Resampling", Image), "LANCZOS")
    for size in SIZES:
        source = small_master if size <= 32 else detailed_master
        resized = source.resize((size, size), resample)
        path = f"{OUT_DIR}/icon{size}.png"
        resized.save(path)
        print(f"wrote {path}")


if __name__ == "__main__":
    main()
