
import asyncio
import time
import uuid
from pathlib import Path

from fastapi import (
    FastAPI,
    WebSocket,
    WebSocketDisconnect,
    UploadFile,
    File,
    Form,
    HTTPException,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from backend.chat import manager
from backend.upload import (
    UPLOADS,
    BASE_DIR,
    MAX_FILE_SIZE,
    create_track,
    public_track,
    delete_track_files,
    validate_extension,
    new_track_id,
)


app = FastAPI(title="Listening Room API")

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
    StaticFiles(directory=str(UPLOADS)),
    name="media",
)

current_track = None
current_track_started_at = None

queue = []

state_lock = asyncio.Lock()


def playback_payload():
    now = time.time()

    position = 0.0

    if current_track_started_at is not None:
        position = max(0, now - current_track_started_at)

    return {
        "type": "playback",
        "track": public_track(current_track),
        "queue": [
            public_track(track)
            for track in queue
        ],
        "started_at": current_track_started_at,
        "position": position,
        "server_time": now,
    }


async def broadcast_playback():
    await manager.broadcast(playback_payload())


@app.on_event("startup")
async def startup():

    global current_track
    global current_track_started_at

    base_path = UPLOADS / "base.flac"

    if not base_path.exists():
        return

    try:
        track = create_track(
            base_path,
            "base",
            {
                "id": "system",
                "name": "System",
            },
        )

        track["_is_base"] = True

        current_track = track
        current_track_started_at = time.time()

        print("Base track loaded:", track["title"])

    except Exception as error:
        print("Could not load base track:", error)


@app.get("/")
async def root():
    return {
        "name": "Listening Room API",
        "status": "online",
    }


@app.get("/queue")
async def get_queue():
    async with state_lock:
        return playback_payload()


@app.post("/upload")
async def upload_audio(
    file: UploadFile = File(...),
    name: str = Form("Guest"),
    user_id: str = Form(None),
):
    global current_track
    global current_track_started_at

    original_name = (
        (file.filename or "audio")
        .replace("\\", "/")
        .split("/")[-1]
    )

    try:
        extension = validate_extension(original_name)
    except ValueError as error:
        raise HTTPException(
            status_code=400,
            detail=str(error),
        )

    track_id = new_track_id()
    file_path = UPLOADS / f"{track_id}{extension}"

    uploader = {
        "id": (
            str(user_id).strip()[:64]
            if user_id else str(uuid.uuid4())
        ),
        "name": str(name).strip()[:20] or "Guest",
    }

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
                        detail="Maximum file size is 50 MB.",
                    )

                output.write(chunk)

        if size == 0:
            raise HTTPException(
                status_code=400,
                detail="Empty audio file.",
            )

        track = create_track(
            file_path,
            track_id,
            uploader,
        )

        async with state_lock:
            if current_track is None:
                current_track = track
                current_track_started_at = time.time()
                queue_position = 0
            else:
                queue.append(track)
                queue_position = len(queue)

            response_track = public_track(track)

            await broadcast_playback()

        return {
            "success": True,
            "track": response_track,
            "queue_position": queue_position,
        }

    except HTTPException:
        file_path.unlink(missing_ok=True)

        for cover in (UPLOADS / "covers").glob(
            f"{track_id}.*"
        ):
            cover.unlink(missing_ok=True)

        raise

    except Exception as error:
        file_path.unlink(missing_ok=True)

        for cover in (UPLOADS / "covers").glob(
            f"{track_id}.*"
        ):
            cover.unlink(missing_ok=True)

        print("Upload error:", error)

        raise HTTPException(
            status_code=500,
            detail="Could not process audio file.",
        )

    finally:
        await file.close()


async def websocket_endpoint(websocket: WebSocket):
    global current_track
    global current_track_started_at

    await manager.connect(websocket)

    user = {
        "id": (
            websocket.query_params.get("user_id")
            or str(uuid.uuid4())
        ),
        "name": (
            websocket.query_params.get("name")
            or "Guest"
        )[:20],
    }

    try:
        async with state_lock:
            await manager.send(
                websocket,
                playback_payload(),
            )

        await manager.send(
            websocket,
            {
                "type": "user",
                "user": user,
            },
        )

        while True:
            data = await websocket.receive_json()

            if not isinstance(data, dict):
                continue

            kind = data.get("type")

            if kind == "chat":
                message = str(
                    data.get("text", "")
                ).strip()[:500]

                if not message:
                    continue

                await manager.broadcast({
                    "type": "chat",
                    "id": str(uuid.uuid4()),
                    "user": user,
                    "name": user["name"],
                    "text": message,
                    "timestamp": time.time(),
                })

            elif kind == "track_ended":
                track_id = data.get("track_id")

                if not isinstance(track_id, str):
                    continue

                finished_track = None

                async with state_lock:
                    if (
                        current_track is None
                        or current_track["id"] != track_id
                    ):
                        continue

                    if queue:
                        finished_track = current_track
                        current_track = queue.pop(0)
                    current_track_started_at = time.time()

                    await broadcast_playback()

                if finished_track is not None:
                    delete_track_files(finished_track)

            elif kind == "ping":
                await manager.send(
                    websocket,
                    {
                        "type": "pong",
                        "timestamp": time.time(),
                    },
                )

    except WebSocketDisconnect:
        await manager.disconnect(websocket)

    except Exception as error:
        print("WebSocket error:", error)
        await manager.disconnect(websocket)


app.websocket("/ws")(websocket_endpoint)
app.websocket("/chat")(websocket_endpoint)
