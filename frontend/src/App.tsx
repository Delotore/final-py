
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ChangeEvent } from "react";

import "./style.css";

const API = "http://127.0.0.1:8000";
const WS = "ws://127.0.0.1:8000/ws";

type User = {
  id: string;
  name: string;
};

type Message = {
  id: string;
  name: string;
  text: string;
  timestamp?: number;
  user?: User;
};

type TrackColors = {
  accent: string;
  background: string;
};

type Track = {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  filename: string;
  url: string;
  artwork: string | null;
  colors: TrackColors;
  uploader: User;
};

type PlaybackEvent = {
  type: "playback";
  track: Track | null;
  queue: Track[];
  started_at: number | null;
  position: number;
  server_time: number;
};

type ChatEvent = {
  type: "chat";
  id: string;
  name: string;
  text: string;
  timestamp?: number;
  user?: User;
};

type UserEvent = {
  type: "user";
  user: User;
};

type ServerMessage = PlaybackEvent | ChatEvent | UserEvent;

const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds)) return "0:00";

  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const remaining = total % 60;

  return `${minutes}:${String(remaining).padStart(2, "0")}`;
};

const getMediaUrl = (url: string | null) => {
  if (!url) return null;

  return url.startsWith("http") ? url : `${API}${url}`;
};

