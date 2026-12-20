import { useEffect, useRef } from "react";
import type { FormEvent } from "react";
import classes from "./chat.module.css"

type Message = {
  id: string;
  name: string;
  text: string;
};

type ChatProps = {
  messages: Message[];
  name: string;
  text: string;
  setText: (value: string) => void;
  onSend: (event: FormEvent<HTMLFormElement>) => void;
};

export default function Chat({
  messages,
  name,
  text,
  setText,
  onSend,
}: ChatProps) {
  const messagesEnd = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEnd.current?.scrollIntoView({
      behavior: "smooth",
    });
  }, [messages]);

  return (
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

      <form className="chat-form" onSubmit={onSend}>
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Write a message..."
          maxLength={500}
        />
        <button type="submit">Send</button>
      </form>
    </section>
  );
}
