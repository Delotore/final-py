import { useEffect, useRef, useState } from "react";
import type { FormEvent, ChangeEvent } from "react";
import vynyl from "../pictures/vynyl.png"

import Chat from "./components/chat";
import Queue from "./components/queue";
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
   duration: number;
  filename: string;
  url: string;
  cover: string | null;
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

  useEffect(() => {
    localStorage.setItem("room_username", user.name);
    localStorage.setItem("user_id", user.id);
  }, [user]);

  
  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);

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

          if (data.type === "chat") {
            setMessages((previous) => [...previous, data]);
            return;
          }

          if (data.type === "room_state" || data.type === "playback_updated") {
            serverOffsetRef.current = data.server_time - Date.now() / 1000;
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

  function syncAudioPosition() {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) {
      return;
    }

    const serverNow = Date.now() / 1000 + serverOffsetRef.current;
    const elapsed = Math.max(0, serverNow - startedAtRef.current);
    const position = elapsed % audio.duration;
    audio.currentTime = position;
  }

  useEffect(() => {
    if (!soundEnabled || !currentTrack) {
      return;
    }

    const audio = audioRef.current;
    if (!audio) return;

    if (audio.readyState >= 1) {
      syncAudioPosition();
    }

    audio.play().catch((error) => {
      console.error("Playback error:", error);
      setError("Playback blocked. Try enabling sound again.");
    });
  }, [soundEnabled, currentTrack]);

  function enableSound() {
    setError("");
    setSoundEnabled(true);
    audioRef.current?.play().catch(() => {});
  }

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

  function handleTrackEnded() {
    if (!currentTrack) return;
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

  return (
    <main className="room">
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

      {!soundEnabled && (
        <div className="sound-banner">
          <div>
            <strong>Welcome to the listening room</strong>
            <p>Enable sound to join the session.</p>
          </div>
          <button onClick={enableSound}>Enable sound</button>
        </div>
      )}

      {error && (
        <div className="error-banner">
          {error}
          <button className="error-close" onClick={() => setError("")}></button>
        </div>
      )}

      <div className="content">
        <div className="vynylBox">
          <h1 className="LONGASS">{currentTrack?.title ?? "WAITINGWAITINGWAITINGWAITINGWAITINGWAITING" }</h1>
          {/* <img className="vybyl" src={vynyl}>
            <img className="cover" src={""} alt="Song cover ges here"></img>
          </img> */}
        </div>
        <Chat
          messages={messages}
          name={user.name}
          text={text}
          setText={setText}
          onSend={sendMessage}
        />
        <Queue
          API={API}
          currentTrack={currentTrack}
          queue={queue}
          uploading={uploading}
          onUpload={uploadAudio}
        />
      </div>
    </main>
  );
}