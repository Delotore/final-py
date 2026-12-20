import type { ChangeEvent } from "react";
import classes from "./queue.module.css"

type Track = {
  id: string;
  title: string;
  artist: string;
  filename: string;
  url: string;
  cover: string | null;
};

type QueueProps = {
  API: string;
  currentTrack: Track | null;
  queue: Track[];
  uploading: boolean;
  onUpload: (event: ChangeEvent<HTMLInputElement>) => void;
};

export default function Queue({
  API,
  currentTrack,
  queue,
  uploading,
  onUpload,
}: QueueProps) {
  return (
    <section className="panel music">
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

      <div className="queue-header">
        <h2>Queue</h2>
        <span className="muted">{queue.length} tracks</span>
      </div>

      <label className={`upload-button ${uploading ? "disabled" : ""}`}>
        {uploading ? "Uploading..." : "+ Add track"}
        <input
          type="file"
          accept=".mp3,.wav,.ogg,.m4a,.aac,.flac"
          onChange={onUpload}
          disabled={uploading}
          hidden
        />
      </label>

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
  );
}
