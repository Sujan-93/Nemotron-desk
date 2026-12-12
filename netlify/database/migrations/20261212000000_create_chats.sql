CREATE TABLE chats (
  owner      TEXT NOT NULL,
  id         BIGINT NOT NULL,
  title      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, id)
);

CREATE TABLE messages (
  owner    TEXT NOT NULL,
  chat_id  BIGINT NOT NULL,
  position INT NOT NULL,
  role     TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content  TEXT NOT NULL,
  names    JSONB NOT NULL DEFAULT '[]',
  files    JSONB NOT NULL DEFAULT '[]',
  notes    TEXT,
  PRIMARY KEY (owner, chat_id, position),
  FOREIGN KEY (owner, chat_id) REFERENCES chats (owner, id) ON DELETE CASCADE
);
