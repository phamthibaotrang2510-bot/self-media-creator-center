// Actions for 自媒体创作中心: posts, media, X accounts, publish queue, AI assist.
//
// Publishing honesty: there is no X API credential flow in this artifact, so
// "publishing" = a per-account queue + one-tap X Web Intent compose links the
// user opens in their own browser, plus manual status tracking. Nothing here
// claims a post was sent to X automatically.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";

const postShape = z.object({
  id: z.number(),
  title: z.string(),
  body: z.string(),
  status: z.enum(["draft", "ready", "archived"]),
  created_at: z.string(),
  updated_at: z.string(),
});

const mediaShape = z.object({
  id: z.number(),
  post_id: z.number(),
  kind: z.enum(["image", "video"]),
  source: z.enum(["generated", "uploaded"]),
  url: z.string(),
  mime_type: z.string(),
  prompt: z.string().nullable(),
  created_at: z.string(),
});

const accountShape = z.object({
  id: z.number(),
  handle: z.string(),
  display_name: z.string(),
  note: z.string(),
  created_at: z.string(),
});

const jobShape = z.object({
  id: z.number(),
  post_id: z.number(),
  post_title: z.string(),
  account_id: z.number(),
  account_handle: z.string(),
  status: z.enum(["pending", "published", "failed"]),
  scheduled_at: z.string().nullable(),
  published_url: z.string().nullable(),
  created_at: z.string(),
});

type PostRow = typeof schema.posts.$inferSelect;
type MediaRow = typeof schema.media.$inferSelect;
type AccountRow = typeof schema.accounts.$inferSelect;

