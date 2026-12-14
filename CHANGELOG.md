# Changelog

## v0.1.0 — First public release (2026-12-14)

First public snapshot of the Self-Media Creator Center.

### Included
- 创作台 (Creation desk) — draft articles with images and video attached
- 配图 / 视频 (Media) — manage generated images and video clips
- 推特账号 (X accounts) — manage multiple X accounts in one place
- 发布队列 (Publish queue) — queue posts and publish via X compose intent, with manual confirmation for every post; no account passwords stored

### Stack
- React 19 + TypeScript client, Bun server with Drizzle ORM + SQLite
- Recharts for stats, Tailwind CSS for styling

### Project hygiene
- MIT LICENSE, CONTRIBUTING.md and SECURITY.md added
- Roadmap issue and two good-first-issues opened

### Note
Built as a Muse hosted app; this repo is a source snapshot for review.
The server depends on the Muse-local `@hatch/space-sdk` package, which is
not published to npm, so standalone server actions won't start without it.
