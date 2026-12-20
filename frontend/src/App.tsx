import { useEffect, useRef, useState } from "react";

import type { FormEvent, ChangeEvent } from "react";

import "./style.css";

const API = "http://127.0.0.1:8000";
const WS = "ws://127.0.0.1:8000/ws";

// ================================================
// TYPES
// ================================================

type Message = {
  id: string;
  name: string;
  text: string;
};

type TrackColors = {
  bright: string;
  dark: string;
};

type Track = {
  id: string;
  title: string;
  artist: string;
  filename: string;
  url: string;
  cover: string | null;
  colors: TrackColors | null;
};

type RoomState = {
  type: "room_state" | "playback_updated";
  current_track: Track | null;
  queue: Track[];
  started_at: number;
  server_time: number;
};

type ChatEvent = {
  type: "chat";
  id: string;
  name: string;
  text: string;
};

type ServerMessage = RoomState | ChatEvent;

// ================================================
// APP
// ================================================

export default function App() {
  // ----------------------------------------------
  // STATE
  // ----------------------------------------------

  const [name, setName] = useState(
    () => localStorage.getItem("room_username") || "Guest",
  );

  const [messages, setMessages] = useState<Message[]>([]);

  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);

  const [queue, setQueue] = useState<Track[]>([]);

  const [text, setText] = useState("");

  const [connected, setConnected] = useState(false);

  const [soundEnabled, setSoundEnabled] = useState(false);

  const [uploading, setUploading] = useState(false);

  const [error, setError] = useState("");

  // ----------------------------------------------
  // REFS
  // ----------------------------------------------

  const socket = useRef<WebSocket | null>(null);

  const audioRef = useRef<HTMLAudioElement>(null);

  const messagesEnd = useRef<HTMLDivElement>(null);

  // Server timestamp when current track started
  const startedAtRef = useRef<number>(0);

  // Difference between server and browser clocks
  const serverOffsetRef = useRef<number>(0);

  // ----------------------------------------------
  // SAVE USERNAME
  // ----------------------------------------------

  useEffect(() => {
    localStorage.setItem("room_username", name);
  }, [name]);

  // ----------------------------------------------
  // WEBSOCKET
  // ----------------------------------------------

  useEffect(() => {
    let stopped = false;

    let reconnectTimer: number | undefined;

    function connect() {
      if (stopped) return;

      const ws = new WebSocket(WS);

      socket.current = ws;

      ws.onopen = () => {
        setConnected(true);

        console.log("Connected to listening room");
      };

      ws.onmessage = (event) => {
        try {
          const data: ServerMessage = JSON.parse(event.data);

          // CHAT
          if (data.type === "chat") {
            setMessages((previous) => [...previous, data]);

            return;
          }

          // ROOM STATE / PLAYBACK UPDATE
          if (data.type === "room_state" || data.type === "playback_updated") {
            // Estimate server clock offset
            serverOffsetRef.current = data.server_time - Date.now() / 1000;

            // Save the shared track start timestamp
            startedAtRef.current = data.started_at;

            setCurrentTrack(data.current_track);

            setQueue(data.queue);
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
          console.log("Reconnecting...");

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
  }, []);

  // ----------------------------------------------
  // SCROLL CHAT
  // ----------------------------------------------

  useEffect(() => {
    messagesEnd.current?.scrollIntoView({
      behavior: "smooth",
    });
  }, [messages]);

  // ----------------------------------------------
  // SYNCHRONIZE AUDIO POSITION
  // ----------------------------------------------

  function syncAudioPosition() {
    const audio = audioRef.current;

    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) {
      return;
    }

    const serverNow = Date.now() / 1000 + serverOffsetRef.current;

    const elapsed = Math.max(0, serverNow - startedAtRef.current);

    // Calculate position, including repeat cycles
    const position = elapsed % audio.duration;

    audio.currentTime = position;
  }

  // ----------------------------------------------
  // AUDIO PLAYBACK
  // ----------------------------------------------

  useEffect(() => {
    if (!soundEnabled || !currentTrack) {
      return;
    }

    const audio = audioRef.current;

    if (!audio) return;

    // Synchronize if metadata is already available
    if (audio.readyState >= 1) {
      syncAudioPosition();
    }

    audio.play().catch((error) => {
      console.error("Playback error:", error);

      setError("Playback blocked. Try enabling sound again.");
    });
  }, [soundEnabled, currentTrack]);

  // ----------------------------------------------
  // ENABLE SOUND
  // ----------------------------------------------

  function enableSound() {
    setError("");

    setSoundEnabled(true);

    audioRef.current?.play().catch(() => {
      // Playback effect retries when ready.
    });
  }

  // ----------------------------------------------
  // SEND CHAT
  // ----------------------------------------------

  function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const message = text.trim();

    const username = name.trim() || "Guest";

    if (!message) return;

    if (socket.current?.readyState !== WebSocket.OPEN) {
      setError("Not connected to the room.");

      return;
    }

    socket.current.send(
      JSON.stringify({
        type: "chat",
        name: username,
        text: message,
      }),
    );

    setText("");
  }

  // ----------------------------------------------
  // UPLOAD AUDIO
  // ----------------------------------------------

  async function uploadAudio(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (!file) return;

    const formData = new FormData();
    formData.append("file", file);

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
      setError(error instanceof Error ? error.message : "Upload failed.");
    } finally {
      setUploading(false);
      event.target.value = "";
    }
  }

  // ----------------------------------------------
  // TRACK FINISHED
  // ----------------------------------------------

  function handleTrackEnded() {
    if (!currentTrack) return;

    // When queue is empty, the audio element
    // automatically loops the current track.

    if (queue.length === 0) return;

    if (socket.current?.readyState !== WebSocket.OPEN) {
      return;
    }

    socket.current.send(
      JSON.stringify({
        type: "track_ended",
        track_id: currentTrack.id,
      }),
    );
  }

  // ================================================
  // RENDER
  // ================================================

  return (
    <main className="room">
      {/* HEADER */}
      <header className="header">
        <div className="brand">
          <h1>Listening Room</h1>

          <div className="connection">
            <span
              className={`status-dot ${connected ? "online" : "offline"}`}
            />

            {connected ? "Connected" : "Connecting..."}
          </div>
        </div>

        <input
          className="username"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Your name"
          maxLength={20}
        />
      </header>
      {/* AUDIO PLAYER */}
      {currentTrack && (
        <audio
          key={currentTrack.id}
          ref={audioRef}
          className="audio-player"
          src={`${API}${currentTrack.url}`}
          preload="auto"
          loop={queue.length === 0}
          onLoadedMetadata={() => {
            syncAudioPosition();

            if (soundEnabled) {
              audioRef.current?.play().catch(console.error);
            }
          }}
          onEnded={handleTrackEnded}
        />
      )}
      {/* SOUND ACTIVATION */}
      {!soundEnabled && (
        <div className="sound-banner">
          <div>
            <strong>Welcome to the listening room</strong>

            <p>Enable sound to join the session.</p>
          </div>

          <button onClick={enableSound}>Enable sound</button>
        </div>
      )}
      {/* ERROR */}
      {error && (
        <div className="error-banner">
          {error}

          <button className="error-close" onClick={() => setError("")}>
            ×
          </button>
        </div>
      )}
      {/* MAIN CONTENT */}
      <div className="content">
        {/* CHAT */}

        <section className="panel chat">
          <div className="panel-header">
            <h2>Chat</h2>

            <span className="muted">{messages.length} messages</span>
          </div>

          <div className="messages">
            {messages.map((message) => (
              <div key={message.id} className="message">
                <strong>{message.name}</strong>

                <p>{message.text}</p>
              </div>
            ))}

            {messages.length === 0 && (
              <div className="empty">No messages yet. Say hello!</div>
            )}

            <div ref={messagesEnd} />
          </div>

          <form className="chat-form" onSubmit={sendMessage}>
            <input
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Write a message..."
              maxLength={500}
            />

            <button type="submit">Send</button>
          </form>
        </section>

        {/* MUSIC */}

        <section className="panel music">
          {/* CURRENT TRACK */}

          <div className="panel-header">
            <h2>Now playing</h2>

            <span className="playing-indicator">● LIVE</span>
          </div>

          {currentTrack ? (
            <div className="current-track">
              {currentTrack.cover ? (
                <img
                  src={`${API}${currentTrack.cover}`}
                  alt={`${currentTrack.title} artwork`}
                  className="current-cover"
                />
              ) : (
                <div className="current-cover placeholder">♪</div>
              )}

              <div className="current-info">
                <h3>{currentTrack.title}</h3>

                <p>{currentTrack.artist}</p>

                <span>{queue.length === 0 ? "Repeating" : "Playing"}</span>
              </div>
            </div>
          ) : (
            <div className="empty">Upload a track to start listening.</div>
          )}

          {/* QUEUE HEADER */}

          <div className="queue-header">
            <h2>Queue</h2>

            <span className="muted">{queue.length} tracks</span>
          </div>

          {/* UPLOAD */}

          <label className={`upload-button ${uploading ? "disabled" : ""}`}>
            {uploading ? "Uploading..." : "+ Add track"}

            <input
              type="file"
              accept=".mp3,.wav,.ogg,.m4a,.aac,.flac"
              onChange={uploadAudio}
              disabled={uploading}
              hidden
            />
          </label>

          {/* QUEUE */}

          <div className="tracks">
            {queue.map((track, index) => (
              <div key={track.id} className="track">
                <span className="track-number">{index + 1}</span>

                {track.cover ? (
                  <img src={`${API}${track.cover}`} alt="" className="cover" />
                ) : (
                  <div className="cover placeholder">♪</div>
                )}

                <div className="track-info">
                  <strong>{track.title}</strong>

                  <span>{track.artist}</span>
                </div>
              </div>
            ))}

            {queue.length === 0 && (
              <div className="empty">
                Queue is empty. Current track will repeat.
              </div>
            )}
          </div>
        </section>
      </div>
      {/* EXTRACTED COLORS */}
      <section className="palette-section">
        <div className="panel-header">
          <h2>Extracted colors</h2>

          <span className="muted">
            {currentTrack ? currentTrack.title : "No track playing"}
          </span>
        </div>

        {currentTrack?.colors ? (
          <div className="palette-grid">
            <div
              className="palette-color"
              style={{ backgroundColor: currentTrack.colors.bright }}
            >
              <span>Bright</span>
              <strong>{currentTrack.colors.bright}</strong>
            </div>

            <div
              className="palette-color"
              style={{ backgroundColor: currentTrack.colors.dark }}
            >
              <span>Dark</span>
              <strong>{currentTrack.colors.dark}</strong>
            </div>
          </div>
        ) : (
          <div className="empty">No extracted colors available.</div>
        )}
      </section>
    </main>
  );
}
