# 自媒体创造中心 (Self-Media Creator Center)

A web app for creators: write articles with AI-generated images and video, manage multiple X (Twitter) accounts, and queue posts for publication. Publishing opens the X compose page with text prefilled — the user confirms each post manually; no account passwords are stored.

## Features

- **创作台 (Creation desk)** — draft articles with images and video attached
- **配图 / 视频 (Media)** — manage generated images and video clips
- **推特账号 (X accounts)** — manage multiple X accounts in one place
- **发布队列 (Publish queue)** — queue posts and publish via X compose intent, with manual confirmation for every post

## Stack

- React 19 + TypeScript client, Bun server with Drizzle ORM + SQLite
- Recharts for stats, Tailwind CSS for styling

## Run it

This project was built as a Muse hosted app (see `space.json`), so it runs as-is in that environment. This repo is a source snapshot for review — to run the code standalone you need the `@hatch/space-sdk` package, which is referenced as a local file dependency in `package.json` and is not published to npm. Outside Muse hosting, the client UI can be reviewed as source, but the server actions won't start without the SDK.

## Data

Content is stored locally in SQLite (`app.db`, not included in this repo). The database schema is in `drizzle/`.

## Why this repo exists

Built December 2026 as a personal creator tool. Published as the author's first public repository — a real, working project rather than a placeholder.
