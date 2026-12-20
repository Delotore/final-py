import asyncio
import base64
import uuid
import time
from pathlib import Path

from PIL import Image
from io import BytesIO

from fastapi import (
    FastAPI,
    WebSocket,
    WebSocketDisconnect,
    UploadFile,
    File,
    HTTPException,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from mutagen import File as MutagenFile
from mutagen.flac import Picture

app = FastAPI(title="Listening Room API")

BASE_DIR = Path(__file__).parent
UPLOADS = BASE_DIR / "uploads"
COVERS = UPLOADS / "covers"

UPLOADS.mkdir(parents=True, exist_ok=True)
COVERS.mkdir(parents=True, exist_ok=True)

BASE_TRACK_PATH = UPLOADS / "base.flac"

ALLOWED_EXTENSIONS = {
    ".mp3",
    ".wav",
    ".ogg",
    ".m4a",
    ".aac",
    ".flac",
}

MAX_FILE_SIZE = 50 * 1024 * 1024

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount(
    "/media",
    StaticFiles(directory=UPLOADS),
    name="media",
)

current_track = None

queue = []
current_track_started_at = time.time()


state_lock = asyncio.Lock()


class ConnectionManager:

    def __init__(self):
        self.clients: set[WebSocket] = set()

    async def connect(self, websocket: WebSocket):

        await websocket.accept()
        self.clients.add(websocket)

        await websocket.send_json({
            "type": "room_state",
            "current_track": current_track,
            "queue": queue,
            "started_at": current_track_started_at,
            "server_time": time.time(),
        })

    def disconnect(self, websocket: WebSocket):
        self.clients.discard(websocket)

    async def broadcast(self, payload: dict):
        dead = []
        for client in list(self.clients):
            try:
                await client.send_json(payload)
            except Exception:
                dead.append(client)
        for client in dead:
            self.disconnect(client)


manager = ConnectionManager()


async def broadcast_playback():
    await manager.broadcast({
        "type": "playback_updated",
        "current_track": current_track,
        "queue": queue,
        "started_at": current_track_started_at,
        "server_time": time.time()
    })


def extract_metadata(file_path: Path):
    fallback = {
        "title": file_path.stem,
        "artist": "Unknown artist",
    }
    try:
        audio = MutagenFile(str(file_path), easy=True)
        if audio is None:
            return fallback

        title = audio.get("title", [file_path.stem])
        artist = audio.get("artist", ["Unknown artist"])

        return {
            "title": str(title[0]) if title else file_path.stem,
            "artist": str(artist[0]) if artist else "Unknown artist",
        }

    except Exception as error:
        print("Metadata error:", error)
        return fallback


def extract_cover(file_path: Path, track_id: str):
    try:
        audio = MutagenFile(str(file_path))
        if audio is None or audio.tags is None:
            return None
        image_data = None

        # MP3 / ID3
        if hasattr(audio.tags, "getall"):

            pictures = audio.tags.getall("APIC")

            if pictures:
                image_data = pictures[0].data

        # FLAC
        if image_data is None and hasattr(audio, "pictures"):

            if audio.pictures:
                image_data = audio.pictures[0].data

        # M4A / MP4
        if image_data is None:

            pictures = audio.tags.get("covr", [])

            if pictures:
                image_data = bytes(pictures[0])

        # OGG
        if image_data is None:

            encoded = audio.tags.get(
                "metadata_block_picture", []
            )
            if encoded:

                picture = Picture(
                    base64.b64decode(encoded[0])
                )

                image_data = picture.data

        if not image_data:
            return None
        if image_data.startswith(b"\x89PNG"):
            extension = ".png"
        elif image_data.startswith(b"GIF8"):
            extension = ".gif"
        else:
            extension = ".jpg"

        filename = f"{track_id}{extension}"
        cover_path = COVERS / filename

        cover_path.write_bytes(image_data)

        return f"/media/covers/{filename}"

    except Exception as error:
        print("Cover extraction error:", error)
        return None


def linearize(v: float) -> float:
    v /= 255
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


def rgb_to_lab(r: int, g: int, b: int):
    r, g, b = linearize(r), linearize(g), linearize(b)

    l = (0.4122214708*r + 0.5363325363*g + 0.0514459929*b) ** (1/3)
    m = (0.2119034982*r + 0.6806995451*g + 0.1073969566*b) ** (1/3)
    s = (0.0883024619*r + 0.2817188376*g + 0.6299787005*b) ** (1/3)

    return (
        0.2104542553*l + 0.793617785*m - 0.0040720468*s,
        1.9779984951*l - 2.428592205*m + 0.4505937099*s,
        0.0259040371*l + 0.7827717662*m - 0.808675766*s,
    )


def lab_to_hex(color) -> str:
    L, a, b = color

    l = (L + 0.3963377774*a + 0.2158037573*b) ** 3
    m = (L - 0.1055613458*a - 0.0638541728*b) ** 3
    s = (L - 0.0894841775*a - 1.291485548*b) ** 3

    r = 4.0767416621*l - 3.3077115913*m + 0.2309699292*s
    g = -1.2684380046*l + 2.6097574011*m - 0.3413193965*s
    blue = -0.0041960863*l - 0.7034186147*m + 1.707614701*s

    def encode(v):
        v = max(0, min(1, v))
        value = 12.92*v if v <= 0.0031308 else 1.055*(v ** (1/2.4)) - 0.055
        return round(value * 255)

    return "#{:02x}{:02x}{:02x}".format(
        encode(r), encode(g), encode(blue)
    )


def color_distance(a, b):
    return sum((x - y) ** 2 for x, y in zip(a, b))


def extract_track_colors(image_data: bytes):
    fallback = {
        "bright": "#b8a4e8",
        "dark": "#171525",
    }

    try:
        image = Image.open(BytesIO(image_data)).convert("RGBA")
        image = image.resize((100, 100))

        pixels = []

        for r, g, b, alpha in image.getdata():
            if alpha < 200:
                continue
            pixels.append(rgb_to_lab(r, g, b))

        if not pixels:
            return fallback

        k = min(8, len(pixels))
        centers = [pixels[0]]

        while len(centers) < k:
            farthest = max(
                pixels,
                key=lambda color: min(
                    color_distance(color, center)
                    for center in centers
                )
            )
            centers.append(farthest)

        assignments = [0] * len(pixels)

        for _ in range(15):
            sums = [[0.0, 0.0, 0.0, 0] for _ in range(k)]

            for index, color in enumerate(pixels):
                best = min(
                    range(k),
                    key=lambda j: color_distance(color, centers[j])
                )

                assignments[index] = best

                sums[best][0] += color[0]
                sums[best][1] += color[1]
                sums[best][2] += color[2]
                sums[best][3] += 1

            for i, item in enumerate(sums):
                if item[3]:
                    centers[i] = (
                        item[0] / item[3],
                        item[1] / item[3],
                        item[2] / item[3],
                    )

        populations = [assignments.count(i) / len(pixels) for i in range(k)]

        clusters = [
            (centers[i], populations[i])
            for i in range(k)
            if populations[i] > 0
        ]

        def chroma(color):
            return (color[1] ** 2 + color[2] ** 2) ** 0.5

        def score(cluster, bright):
            color, population = cluster
            return (
                (color[0] if bright else 1 - color[0])
                + min(chroma(color), 0.3) * 0.35
                + population ** 0.5 * 0.08
            )

        bright = max(clusters, key=lambda c: score(c, True))
        dark = max(clusters, key=lambda c: score(c, False))

        return {
            "bright": lab_to_hex(bright[0]),
            "dark": lab_to_hex(dark[0]),
        }

    except Exception as error:
        print("Color extraction error:", error)
        return fallback


def create_track(file_path: Path, track_id: str):
    metadata = extract_metadata(file_path)
    cover = extract_cover(file_path, track_id)

    colors = None

    if cover:
        cover_path = UPLOADS / cover.removeprefix("/media/")
        if cover_path.exists():
            colors = extract_track_colors(cover_path.read_bytes())

    return {
        "id": track_id,
        "title": metadata["title"],
        "artist": metadata["artist"],
        "filename": file_path.name,
        "url": f"/media/{file_path.name}",
        "cover": cover,
        "colors": colors,
    }


def delete_track_files(track: dict):

    track_id = track.get("id")

    if not track_id or track_id == "base":
        return

    filename = track.get("filename")

    if filename:
        audio_path = UPLOADS / Path(filename).name

        if audio_path.resolve() != BASE_TRACK_PATH.resolve():
            audio_path.unlink(missing_ok=True)

    for cover_path in COVERS.glob(f"{track_id}.*"):
        cover_path.unlink(missing_ok=True)

    print(f"Deleted played track: {track_id}")


if BASE_TRACK_PATH.exists():

    current_track = create_track(
        BASE_TRACK_PATH,
        "base",
    )

    current_track_started_at = time.time()

    print(
        f"Base track loaded: "
        f"{current_track['title']}"
    )
else:
    print(
        "WARNING: backend/uploads/base.flac not found. "
        "The first uploaded track will start playback."
    )


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):

    global current_track
    global current_track_started_at

    await manager.connect(websocket)
    try:
        while True:
            data = await websocket.receive_json()
            kind = data.get("type")

            if kind == "chat":
                text = str(
                    data.get("text", "")
                ).strip()[:500]
                name = str(
                    data.get("name", "Guest")
                ).strip()[:20] or "Guest"
                if not text:
                    continue
                await manager.broadcast({
                    "type": "chat",
                    "id": str(uuid.uuid4()),
                    "name": name,
                    "text": text,
                })

            elif kind == "track_ended":
                track_id = data.get("track_id")

                if not isinstance(track_id, str):
                    continue

                async with state_lock:
                    if (
                        current_track is None
                        or current_track["id"] != track_id
                    ):
                        continue

                    if not queue:
                        continue

                    finished_track = current_track
                    current_track = queue.pop(0)
                    current_track_started_at = time.time()

                    delete_track_files(finished_track)

                await broadcast_playback()

    except WebSocketDisconnect:
        manager.disconnect(websocket)
    except Exception as error:
        print("WebSocket error:", error)
        manager.disconnect(websocket)