export default function App() {
  const [user, setUser] = useState<User>(() => {
    let id = localStorage.getItem("user_id");

    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem("user_id", id);
    }

    return {
      id,
      name: localStorage.getItem("room_username") || "Guest",
    };
  });

  const [messages, setMessages] = useState<Message[]>([]);
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [queue, setQueue] = useState<Track[]>([]);

  const [text, setText] = useState("");
  const [connected, setConnected] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  const [position, setPosition] = useState(0);
  const [serverTime, setServerTime] = useState(0);
  const [now, setNow] = useState(Date.now() / 1000);

  const socket = useRef<WebSocket | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  const startedAtRef = useRef<number | null>(null);
  const serverOffsetRef = useRef(0);
  const currentTrackRef = useRef<Track | null>(null);

  // Keep localStorage synchronized with user information.
  useEffect(() => {
    localStorage.setItem("room_username", user.name);
    localStorage.setItem("user_id", user.id);
  }, [user]);

  // Keep track reference current for asynchronous callbacks.
  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);

  // WebSocket connection.
  useEffect(() => {
    let stopped = false;
    let reconnectTimer: number | undefined;

    function connect() {
      if (stopped) return;

      const ws = new WebSocket(
        `${WS}?user_id=${encodeURIComponent(user.id)}&name=${encodeURIComponent(user.name)}`
      );

      socket.current = ws;

      ws.onopen = () => {
        setConnected(true);
        setError("");
        console.log("Connected to listening room");
      };

      ws.onmessage = (event) => {
        try {
          const data: ServerMessage = JSON.parse(event.data);

          switch (data.type) {
            case "playback": {
              serverOffsetRef.current =
                data.server_time - Date.now() / 1000;

              startedAtRef.current = data.started_at;

              setPosition(data.position);
              setServerTime(data.server_time);

              setCurrentTrack(data.track);
              setQueue(data.queue);

              break;
            }

            case "chat": {
              setMessages((previous) => [
                ...previous.slice(-199),
                data,
              ]);

              break;
            }

            case "user": {
              console.log("Connected user:", data.user);
              break;
            }
          }
        } catch (error) {
          console.error("Invalid server message:", error);
        }
      };

      ws.onclose = () => {
        if (socket.current === ws) {
          socket.current = null;
        }

        setConnected(false);

        if (!stopped) {
          reconnectTimer = window.setTimeout(connect, 2000);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    connect();

    return () => {
      stopped = true;

      if (reconnectTimer !== undefined) {
        window.clearTimeout(reconnectTimer);
      }

      socket.current?.close();
      socket.current = null;
    };
  }, [user.id, user.name]);

  // Update displayed playback position.
  useEffect(() => {
    const interval = window.setInterval(() => {
      const current = Date.now() / 1000 + serverOffsetRef.current;

      setNow(current);

      if (startedAtRef.current !== null) {
        setPosition(
          Math.max(0, current - startedAtRef.current)
        );
      }
    }, 500);

    return () => window.clearInterval(interval);
  }, []);

  const syncAudioPosition = useCallback(() => {
    const audio = audioRef.current;

    if (
      !audio ||
      !Number.isFinite(audio.duration) ||
      audio.duration <= 0
    ) {
      return;
    }

    const serverNow = Date.now() / 1000 + serverOffsetRef.current;

    const elapsed = Math.max(
      0,
      serverNow - (startedAtRef.current ?? serverNow)
    );

    const target = elapsed % audio.duration;

    if (Math.abs(audio.currentTime - target) > 1.5) {
      audio.currentTime = target;
    }
  }, []);

  // Synchronize audio whenever the current track changes.
  useEffect(() => {
    const audio = audioRef.current;

    if (!audio || !currentTrack) return;

    if (!soundEnabled) return;

    const handleReady = () => {
      syncAudioPosition();

      audio.play().catch((error) => {
        console.error("Playback error:", error);
        setError("Playback blocked. Enable sound again.");
      });
    };

    if (audio.readyState >= 1) {
      handleReady();
    } else {
      audio.addEventListener("loadedmetadata", handleReady, {
        once: true,
      });
    }

    return () => {
      audio.removeEventListener("loadedmetadata", handleReady);
    };
  }, [currentTrack, soundEnabled, syncAudioPosition]);

  // Playback loop and queue transition.
  function handleTrackEnded() {
    const track = currentTrackRef.current;

    if (!track) return;

    if (socket.current?.readyState !== WebSocket.OPEN) return;

    socket.current.send(
      JSON.stringify({
        type: "track_ended",
        track_id: track.id,
      })
    );
  }

  function enableSound() {
    setError("");

    const audio = audioRef.current;

    if (!audio) {
      setSoundEnabled(true);
      return;
    }

    audio.play()
      .then(() => {
        setSoundEnabled(true);
      })
      .catch(() => {
        setError("Could not start playback. Try again.");
      });
  }

  // Send chat message.
  function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const message = text.trim();

    if (!message) return;

    if (socket.current?.readyState !== WebSocket.OPEN) {
      setError("Not connected to the room.");
      return;
    }

    socket.current.send(
      JSON.stringify({
        type: "chat",
        text: message,
      })
    );

    setText("");
  }

  // Upload audio.
  async function uploadAudio(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (!file) return;

    const formData = new FormData();

    formData.append("file", file);
    formData.append("name", user.name);
    formData.append("user_id", user.id);

    setUploading(true);
    setError("");

    try {
      const response = await fetch(`${API}/upload`, {
        method: "POST",
        body: formData,
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.detail || "Upload failed.");
      }

      console.log("Uploaded track:", result.track);
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Upload failed."
      );
    } finally {
      setUploading(false);
      event.target.value = "";
    }
  }

  const elapsed = currentTrack
    ? currentTrack.duration > 0
      ? position % currentTrack.duration
      : position
    : 0;

  const progress = currentTrack?.duration
    ? Math.min(100, (elapsed / currentTrack.duration) * 100)
    : 0;

  const colors = currentTrack?.colors;

  return (
    <main className="room">

      {/* HEADER */}

      <header className="header">
        <div>
          <h1>Listening Room</h1>

          <p>
            <span
              className={`status-dot ${connected ? "online" : "offline"}`}
            />

            {connected ? "Connected" : "Connecting..."}
          </p>
        </div>

        <div>
          <label htmlFor="username">Username</label>

          <input
            id="username"
            value={user.name}
            maxLength={20}
            onChange={(event) =>
              setUser((previous) => ({
                ...previous,
                name: event.target.value,
              }))
            }
          />
        </div>
      </header>

      {/* AUDIO */}

      {currentTrack && (
        <audio
          key={currentTrack.id}
          ref={audioRef}
          src={getMediaUrl(currentTrack.url) ?? undefined}
          preload="auto"
          loop={queue.length === 0}
          onLoadedMetadata={syncAudioPosition}
          onEnded={handleTrackEnded}
        />
      )}

      {!soundEnabled && (
        <section className="sound-banner">
          <p>Sound is disabled.</p>
          <button onClick={enableSound}>
            Enable sound
          </button>
        </section>
      )}

      {error && (
        <section className="error-banner">
          <span>{error}</span>

          <button onClick={() => setError("")}>
            Dismiss
          </button>
        </section>
      )}

      {/* CURRENT TRACK */}

      <section className="panel">
        <h2>Now playing</h2>

        {currentTrack ? (
          <>
            <div className="track-info">
              <p>
                <span>Title:</span> {currentTrack.title}
              </p>

              <p>
                <span>Artist:</span> {currentTrack.artist}
              </p>

              <p>
                <span>Album:</span> {currentTrack.album}
              </p>

              <p>
                <span>Track ID:</span> {currentTrack.id}
              </p>

              <p>
                <span>Duration:</span>{" "}
                {formatTime(currentTrack.duration)}
              </p>

              <p>
                <span>File:</span> {currentTrack.filename}
              </p>

              <p>
                <span>Audio URL:</span>{" "}
                <a href={getMediaUrl(currentTrack.url) ?? "#"} target="_blank">
                  {currentTrack.url}
                </a>
              </p>

              <p>
                <span>Artwork:</span>{" "}
                {currentTrack.artwork ?? "No artwork"}
              </p>

              <p>
                <span>Uploaded by:</span>{" "}
                {currentTrack.uploader?.name ?? "Unknown"}
              </p>

              <p>
                <span>Uploader ID:</span>{" "}
                {currentTrack.uploader?.id ?? "Unknown"}
              </p>
            </div>

            <div className="playback-info">
              <p>
                Position: {formatTime(elapsed)} /{" "}
                {formatTime(currentTrack.duration)}
              </p>

              <progress value={progress} max={100} />

              <p>
                Playback synchronization:{" "}
                {soundEnabled ? "Enabled" : "Waiting for sound"}
              </p>
            </div>
          </>
        ) : (
          <p>No track is currently playing.</p>
        )}
      </section>

      {/* COLORS */}

      <section className="panel">
        <h2>Extracted colors</h2>

        {colors ? (
          <div className="track-info">
            <p>
              <span>Accent:</span> {colors.accent}
            </p>

            <p>
              <span>Background:</span> {colors.background}
            </p>
          </div>
        ) : (
          <p>No extracted colors available.</p>
        )}
      </section>

      {/* QUEUE */}

      <section className="panel">
        <h2>Queue</h2>

        <p>Total tracks: {queue.length}</p>

        {queue.length > 0 ? (
          <ol>
            {queue.map((track, index) => (
              <li key={track.id}>
                <p>
                  {index + 1}. {track.title}
                </p>

                <p>
                  <span>Artist:</span> {track.artist}
                </p>

                <p>
                  <span>Album:</span> {track.album}
                </p>

                <p>
                  <span>Duration:</span>{" "}
                  {formatTime(track.duration)}
                </p>

                <p>
                  <span>Uploader:</span>{" "}
                  {track.uploader?.name ?? "Unknown"}
                </p>

                <p>
                  <span>ID:</span> {track.id}
                </p>

                <p>
                  <span>Colors:</span>{" "}
                  {track.colors?.accent ?? "N/A"} /{" "}
                  {track.colors?.background ?? "N/A"}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <p>Queue is empty.</p>
        )}

        <div className="upload-section">
          <h3>Upload audio</h3>

          <input
            type="file"
            accept=".mp3,.wav,.ogg,.m4a,.aac,.flac,audio/*"
            disabled={uploading}
            onChange={uploadAudio}
          />

          {uploading && <p>Uploading track...</p>}
        </div>
      </section>

      {/* USER */}

      <section className="panel">
        <h2>Current user</h2>

        <div className="track-info">
          <p>
            <span>ID:</span> {user.id}
          </p>

          <p>
            <span>Name:</span> {user.name}
          </p>

          <p>
            <span>Connection:</span>{" "}
            {connected ? "Online" : "Offline"}
          </p>

          <p>
            <span>Server time:</span>{" "}
            {serverTime
              ? new Date(serverTime * 1000).toLocaleString()
              : "Waiting"}
          </p>

          <p>
            <span>Client time:</span>{" "}
            {new Date(now * 1000).toLocaleString()}
          </p>
        </div>
      </section>

      {/* CHAT */}

      <section className="panel">
        <h2>Chat</h2>

        <div className="chat-messages">
          {messages.map((message) => (
            <article key={message.id}>
              <p>
                <strong>{message.name}</strong>: {message.text}
              </p>

              {message.timestamp && (
                <small>
                  {new Date(
                    message.timestamp * 1000
                  ).toLocaleTimeString()}
                </small>
              )}
            </article>
          ))}

          {messages.length === 0 && (
            <p>No messages yet.</p>
          )}
        </div>

        <form onSubmit={sendMessage}>
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Write a message..."
            maxLength={500}
          />

          <button
            type="submit"
            disabled={!connected || !text.trim()}
          >
            Send
          </button>
        </form>
      </section>

    </main>
  );
}
