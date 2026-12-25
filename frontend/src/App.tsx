import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, CSSProperties, FormEvent } from "react";
import vynyl from "../public/vinyl.png";
import "./style.css";

const API = "http://127.0.0.1:8000";
const WS = "ws://127.0.0.1:8000/ws";

type User = {
  id: string;
  name: string;
};

type Track = {
  id: string;
  title: string;
  artist: string;
  duration: number;
  url: string;
  artwork: string | null;
  colors?: {
    background?: string;
    accent?: string;
  };
  uploader?: User;
};

type ChatMessage = {
  type: "chat";
  id: string;
  name: string;
  text: string;
  timestamp?: number;
  user?: User;
};

type PlaybackMessage = {
  type: "playback";
  track: Track | null;
  queue: Track[];
  started_at: number | null;
  position: number;
  server_time: number;
};

type ServerMessage =
  | PlaybackMessage
  | ChatMessage
  | { type: "user"; user: User };

function createUser(): User {
  let id = localStorage.getItem("user_id");

  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("user_id", id);
  }

  return {
    id,
    name: localStorage.getItem("room_username") || "Guest",
  };
}

function mediaUrl(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  if (/^(https?:|data:|blob:)/i.test(path)) return path;
  return `${API}${path.startsWith("/") ? "" : "/"}${path}`;
}

