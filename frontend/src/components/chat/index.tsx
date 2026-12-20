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
    <section className={classes.chatBox}>
      <div className="panel-header">
        <h2>Chat</h2>
        <span className="muted">{messages.length} messages</span>
      </div>

      <div className="messages">
        {messages.map((message) => (
          <div key={message.id}>
            <strong>{message.name}</strong>
            <p className={classes.message}>{message.text}</p>
          </div>
        ))}
        
        <div ref={messagesEnd} />
      </div>
        
      <form className={classes.form} onSubmit={onSend}>
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="WRITE WRITE WRITE"
          maxLength={500}
        />
        <button type="submit">Send</button>
      </form>
    </section>
  );
}