function toPost(row: PostRow): z.infer<typeof postShape> {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    status: row.status,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

async function toMedia(
  ctx: Ctx,
  row: MediaRow,
): Promise<z.infer<typeof mediaShape>> {
  return {
    id: row.id,
    post_id: row.postId,
    kind: row.kind,
    source: row.source,
    url: await ctx.blobs.getUrl(row.blobKey),
    mime_type: row.mimeType,
    prompt: row.prompt,
    created_at: row.createdAt.toISOString(),
  };
}

function toAccount(row: AccountRow): z.infer<typeof accountShape> {
  return {
    id: row.id,
    handle: row.handle,
    display_name: row.displayName,
    note: row.note,
    created_at: row.createdAt.toISOString(),
  };
}

const okResponse = z.object({ ok: z.literal(true) });

export const Actions = {
  listPosts: defineAction({
    description: "Lists the user's posts (drafts and articles), newest first.",
    request: z.object({
      limit: z.number().int().positive().max(100).default(50),
    }),
    response: z.object({ posts: z.array(postShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.posts)
        .orderBy(desc(schema.posts.updatedAt))
        .limit(args.limit);
      return { posts: rows.map(toPost) };
    },
  }),

  createPost: defineAction({
    description: "Creates a new empty draft post and returns it.",
    request: z.object({
      title: z.string().max(200).default(""),
      body: z.string().max(20000).default(""),
    }),
    response: z.object({ post: postShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const result = await db
        .insert(schema.posts)
        .values({ title: args.title, body: args.body })
        .returning();
      const row = result[0];
      if (!row) throw new Error("createPost: insert returned no rows");
      ctx.invalidateQueries();
      return { post: toPost(row) };
    },
  }),

  updatePost: defineAction({
    description: "Updates a post's title, body, or status.",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().max(200).optional(),
      body: z.string().max(20000).optional(),
      status: z.enum(["draft", "ready", "archived"]).optional(),
    }),
    response: z.object({ post: postShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const patch: Partial<PostRow> = { updatedAt: new Date() };
      if (args.title !== undefined) patch.title = args.title;
      if (args.body !== undefined) patch.body = args.body;
      if (args.status !== undefined) patch.status = args.status;
      const result = await db
        .update(schema.posts)
        .set(patch)
        .where(eq(schema.posts.id, args.id))
        .returning();
      const row = result[0];
      if (!row) throw new Error("这篇文章不存在，可能已被删除。");
      ctx.invalidateQueries();
      return { post: toPost(row) };
    },
  }),

  deletePost: defineAction({
    description: "Deletes a post together with its media and publish jobs.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const mediaRows = await db
        .select()
        .from(schema.media)
        .where(eq(schema.media.postId, args.id));
      for (const m of mediaRows) {
        await ctx.blobs.delete(m.blobKey).catch(() => undefined);
      }
      await db
        .delete(schema.publishJobs)
        .where(eq(schema.publishJobs.postId, args.id));
      await db.delete(schema.media).where(eq(schema.media.postId, args.id));
      await db.delete(schema.posts).where(eq(schema.posts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  listMedia: defineAction({
    description: "Lists media attached to one post, oldest first.",
    request: z.object({ postId: z.number().int().positive() }),
    response: z.object({ media: z.array(mediaShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.media)
        .where(eq(schema.media.postId, args.postId))
        .orderBy(schema.media.id);
      const media: z.infer<typeof mediaShape>[] = [];
      for (const row of rows) media.push(await toMedia(ctx, row));
      return { media };
    },
  }),

  generateMedia: defineAction({
    description:
      "Generates an AI illustration image for a post and attaches it (owned blob bytes).",
    request: z.object({
      postId: z.number().int().positive(),
      prompt: z.string().trim().min(1).max(1000),
      orientation: z
        .enum(["square", "landscape", "portrait"])
        .default("landscape"),
    }),
    response: z.object({ media: mediaShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const post = await db
        .select()
        .from(schema.posts)
        .where(eq(schema.posts.id, args.postId))
        .limit(1);
      if (!post[0]) throw new Error("这篇文章不存在，可能已被删除。");
      const fullPrompt = `${args.prompt}\nStyle: editorial illustration for a social media post, rich detail, no text, no watermark, no logo.`;
      const generated = await ctx.tool.generate_media(fullPrompt, {
        orientation: args.orientation,
      });
      const result = await db
        .insert(schema.media)
        .values({
          postId: args.postId,
          kind: "image",
          source: "generated",
          blobKey: generated.blobKey,
          mimeType: generated.contentType,
          prompt: args.prompt,
        })
        .returning();
      const row = result[0];
      if (!row) throw new Error("generateMedia: insert returned no rows");
      ctx.invalidateQueries();
      return { media: await toMedia(ctx, row) };
    },
  }),

  uploadMedia: defineAction({
    description:
      "Stores a user-uploaded image or video file and attaches it to a post.",
    request: z.object({
      postId: z.number().int().positive(),
      dataBase64: z.string().min(1).max(45_000_000),
      mimeType: z.string().min(1).max(100),
      filename: z.string().max(200).default("upload"),
    }),
    response: z.object({ media: mediaShape }),
    async handler(ctx, args) {
      const isImage = args.mimeType.startsWith("image/");
      const isVideo = args.mimeType.startsWith("video/");
      if (!isImage && !isVideo) {
        throw new Error("只支持图片或视频文件。");
      }
      const db = ctx.db<typeof schema>();
      const post = await db
        .select()
        .from(schema.posts)
        .where(eq(schema.posts.id, args.postId))
        .limit(1);
      if (!post[0]) throw new Error("这篇文章不存在，可能已被删除。");
      const bytes = new Uint8Array(
        Buffer.from(args.dataBase64, "base64"),
      );
      const key = `uploads/post-${args.postId}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;
      await ctx.blobs.put(key, bytes, { contentType: args.mimeType });
      const result = await db
        .insert(schema.media)
        .values({
          postId: args.postId,
          kind: isImage ? "image" : "video",
          source: "uploaded",
          blobKey: key,
          mimeType: args.mimeType,
          prompt: null,
        })
        .returning();
      const row = result[0];
      if (!row) throw new Error("uploadMedia: insert returned no rows");
      ctx.invalidateQueries();
      return { media: await toMedia(ctx, row) };
    },
  }),

  deleteMedia: defineAction({
    description: "Removes one media item from its post and deletes its bytes.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.media)
        .where(eq(schema.media.id, args.id))
        .limit(1);
      const row = rows[0];
      if (row) {
        await ctx.blobs.delete(row.blobKey).catch(() => undefined);
        await db.delete(schema.media).where(eq(schema.media.id, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  aiAssist: defineAction({
    description:
      "AI writing help for a post: write from a topic, expand, rewrite, shorten, or suggest hashtags. Returns text for the user to review; never saves or publishes by itself.",
    request: z.object({
      mode: z.enum(["write", "expand", "rewrite", "shorten", "hashtags"]),
      topic: z.string().max(500).default(""),
      text: z.string().max(20000).default(""),
    }),
    response: z.object({ text: z.string() }),
    async handler(ctx, args) {
      const instructions: Record<typeof args.mode, string> = {
        write: `请根据这个主题写一篇适合发布到 X（推特）的中文短文：自然、有观点、有节奏，可以分段，必要时在结尾加 2-3 个话题标签。主题：${args.topic}`,
        expand: `请把下面这段文字扩写成一篇更完整、更有细节和观点的中文短文，适合发布到 X（推特），保持原意，不要编造具体数据或引用：\n\n${args.text}`,
        rewrite: `请改写下面这段文字，让表达更生动、更有传播力，适合发布到 X（推特），保持原意，不要编造具体数据或引用：\n\n${args.text}`,
        shorten: `请把下面这段文字压缩成一条 280 字以内的中文推文，保留核心观点，语气自然：\n\n${args.text}`,
        hashtags: `请为下面这段文字推荐 3-5 个适合 X（推特）的中文话题标签，只输出标签本身，用空格分隔：\n\n${args.text}`,
      };
      const result = await ctx.inference.complete(instructions[args.mode], {
        schema: z.object({ text: z.string() }),
        system:
          "你是一位中文自媒体写作助手。只输出成稿文字本身，不要解释你的修改，不要加引号或代码块。",
      });
      return { text: result.text.trim() };
    },
  }),

  listAccounts: defineAction({
    description: "Lists the user's X (Twitter) accounts.",
    request: z.object({}),
    response: z.object({ accounts: z.array(accountShape) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.accounts)
        .orderBy(schema.accounts.id);
      return { accounts: rows.map(toAccount) };
    },
  }),

  addAccount: defineAction({
    description: "Adds an X (Twitter) account to publish to.",
    request: z.object({
      handle: z.string().trim().min(1).max(50),
      displayName: z.string().max(100).default(""),
      note: z.string().max(300).default(""),
    }),
    response: z.object({ account: accountShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const handle = args.handle.startsWith("@")
        ? args.handle
        : `@${args.handle}`;
      const result = await db
        .insert(schema.accounts)
        .values({
          handle,
          displayName: args.displayName,
          note: args.note,
        })
        .returning();
      const row = result[0];
      if (!row) throw new Error("addAccount: insert returned no rows");
      ctx.invalidateQueries();
      return { account: toAccount(row) };
    },
  }),

  deleteAccount: defineAction({
    description: "Removes an X account and its publish-queue entries.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.publishJobs)
        .where(eq(schema.publishJobs.accountId, args.id));
      await db
        .delete(schema.accounts)
        .where(eq(schema.accounts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  queuePublish: defineAction({
    description:
      "Adds a post to the publish queue for one or more X accounts (skips accounts already queued as pending for that post).",
    request: z.object({
      postId: z.number().int().positive(),
      accountIds: z.array(z.number().int().positive()).min(1).max(20),
      scheduledAt: z.string().max(40).nullable().default(null),
    }),
    response: z.object({ created: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const post = await db
        .select()
        .from(schema.posts)
        .where(eq(schema.posts.id, args.postId))
        .limit(1);
      if (!post[0]) throw new Error("这篇文章不存在，可能已被删除。");
      const existing = await db
        .select()
        .from(schema.publishJobs)
        .where(eq(schema.publishJobs.postId, args.postId));
      const alreadyPending = new Set(
        existing
          .filter((j) => j.status === "pending")
          .map((j) => j.accountId),
      );
      let created = 0;
      for (const accountId of args.accountIds) {
        if (alreadyPending.has(accountId)) continue;
        await db.insert(schema.publishJobs).values({
          postId: args.postId,
          accountId,
          scheduledAt: args.scheduledAt,
        });
        created += 1;
      }
      ctx.invalidateQueries();
      return { created };
    },
  }),

  listJobs: defineAction({
    description: "Lists the publish queue, newest first.",
    request: z.object({
      limit: z.number().int().positive().max(100).default(50),
    }),
    response: z.object({ jobs: z.array(jobShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.publishJobs)
        .orderBy(desc(schema.publishJobs.id))
        .limit(args.limit);
      if (rows.length === 0) return { jobs: [] };
      const postIds = [...new Set(rows.map((r) => r.postId))];
      const accountIds = [...new Set(rows.map((r) => r.accountId))];
      const postRows = await db
        .select()
        .from(schema.posts)
        .where(inArray(schema.posts.id, postIds));
      const accountRows = await db
        .select()
        .from(schema.accounts)
        .where(inArray(schema.accounts.id, accountIds));
      const postTitle = new Map(postRows.map((p) => [p.id, p.title]));
      const accountHandle = new Map(
        accountRows.map((a) => [a.id, a.handle]),
      );
      return {
        jobs: rows.map((r) => ({
          id: r.id,
          post_id: r.postId,
          post_title: postTitle.get(r.postId) ?? "",
          account_id: r.accountId,
          account_handle: accountHandle.get(r.accountId) ?? "",
          status: r.status,
          scheduled_at: r.scheduledAt,
          published_url: r.publishedUrl,
          created_at: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  updateJob: defineAction({
    description:
      "Updates a publish-queue entry: mark published/failed/pending again, or save the published post URL.",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["pending", "published", "failed"]).optional(),
      publishedUrl: z.string().max(500).nullable().optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const patch: Partial<typeof schema.publishJobs.$inferSelect> = {};
      if (args.status !== undefined) patch.status = args.status;
      if (args.publishedUrl !== undefined)
        patch.publishedUrl = args.publishedUrl;
      if (Object.keys(patch).length > 0) {
        await db
          .update(schema.publishJobs)
          .set(patch)
          .where(eq(schema.publishJobs.id, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteJob: defineAction({
    description: "Removes one entry from the publish queue.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.publishJobs)
        .where(eq(schema.publishJobs.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),
} satisfies ActionsModule;