export default function App() {
  const [user, setUser] = useState<User>(createUser);
  const [name, setName] = useState(
    () => localStorage.getItem("room_username") || "Guest",
  );
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [queue, setQueue] = useState<Track[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [position, setPosition] = useState(0);
  const [connected, setConnected] = useState(false);
  const [message, setMessage] = useState("");
  const [uploading, setUploading] = useState(false);

  const socketRef = useRef<WebSocket | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const serverOffsetRef = useRef(0);
  const basePositionRef = useRef(0);

  useEffect(() => {
    let stopped = false;
    let reconnectTimer: number | undefined;

    const connect = () => {
      if (stopped) return;

      const socket = new WebSocket(
        `${WS}?user_id=${encodeURIComponent(user.id)}&name=${encodeURIComponent(user.name)}`,
      );
      socketRef.current = socket;

      socket.onopen = () => setConnected(true);

      socket.onmessage = (event: MessageEvent<string>) => {
        try {
          const data = JSON.parse(event.data) as ServerMessage;

          if (data.type === "playback") {
            serverOffsetRef.current = data.server_time - Date.now() / 1000;
            startedAtRef.current = data.started_at;
            basePositionRef.current = data.position;
            setPosition(data.position);
            setCurrentTrack(data.track);
            setQueue(data.queue);
          } else if (data.type === "chat") {
            setChatMessages((previous) => [...previous.slice(-199), data]);
          }
        } catch (error) {
          console.error("Invalid server message:", error);
        }
      };

      socket.onclose = () => {
        if (socketRef.current === socket) socketRef.current = null;
        setConnected(false);
        if (!stopped) reconnectTimer = window.setTimeout(connect, 2000);
      };

      socket.onerror = () => socket.close();
    };

    connect();

    return () => {
      stopped = true;
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [user.id, user.name]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (startedAtRef.current === null) {
        setPosition(basePositionRef.current);
        return;
      }

      const serverNow = Date.now() / 1000 + serverOffsetRef.current;
      setPosition(Math.max(0, serverNow - startedAtRef.current));
    }, 500);

    return () => window.clearInterval(interval);
  }, []);

  const syncAndPlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0)
      return;

    const serverNow = Date.now() / 1000 + serverOffsetRef.current;
    const elapsed =
      startedAtRef.current === null
        ? basePositionRef.current
        : Math.max(0, serverNow - startedAtRef.current);
    const target = elapsed % audio.duration;

    if (Math.abs(audio.currentTime - target) > 1.5) audio.currentTime = target;
    audio.play().catch(() => {});
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;

    if (audio.readyState >= 1) {
      syncAndPlay();
      return;
    }

    audio.addEventListener("loadedmetadata", syncAndPlay, { once: true });
    return () => audio.removeEventListener("loadedmetadata", syncAndPlay);
  }, [currentTrack?.id, syncAndPlay]);

  const handleTrackEnded = () => {
    const socket = socketRef.current;
    if (!currentTrack || socket?.readyState !== WebSocket.OPEN) return;

    socket.send(
      JSON.stringify({ type: "track_ended", track_id: currentTrack.id }),
    );
  };

  const sendMessage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = message.trim();
    const socket = socketRef.current;

    if (!text || socket?.readyState !== WebSocket.OPEN) return;

    socket.send(JSON.stringify({ type: "chat", text }));
    setMessage("");
  };

  const uploadTrack = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append("file", file);
    formData.append("name", user.name);
    formData.append("user_id", user.id);

    setUploading(true);

    try {
      const response = await fetch(`${API}/upload`, {
        method: "POST",
        body: formData,
      });
      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.detail || "Upload failed.");
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Upload failed.");
    } finally {
      setUploading(false);
      input.value = "";
    }
  };

  const handleNameChange = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setName(value);
    localStorage.setItem("room_username", value);
    setUser((prev) => ({ ...prev, name: value }));
  };

  const duration = currentTrack?.duration ?? 0;
  const elapsed = duration > 0 ? position % duration : 0;
  const progress = duration > 0 ? Math.min(100, (elapsed / duration) * 100) : 0;
  const pageStyle = {
    "--background-color": currentTrack?.colors?.background || "#ffffff",
    "--accent-color": currentTrack?.colors?.accent || "#111111",
  } as CSSProperties;

  return (
    <main className="app" style={pageStyle}>
      <div className="content">
        {currentTrack && (
          <>
            <audio
              key={currentTrack.id}
              ref={audioRef}
              src={mediaUrl(currentTrack.url)}
              preload="auto"
              loop={queue.length === 0}
              onLoadedMetadata={syncAndPlay}
              onEnded={handleTrackEnded}
            />

            <section className="current-track">
              {currentTrack.artwork && (
                <>
                  <h1 className="LONGASS">
                    <span className="LONGASS-track">
                      <span>{currentTrack?.title}</span>
                      <span aria-hidden="true">{currentTrack?.title}</span>
                    </span>
                  </h1>
                  <div className="vynyl">
                    <img
                      className="album-art"
                      src={mediaUrl(currentTrack.artwork)}
                      alt={`${currentTrack.title} album art`}
                    />
                  </div>
                </>
              )}
            </section>
          </>
        )}

        <section className="chat">
          <input
            className="name-form"
            value={name}
            onChange={handleNameChange}
            placeholder="Your name"
            maxLength={20}
          />
          <div className="chat-messages" aria-live="polite">
            {chatMessages.map((item) => {
              const owner = item.user?.id === user.id;
              return (
                <p key={item.id} className={owner ? "message-owned" : "message"}>
                  <strong>{item.name}:</strong> {item.text}
                </p>
              );
            })}
          </div>
          <form className="message-form" onSubmit={sendMessage}>
            <input
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder="Write a message"
              maxLength={500}
            />
            <button type="submit" disabled={!connected || !message.trim()}>
              Send
            </button>
          </form>
        </section>

        <section className="queue">
          <div className="track-details">
            <h1 className="track-title">CURRENTLY PLAYING</h1>
            <img
              className="album-art-q"
              src={mediaUrl(currentTrack?.artwork)}
              alt={`${currentTrack?.title} album art`}
            />
            <div className="track-details-text">
              <div className="track-title">{currentTrack?.title}</div>
              <div className="track-artist">{currentTrack?.artist}</div>
            </div>
          </div>
          <progress className="song-progress" value={progress} max={100} />
          <h2>Queue</h2>
          <ol>
            {queue.map((track) => (
              <li key={track.id}>
                {track.title} <span>{track.artist}</span>
              </li>
            ))}
          </ol>
          <label className="add-track">
            {uploading ? "Uploading…" : "Add track"}
            <input
              type="file"
              accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac"
              disabled={uploading}
              onChange={uploadTrack}
            />
          </label>
        </section>
      </div>
      {/* <footer>
        <div className="track-details">
          <div className="track-title">{currentTrack?.title}</div>
          <div className="track-artist">{currentTrack?.artist}</div>
        </div>
        <progress className="song-progress" value={progress} max={100} />
      </footer> */}
    </main>
  );
}
