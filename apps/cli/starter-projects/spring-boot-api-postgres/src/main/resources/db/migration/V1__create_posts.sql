CREATE TABLE posts (
  id uuid PRIMARY KEY,
  title varchar(255) NOT NULL,
  content text,
  author_email varchar(255),
  created_at timestamptz NOT NULL
);
