
import uuid
from pathlib import Path

from mutagen import File as MutagenFile


from backend.color_extractor import (
    extract_album_art,
    extract_audio_colors,
    DEFAULT_COLORS,
)
BASE_DIR = Path(__file__).parent
UPLOADS = BASE_DIR / "uploads"
COVERS = UPLOADS / "covers"

UPLOADS.mkdir(parents=True, exist_ok=True)
COVERS.mkdir(parents=True, exist_ok=True)

MAX_FILE_SIZE = 50 * 1024 * 1024

ALLOWED_EXTENSIONS = {
    ".mp3",
    ".wav",
    ".ogg",
    ".m4a",
    ".aac",
    ".flac",
}


def get_tag(tags, *keys):
    if not tags:
        return None

    for key in keys:
        value = tags.get(key)

        if value is None:
            continue

        try:
            if hasattr(value, "text"):
                value = value.text[0]
            elif isinstance(value, (list, tuple)):
                value = value[0]

            if value is not None:
                return str(value).strip()
        except (IndexError, TypeError, AttributeError):
            continue

    return None


def create_track(
    file_path: Path,
    track_id: str,
    uploader: dict,
) -> dict:
    audio_data = file_path.read_bytes()

    try:
        audio = MutagenFile(file_path)
    except Exception:
        audio = None

    tags = audio.tags if audio else None

    info = audio.info if audio else None

    duration = (
        float(info.length)
        if info and getattr(info, "length", None)
        else 0.0
    )

    title = (
        get_tag(tags, "title", "TIT2", "\xa9nam")
        or file_path.stem
    )

    artist = (
        get_tag(tags, "artist", "TPE1", "\xa9ART")
        or "Unknown Artist"
    )

    album = (
        get_tag(tags, "album", "TALB", "\xa9alb")
        or "Unknown Album"
    )

    artwork = extract_album_art(audio_data)

    artwork_url = None

    if artwork:
        try:
            cover_id = track_id
            cover_path = COVERS / f"{cover_id}.jpg"

            from PIL import Image
            from io import BytesIO

            image = Image.open(BytesIO(artwork))
            image.convert("RGB").save(
                cover_path,
                format="JPEG",
                quality=90
            )

            artwork_url = f"/media/covers/{cover_id}.jpg"

        except Exception:
            artwork_url = None

    colors = (
        extract_audio_colors(audio_data)
        if artwork
        else DEFAULT_COLORS.copy()
    )

    return {
        "id": track_id,
        "title": title,
        "artist": artist,
        "album": album,
        "duration": duration,
        "filename": file_path.name,
        "url": f"/media/{file_path.name}",
        "artwork": artwork_url,
        "colors": colors,
        "uploader": {
            "id": uploader.get("id"),
            "name": uploader.get("name", "Guest"),
        },
        "_path": str(file_path),
        "_is_base": False,
    }


def public_track(track: dict | None) -> dict | None:
    if track is None:
        return None

    return {
        key: value
        for key, value in track.items()
        if not key.startswith("_")
    }


def delete_track_files(track: dict | None):
    if not track or track.get("_is_base"):
        return

    path = track.get("_path")

    if path:
        Path(path).unlink(missing_ok=True)

    track_id = track.get("id")

    if track_id:
        for cover in COVERS.glob(f"{track_id}.*"):
            cover.unlink(missing_ok=True)


def validate_extension(filename: str) -> str:
    extension = Path(filename).suffix.lower()

    if extension not in ALLOWED_EXTENSIONS:
        raise ValueError("Unsupported audio format.")

    return extension


def new_track_id() -> str:
    return str(uuid.uuid4())
