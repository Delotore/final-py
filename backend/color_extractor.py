from io import BytesIO
import base64
import colorsys
import math

from PIL import Image
from mutagen import File as MutagenFile
from mutagen.flac import Picture

DEFAULT_COLORS = {
    "accent": "#000000",
    "background": "#ffffff",
}

MIN_COLOR_DISTANCE = 90



def extract_album_art(audio_data: bytes) -> bytes | None:
    try:
        audio = MutagenFile(BytesIO(audio_data))
    except Exception:
        return None

    if audio is None:
        return None

    # FLAC pictures can exist independently of regular tags.
    pictures = getattr(audio, "pictures", None)

    if pictures:
        return pictures[0].data

    tags = audio.tags

    if tags is None:
        return None

    # MP3 / ID3
    for tag in tags.values():
        if getattr(tag, "FrameID", None) == "APIC":
            return tag.data

    # MP4 / M4A
    if "covr" in tags:
        try:
            return bytes(tags["covr"][0])
        except Exception:
            pass

    # OGG / OPUS
    for key in ("metadata_block_picture", "METADATA_BLOCK_PICTURE"):
        if key in tags:
            try:
                picture = Picture(
                    base64.b64decode(tags[key][0])
                )
                return picture.data
            except Exception:
                pass

    for key in ("coverart", "COVERART"):
        if key in tags:
            try:
                return base64.b64decode(tags[key][0])
            except Exception:
                pass

    return None



def rgb_to_hex(rgb):
    return "#{:02x}{:02x}{:02x}".format(*rgb)


def luminance(rgb):
    """Calculate relative luminance."""

    values = []

    for channel in rgb:
        channel /= 255
        if channel <= 0.04045:
            values.append(channel / 12.92)
        else:
            values.append(((channel + 0.055) / 1.055) ** 2.4)

    return (
        0.2126 * values[0]
        + 0.7152 * values[1]
        + 0.0722 * values[2]
    )


def rgb_to_hex(rgb):
    return "#{:02x}{:02x}{:02x}".format(*rgb)


def luminance(rgb):
    """Calculate WCAG relative luminance."""

    channels = []

    for channel in rgb:
        channel = channel / 255

        if channel <= 0.04045:
            channels.append(channel / 12.92)
        else:
            channels.append(
                ((channel + 0.055) / 1.055) ** 2.4
            )

    return (
        0.2126 * channels[0]
        + 0.7152 * channels[1]
        + 0.0722 * channels[2]
    )


def color_distance(a, b):
    return math.sqrt(
        sum((x - y) ** 2 for x, y in zip(a, b))
    )


def extract_colors(image_data: bytes) -> dict:
    try:
        image = Image.open(BytesIO(image_data))
        image = image.convert("RGB")
        image.thumbnail((150, 150))

        quantized = image.quantize(
            colors=24,
            method=Image.Quantize.MEDIANCUT
        )

        palette = quantized.getpalette()
        counts = quantized.getcolors(256)

        if not palette or not counts:
            return DEFAULT_COLORS.copy()

        colors = []

        for population, index in counts:
            offset = index * 3

            rgb = tuple(
                palette[offset:offset + 3]
            )

            r, g, b = [v / 255 for v in rgb]
            h, s, v = colorsys.rgb_to_hsv(r, g, b)

            colors.append({
                "rgb": rgb,
                "hex": rgb_to_hex(rgb),
                "population": population,
                "saturation": s,
                "brightness": v,
                "luminance": luminance(rgb),
            })

        background_candidates = [
            c for c in colors
            if c["brightness"] >= 0.72
            and c["luminance"] >= 0.45
        ]

        if background_candidates:
            background = max(
                background_candidates,
                key=lambda c: (
                    c["population"]
                    * (0.5 + c["luminance"])
                )
            )
        else:
            background = {
                "rgb": (255, 255, 255),
                "hex": "#ffffff",
            }

        accent_candidates = [
            c for c in colors
            if c["saturation"] > 0.25
            and c["brightness"] > 0.25
        ]

        if not accent_candidates:
            accent_candidates = colors

        def accent_score(color):
            distance = color_distance(
                color["rgb"],
                background["rgb"]
            )

            return (
                color["population"]
                * (0.3 + color["saturation"])
                * (0.5 + min(distance / 255, 1))
            )

        accent = max(
            accent_candidates,
            key=accent_score
        )

        if color_distance(
            accent["rgb"],
            background["rgb"]
        ) < MIN_COLOR_DISTANCE:

            alternatives = [
                c for c in colors
                if color_distance(
                    c["rgb"],
                    background["rgb"]
                ) >= MIN_COLOR_DISTANCE
            ]

            if alternatives:
                accent = max(
                    alternatives,
                    key=accent_score
                )
            else:
                accent = {
                    "rgb": (0, 0, 0),
                    "hex": "#000000",
                }

        return {
            "accent": accent["hex"],
            "background": background["hex"],
        }

    except Exception:
        return DEFAULT_COLORS.copy()


def extract_audio_colors(audio_data: bytes) -> dict:
    artwork = extract_album_art(audio_data)

    if artwork is None:
        return DEFAULT_COLORS.copy()

    return extract_colors(artwork)