@app.post("/upload")
async def upload_audio(file: UploadFile = File(...)):
    global current_track
    global current_track_started_at

    original_name = (
        (file.filename or "audio")
        .replace("\\", "/")
        .split("/")[-1]
    )

    extension = Path(original_name).suffix.lower()

    if extension not in ALLOWED_EXTENSIONS:
        await file.close()
        raise HTTPException(
            status_code=400,
            detail="Unsupported audio format."
        )

    track_id = str(uuid.uuid4())
    filename = f"{track_id}{extension}"
    file_path = UPLOADS / filename

    size = 0

    try:
        with file_path.open("wb") as output:
            while True:
                chunk = await file.read(1024 * 1024)

                if not chunk:
                    break

                size += len(chunk)

                if size > MAX_FILE_SIZE:
                    raise HTTPException(
                        status_code=413,
                        detail="Maximum file size is 50 MB."
                    )

                output.write(chunk)

        if size == 0:
            raise HTTPException(
                status_code=400,
                detail="Empty audio file."
            )

        track = create_track(file_path, track_id)

        async with state_lock:
            if current_track is None:
                current_track = track
                current_track_started_at = time.time()
            else:
                queue.append(track)

            await broadcast_playback()

        return {
            "success": True,
            "track": track,
            "queue_position": (
                len(queue) if track["id"] != (
                    current_track or {}
                ).get("id") else 0
            )
        }

    except Exception:
        file_path.unlink(missing_ok=True)

        for cover in COVERS.glob(f"{track_id}.*"):
            cover.unlink(missing_ok=True)

        raise

    finally:
        await file.close()


@app.get("/queue")
async def get_queue():

    return {
        "current_track": current_track,
        "queue": queue,
    }
