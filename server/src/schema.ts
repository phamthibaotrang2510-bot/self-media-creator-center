// Drizzle schema for the 自媒体创作中心 (creator center).
//
// Tables:
//   posts        — drafts/articles the user writes (title, body, status)
//   media        — images/videos attached to a post (owned blob bytes)
//   accounts     — X (Twitter) accounts the user publishes to
//   publish_jobs — one row per (post, account) publish-queue entry

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull().default(""),
  body: text("body").notNull().default(""),
  status: text("status", { enum: ["draft", "ready", "archived"] })
    .notNull()
    .default("draft"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const media = sqliteTable("media", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  postId: integer("post_id")
    .notNull()
    .references(() => posts.id),
  kind: text("kind", { enum: ["image", "video"] }).notNull(),
  source: text("source", { enum: ["generated", "uploaded"] }).notNull(),
  blobKey: text("blob_key").notNull(),
  mimeType: text("mime_type").notNull(),
  prompt: text("prompt"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const accounts = sqliteTable("accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  handle: text("handle").notNull(),
  displayName: text("display_name").notNull().default(""),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const publishJobs = sqliteTable("publish_jobs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  postId: integer("post_id")
    .notNull()
    .references(() => posts.id),
  accountId: integer("account_id")
    .notNull()
    .references(() => accounts.id),
  status: text("status", { enum: ["pending", "published", "failed"] })
    .notNull()
    .default("pending"),
  scheduledAt: text("scheduled_at"),
  publishedUrl: text("published_url"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
