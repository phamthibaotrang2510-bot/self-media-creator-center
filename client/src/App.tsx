import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

setFailureNoticeText((_error, message) => `操作失败：${message}`);

type Post = ApiResponse<typeof api, "listPosts">["posts"][number];
type Media = ApiResponse<typeof api, "listMedia">["media"][number];
type Account = ApiResponse<typeof api, "listAccounts">["accounts"][number];
type Job = ApiResponse<typeof api, "listJobs">["jobs"][number];

type Tab = "create" | "posts" | "queue" | "accounts";
type AiMode = "write" | "expand" | "rewrite" | "shorten" | "hashtags";

const POST_STATUS_LABEL: Record<Post["status"], string> = {
  draft: "草稿",
  ready: "已定稿",
  archived: "已归档",
};

const JOB_STATUS_LABEL: Record<Job["status"], string> = {
  pending: "待发布",
  published: "已发布",
  failed: "失败",
};

function errText(error: unknown): string {
  return error instanceof Error ? error.message : "请重试";
}

function fullText(post: { title: string; body: string }): string {
  return post.title.trim()
    ? `${post.title.trim()}\n\n${post.body}`
    : post.body;
}

function intentUrl(text: string): string {
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function App() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("create");
  const [notice, setNotice] = useState<string | null>(null);

  // Composer state
  const [postId, setPostId] = useState<number | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [topic, setTopic] = useState("");
  const [dirty, setDirty] = useState(false);
  const [aiResult, setAiResult] = useState<string | null>(null);
  const [imgPrompt, setImgPrompt] = useState("");
  const [selectedAccounts, setSelectedAccounts] = useState<number[]>([]);
  const [schedule, setSchedule] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const postsQuery = useQuery({
    queryKey: ["posts"],
    queryFn: () => api.listPosts({ limit: 50 }),
  });
  const accountsQuery = useQuery({
    queryKey: ["accounts"],
    queryFn: () => api.listAccounts({}),
  });
  const jobsQuery = useQuery({
    queryKey: ["jobs"],
    queryFn: () => api.listJobs({ limit: 50 }),
  });
  const mediaQuery = useQuery({
    queryKey: ["media", postId],
    queryFn: () => api.listMedia({ postId: postId ?? 0 }),
    enabled: postId != null,
  });

  const posts = postsQuery.data?.posts ?? [];
  const accounts = accountsQuery.data?.accounts ?? [];
  const jobs = jobsQuery.data?.jobs ?? [];
  const media = mediaQuery.data?.media ?? [];
  const pendingCount = jobs.filter((j) => j.status === "pending").length;
  const charCount = useMemo(() => [...body].length, [body]);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["posts"] });
    void queryClient.invalidateQueries({ queryKey: ["accounts"] });
    void queryClient.invalidateQueries({ queryKey: ["jobs"] });
    void queryClient.invalidateQueries({ queryKey: ["media"] });
  };

  const savePost = useMutation({
    mutationFn: async (): Promise<Post> => {
      if (postId != null) {
        const r = await api.updatePost({ id: postId, title, body });
        return r.post;
      }
      const r = await api.createPost({ title, body });
      return r.post;
    },
    onSuccess: (post) => {
      setPostId(post.id);
      setDirty(false);
      setNotice("草稿已保存");
      invalidateAll();
    },
    onError: (e) => setNotice(`保存失败：${errText(e)}`),
  });

  const ensurePostId = async (): Promise<number> => {
    if (postId != null) {
      if (dirty) await savePost.mutateAsync();
      return postId;
    }
    const post = await savePost.mutateAsync();
    return post.id;
  };

  const aiAssist = useMutation({
    mutationFn: (mode: AiMode) =>
      api.aiAssist({ mode, topic, text: body }),
    onSuccess: (r) => setAiResult(r.text),
    onError: (e) => setNotice(`AI 写作失败：${errText(e)}`),
  });

  const generateMedia = useMutation({
    mutationFn: async () => {
      const id = await ensurePostId();
      return api.generateMedia({
        postId: id,
        prompt: imgPrompt.trim(),
        orientation: "landscape",
      });
    },
    onSuccess: () => {
      setImgPrompt("");
      setNotice("配图已生成");
      invalidateAll();
    },
    onError: (e) => setNotice(`生成配图失败：${errText(e)}`),
  });

  const uploadMedia = useMutation({
    mutationFn: async (input: {
      dataBase64: string;
      mimeType: string;
      filename: string;
    }) => {
      const id = await ensurePostId();
      return api.uploadMedia({ postId: id, ...input });
    },
    onSuccess: () => {
      setNotice("文件已上传");
      invalidateAll();
    },
    onError: (e) => setNotice(`上传失败：${errText(e)}`),
  });

  const deleteMedia = useMutation({
    mutationFn: (id: number) => api.deleteMedia({ id }),
    onSuccess: () => invalidateAll(),
    onError: (e) => setNotice(`删除失败：${errText(e)}`),
  });

  const queuePublish = useMutation({
    mutationFn: async () => {
      const id = await ensurePostId();
      return api.queuePublish({
        postId: id,
        accountIds: selectedAccounts,
        scheduledAt: schedule ? schedule.replace("T", " ") : null,
      });
    },
    onSuccess: (r) => {
      setNotice(
        r.created > 0
          ? `已加入发布队列（${r.created} 个账号）`
          : "所选账号已在队列中待发布",
      );
      invalidateAll();
    },
    onError: (e) => setNotice(`加入队列失败：${errText(e)}`),
  });

  const setPostStatus = useMutation({
    mutationFn: async (status: Post["status"]) => {
      const id = await ensurePostId();
      return api.updatePost({ id, status });
    },
    onSuccess: () => {
      setDirty(false);
      invalidateAll();
    },
    onError: (e) => setNotice(`更新状态失败：${errText(e)}`),
  });

  const deletePost = useMutation({
    mutationFn: (id: number) => api.deletePost({ id }),
    onSuccess: (_r, id) => {
      if (id === postId) newDraft();
      invalidateAll();
    },
    onError: (e) => setNotice(`删除失败：${errText(e)}`),
  });

  function newDraft() {
    setPostId(null);
    setTitle("");
    setBody("");
    setTopic("");
    setAiResult(null);
    setImgPrompt("");
    setSelectedAccounts([]);
    setSchedule("");
    setDirty(false);
  }

  function openPost(post: Post) {
    setPostId(post.id);
    setTitle(post.title);
    setBody(post.body);
    setAiResult(null);
    setImgPrompt("");
    setDirty(false);
    setTab("create");
  }

  function onPickFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > 30 * 1024 * 1024) {
      setNotice("文件太大，请选择 30MB 以内的图片或视频");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      if (comma < 0) return;
      uploadMedia.mutate({
        dataBase64: result.slice(comma + 1),
        mimeType: file.type,
        filename: file.name,
      });
    };
    reader.onerror = () => setNotice("读取文件失败，请重试");
    reader.readAsDataURL(file);
  }

  const runAi = (mode: AiMode) => {
    if (mode === "write" && !topic.trim()) {
      setNotice("先在上方输入一个主题，AI 才能动笔");
      return;
    }
    if (mode !== "write" && !body.trim()) {
      setNotice("正文还是空的，先写一点内容或用主题生成");
      return;
    }
    setAiResult(null);
    aiAssist.mutate(mode);
  };

  const tabs: { key: Tab; label: string; badge?: number }[] = [
    { key: "create", label: "创作台" },
    { key: "posts", label: "文章库", badge: posts.length || undefined },
    { key: "queue", label: "发布队列", badge: pendingCount || undefined },
    { key: "accounts", label: "推特账号", badge: accounts.length || undefined },
  ];

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      {/* Tab bar */}
      <nav
        aria-label="主导航"
        className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--bg)]/95 pt-safe backdrop-blur"
      >
        <div className="mx-auto flex max-w-3xl items-stretch gap-1 px-3">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              aria-current={tab === t.key ? "page" : undefined}
              className={`relative flex-1 px-2 py-3 text-sm font-medium ${
                tab === t.key
                  ? "text-[var(--accent)]"
                  : "text-[var(--dim)]"
              }`}
            >
              {t.label}
              {t.badge != null && (
                <span className="ml-1 rounded-full bg-[var(--sand)] px-1.5 py-0.5 text-xs text-[var(--text)]">
                  {t.badge}
                </span>
              )}
              {tab === t.key && (
                <span className="absolute inset-x-3 bottom-0 h-0.5 bg-[var(--accent)]" />
              )}
            </button>
          ))}
        </div>
      </nav>

      <main className="mx-auto max-w-3xl px-4 pb-16">
        {notice && (
          <div
            role="status"
            className="mt-4 flex items-start justify-between gap-3 rounded-[var(--radius)] bg-[var(--accent-soft)] px-4 py-3 text-sm"
          >
            <span>{notice}</span>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => setNotice(null)}
              className="shrink-0 px-1 text-[var(--dim)]"
            >
              ✕
            </button>
          </div>
        )}

        {tab === "create" && (
          <section aria-label="创作台" className="mt-5">
            <div className="flex items-baseline justify-between gap-3">
              <h1 className="font-serif-cn text-2xl font-bold">写一篇</h1>
              <button
                type="button"
                onClick={newDraft}
                className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm"
              >
                + 新建
              </button>
            </div>

            {/* AI topic */}
            <div className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
              <label htmlFor="topic" className="text-sm font-medium">
                今天想写什么主题？
              </label>
              <div className="mt-2 flex gap-2">
                <input
                  id="topic"
                  {...FIELDS.aiAssist.topic}
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  placeholder="例如：一个人去大理旅居一个月的心得"
                  className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  disabled={aiAssist.isPending}
                  onClick={() => runAi("write")}
                  className="shrink-0 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  {aiAssist.isPending ? "写作中…" : "AI 写一篇"}
                </button>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {(
                  [
                    ["expand", "AI 扩写"],
                    ["rewrite", "AI 改写润色"],
                    ["shorten", "压缩到 280 字"],
                    ["hashtags", "推荐话题标签"],
                  ] as [AiMode, string][]
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    disabled={aiAssist.isPending}
                    onClick={() => runAi(mode)}
                    className="rounded-full bg-[var(--sand)] px-3 py-1.5 text-sm disabled:opacity-50"
                  >
                    {label}
                  </button>
                ))}
              </div>
              {aiResult != null && (
                <div className="mt-4 rounded-lg border border-dashed border-[var(--accent)] bg-[var(--accent-soft)] p-3">
                  <p className="text-xs font-medium text-[var(--accent)]">
                    AI 草稿（先看一遍，再决定用不用）
                  </p>
                  <p className="mt-2 whitespace-pre-wrap font-serif-cn text-[15px] leading-relaxed">
                    {aiResult}
                  </p>
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setBody(aiResult);
                        setDirty(true);
                        setAiResult(null);
                      }}
                      className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm text-white"
                    >
                      用作正文
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBody((b) =>
                          b.trim() ? `${b}\n\n${aiResult}` : aiResult,
                        );
                        setDirty(true);
                        setAiResult(null);
                      }}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
                    >
                      追加到正文
                    </button>
                    <button
                      type="button"
                      onClick={() => setAiResult(null)}
                      className="px-2 py-1.5 text-sm text-[var(--dim)]"
                    >
                      不用
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Editor */}
            <div className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
              <label htmlFor="post-title" className="sr-only">
                标题
              </label>
              <input
                id="post-title"
                {...FIELDS.updatePost.title}
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setDirty(true);
                }}
                placeholder="标题（可选）"
                className="w-full border-b border-[var(--border)] pb-2 font-serif-cn text-xl font-bold outline-none placeholder:text-[var(--dim)]"
              />
              <label htmlFor="post-body" className="sr-only">
                正文
              </label>
              <textarea
                id="post-body"
                {...FIELDS.updatePost.body}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  setDirty(true);
                }}
                placeholder="在这里写正文…"
                rows={10}
                className="mt-3 w-full resize-y font-serif-cn text-base leading-relaxed outline-none placeholder:text-[var(--dim)]"
              />
              <div className="mt-2 flex items-center justify-between text-xs text-[var(--dim)]">
                <span>
                  {charCount} 字
                  {charCount > 280 &&
                    " · 超过单条推文 280 字，发布时可拆成推文串或先压缩"}
                </span>
                <span>{dirty ? "有未保存的修改" : postId ? "已保存" : ""}</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={savePost.isPending || (!title.trim() && !body.trim())}
                  onClick={() => savePost.mutate()}
                  className="rounded-lg bg-[var(--text)] px-4 py-2 text-sm font-medium text-[var(--bg)] disabled:opacity-40"
                >
                  {savePost.isPending ? "保存中…" : "保存草稿"}
                </button>
                <button
                  type="button"
                  disabled={setPostStatus.isPending || !body.trim()}
                  onClick={() => setPostStatus.mutate("ready")}
                  className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm disabled:opacity-40"
                >
                  标记定稿
                </button>
                <button
                  type="button"
                  disabled={!body.trim()}
                  onClick={async () => {
                    const ok = await copyText(fullText({ title, body }));
                    setNotice(ok ? "全文已复制" : "复制失败，请长按正文手动复制");
                  }}
                  className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm disabled:opacity-40"
                >
                  复制全文
                </button>
              </div>
            </div>

            {/* Media */}
            <div className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
              <h2 className="text-sm font-semibold">配图 / 视频</h2>
              {media.length > 0 && (
                <div className="mt-3 grid grid-cols-2 gap-3">
                  {media.map((m) => (
                    <MediaCard
                      key={m.id}
                      media={m}
                      onDelete={() => deleteMedia.mutate(m.id)}
                    />
                  ))}
                </div>
              )}
              <label htmlFor="img-prompt" className="mt-4 block text-sm">
                描述想要的配图，AI 来画
              </label>
              <div className="mt-2 flex gap-2">
                <input
                  id="img-prompt"
                  {...FIELDS.generateMedia.prompt}
                  value={imgPrompt}
                  onChange={(e) => setImgPrompt(e.target.value)}
                  placeholder="例如：洱海边的清晨，骑行的人，插画风"
                  className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  disabled={generateMedia.isPending || !imgPrompt.trim()}
                  onClick={() => generateMedia.mutate()}
                  className="shrink-0 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  {generateMedia.isPending ? "生成中…" : "生成配图"}
                </button>
              </div>
              <div className="mt-3">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*,video/*"
                  aria-label="上传图片或视频"
                  className="hidden"
                  onChange={onPickFile}
                />
                <button
                  type="button"
                  disabled={uploadMedia.isPending}
                  onClick={() => fileRef.current?.click()}
                  className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm disabled:opacity-50"
                >
                  {uploadMedia.isPending ? "上传中…" : "上传图片 / 视频"}
                </button>
                <span className="ml-2 text-xs text-[var(--dim)]">
                  自己的照片、拍好的视频都可以，30MB 以内
                </span>
              </div>
            </div>

            {/* Publish */}
            <div className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm">
              <h2 className="text-sm font-semibold">发布到推特账号</h2>
              {accounts.length === 0 ? (
                <p className="mt-2 text-sm text-[var(--dim)]">
                  还没有账号。先到「推特账号」里添加你要发布的账号，再回来排期。
                </p>
              ) : (
                <>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {accounts.map((a) => {
                      const on = selectedAccounts.includes(a.id);
                      return (
                        <button
                          key={a.id}
                          type="button"
                          aria-pressed={on}
                          onClick={() =>
                            setSelectedAccounts((prev) =>
                              on
                                ? prev.filter((x) => x !== a.id)
                                : [...prev, a.id],
                            )
                          }
                          className={`rounded-full px-3 py-2 text-sm ${
                            on
                              ? "bg-[var(--accent)] text-white"
                              : "bg-[var(--sand)]"
                          }`}
                        >
                          {a.handle}
                          {a.display_name ? ` · ${a.display_name}` : ""}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <label htmlFor="schedule" className="text-sm text-[var(--dim)]">
                      期望发布时间（可选）
                    </label>
                    <input
                      id="schedule"
                      type="datetime-local"
                      value={schedule}
                      onChange={(e) => setSchedule(e.target.value)}
                      className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-sm"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={
                      queuePublish.isPending ||
                      selectedAccounts.length === 0 ||
                      !body.trim()
                    }
                    onClick={() => queuePublish.mutate()}
                    className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
                  >
                    {queuePublish.isPending
                      ? "加入中…"
                      : `加入发布队列（${selectedAccounts.length} 个账号）`}
                  </button>
                  <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
                    到发布时间后，在「发布队列」里点「去发布」会打开 X
                    的发帖页并带好文案，你确认后发出，再回来标记已发布。
                  </p>
                </>
              )}
            </div>
          </section>
        )}

        {tab === "posts" && (
          <PostsTab
            posts={posts}
            loading={postsQuery.isPending}
            error={postsQuery.error}
            onOpen={openPost}
            onDelete={(id) => deletePost.mutate(id)}
          />
        )}

        {tab === "queue" && (
          <QueueTab
            jobs={jobs}
            posts={posts}
            loading={jobsQuery.isPending}
            onNotice={setNotice}
            invalidateAll={invalidateAll}
          />
        )}

        {tab === "accounts" && (
          <AccountsTab
            accounts={accounts}
            loading={accountsQuery.isPending}
            onNotice={setNotice}
            invalidateAll={invalidateAll}
          />
        )}
      </main>
    </div>
  );
}

function MediaCard({
  media,
  onDelete,
}: {
  media: Media;
  onDelete: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <figure className="overflow-hidden rounded-lg border border-[var(--border)]">
      {media.kind === "image" ? (
        <img
          src={media.url}
          alt={media.prompt ?? "文章配图"}
          className="aspect-[4/3] w-full object-cover"
        />
      ) : (
        <video
          src={media.url}
          controls
          className="aspect-[4/3] w-full bg-black object-contain"
        />
      )}
      <figcaption className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs text-[var(--dim)]">
        <span>
          {media.kind === "video" ? "视频" : "图片"} ·{" "}
          {media.source === "generated" ? "AI 生成" : "已上传"}
        </span>
        {confirm ? (
          <span className="flex gap-2">
            <button
              type="button"
              onClick={onDelete}
              className="font-medium text-[var(--accent)]"
            >
              确认删除
            </button>
            <button type="button" onClick={() => setConfirm(false)}>
              取消
            </button>
          </span>
        ) : (
          <button
            type="button"
            aria-label="删除这张媒体"
            onClick={() => setConfirm(true)}
            className="px-1"
          >
            删除
          </button>
        )}
      </figcaption>
    </figure>
  );
}

function PostsTab({
  posts,
  loading,
  error,
  onOpen,
  onDelete,
}: {
  posts: Post[];
  loading: boolean;
  error: unknown;
  onOpen: (post: Post) => void;
  onDelete: (id: number) => void;
}) {
  const [filter, setFilter] = useState<"all" | Post["status"]>("all");
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const shown = posts.filter((p) => filter === "all" || p.status === filter);
  return (
    <section aria-label="文章库" className="mt-5">
      <h1 className="font-serif-cn text-2xl font-bold">文章库</h1>
      <div className="mt-3 flex gap-2">
        {(
          [
            ["all", "全部"],
            ["draft", "草稿"],
            ["ready", "已定稿"],
            ["archived", "已归档"],
          ] as ["all" | Post["status"], string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={`rounded-full px-3 py-1.5 text-sm ${
              filter === key
                ? "bg-[var(--text)] text-[var(--bg)]"
                : "bg-[var(--sand)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {loading && <p className="mt-6 text-sm text-[var(--dim)]">加载中…</p>}
      {error != null && (
        <p className="mt-6 text-sm text-[var(--accent)]">
          加载失败：{errText(error)}
        </p>
      )}
      {!loading && shown.length === 0 && (
        <p className="mt-8 text-center text-sm leading-relaxed text-[var(--dim)]">
          这里还没有文章。
          <br />
          去「创作台」写第一篇吧。
        </p>
      )}
      <ul className="mt-4 space-y-3">
        {shown.map((post) => (
          <li
            key={post.id}
            className="rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm"
          >
            <div className="flex items-start justify-between gap-3">
              <button
                type="button"
                onClick={() => onOpen(post)}
                className="min-w-0 flex-1 text-left"
              >
                <span className="block truncate font-serif-cn text-lg font-bold">
                  {post.title.trim() || "（无标题）"}
                </span>
                <span className="mt-1 line-clamp-2 block text-sm text-[var(--dim)]">
                  {post.body || "（正文为空）"}
                </span>
              </button>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
                  post.status === "ready"
                    ? "bg-[var(--sage)] text-white"
                    : "bg-[var(--sand)]"
                }`}
              >
                {POST_STATUS_LABEL[post.status]}
              </span>
            </div>
            <div className="mt-3 flex items-center justify-between text-xs text-[var(--dim)]">
              <span>更新于 {formatTime(post.updated_at)}</span>
              {confirmId === post.id ? (
                <span className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      onDelete(post.id);
                      setConfirmId(null);
                    }}
                    className="font-medium text-[var(--accent)]"
                  >
                    确认删除
                  </button>
                  <button type="button" onClick={() => setConfirmId(null)}>
                    取消
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmId(post.id)}
                  className="px-1"
                >
                  删除
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function QueueTab({
  jobs,
  posts,
  loading,
  onNotice,
  invalidateAll,
}: {
  jobs: Job[];
  posts: Post[];
  loading: boolean;
  onNotice: (msg: string) => void;
  invalidateAll: () => void;
}) {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<"all" | Job["status"]>("all");
  const [urlFor, setUrlFor] = useState<number | null>(null);
  const [urlText, setUrlText] = useState("");

  const updateJob = useMutation({
    mutationFn: (input: {
      id: number;
      status?: Job["status"];
      publishedUrl?: string | null;
    }) => api.updateJob(input),
    onSuccess: () => {
      setUrlFor(null);
      setUrlText("");
      invalidateAll();
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
    },
    onError: (e) => onNotice(`更新失败：${errText(e)}`),
  });
  const deleteJob = useMutation({
    mutationFn: (id: number) => api.deleteJob({ id }),
    onSuccess: () => invalidateAll(),
    onError: (e) => onNotice(`删除失败：${errText(e)}`),
  });

  const shown = jobs.filter((j) => filter === "all" || j.status === filter);
  const postById = new Map(posts.map((p) => [p.id, p]));

  return (
    <section aria-label="发布队列" className="mt-5">
      <h1 className="font-serif-cn text-2xl font-bold">发布队列</h1>
      <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
        点「去发布」会打开 X 的发帖页，文案已经带好；图片和视频请在发帖页里手动添加（X
        的发帖链接不能预带媒体）。发完回来标记「已发布」，可以顺手贴上帖子链接存档。
      </p>
      <div className="mt-3 flex gap-2">
        {(
          [
            ["all", "全部"],
            ["pending", "待发布"],
            ["published", "已发布"],
            ["failed", "失败"],
          ] as ["all" | Job["status"], string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={`rounded-full px-3 py-1.5 text-sm ${
              filter === key
                ? "bg-[var(--text)] text-[var(--bg)]"
                : "bg-[var(--sand)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {loading && <p className="mt-6 text-sm text-[var(--dim)]">加载中…</p>}
      {!loading && shown.length === 0 && (
        <p className="mt-8 text-center text-sm leading-relaxed text-[var(--dim)]">
          队列是空的。
          <br />
          在创作台写好文章，选好账号加入队列，就会出现在这里。
        </p>
      )}
      <ul className="mt-4 space-y-3">
        {shown.map((job) => {
          const post = postById.get(job.post_id);
          const text = post ? fullText(post) : job.post_title;
          return (
            <li
              key={job.id}
              className="rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-serif-cn text-base font-bold">
                    {job.post_title.trim() || "（无标题）"}
                  </p>
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    发到 {job.account_handle}
                    {job.scheduled_at
                      ? ` · 计划 ${job.scheduled_at.slice(0, 16).replace("T", " ")}`
                      : ""}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
                    job.status === "published"
                      ? "bg-[var(--sage)] text-white"
                      : job.status === "failed"
                        ? "bg-[var(--accent)] text-white"
                        : "bg-[var(--sand)]"
                  }`}
                >
                  {JOB_STATUS_LABEL[job.status]}
                </span>
              </div>
              {job.published_url && (
                <p className="mt-2 truncate text-sm">
                  <a
                    href={job.published_url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[var(--accent)] underline"
                  >
                    查看已发布帖子
                  </a>
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                {job.status === "pending" && (
                  <>
                    <a
                      href={intentUrl(text)}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-medium text-white"
                    >
                      去发布 ↗
                    </a>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await copyText(text);
                        onNotice(ok ? "文案已复制" : "复制失败，请重试");
                      }}
                      className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
                    >
                      复制文案
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setUrlFor(job.id);
                        setUrlText("");
                      }}
                      className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
                    >
                      标记已发布
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateJob.mutate({ id: job.id, status: "failed" })
                      }
                      className="px-2 py-2 text-sm text-[var(--dim)]"
                    >
                      标记失败
                    </button>
                  </>
                )}
                {job.status !== "pending" && (
                  <button
                    type="button"
                    onClick={() =>
                      updateJob.mutate({ id: job.id, status: "pending" })
                    }
                    className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
                  >
                    重新排队
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => deleteJob.mutate(job.id)}
                  className="px-2 py-2 text-sm text-[var(--dim)]"
                >
                  移出队列
                </button>
              </div>
              {urlFor === job.id && (
                <div className="mt-3 flex gap-2">
                  <label htmlFor={`url-${job.id}`} className="sr-only">
                    已发布帖子链接（可选）
                  </label>
                  <input
                    id={`url-${job.id}`}
                    {...FIELDS.updateJob.publishedUrl}
                    value={urlText}
                    onChange={(e) => setUrlText(e.target.value)}
                    placeholder="帖子链接（可选，粘贴后存档）"
                    className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
                  />
                  <button
                    type="button"
                    disabled={updateJob.isPending}
                    onClick={() =>
                      updateJob.mutate({
                        id: job.id,
                        status: "published",
                        publishedUrl: urlText.trim() || null,
                      })
                    }
                    className="shrink-0 rounded-lg bg-[var(--sage)] px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
                  >
                    确认已发布
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AccountsTab({
  accounts,
  loading,
  onNotice,
  invalidateAll,
}: {
  accounts: Account[];
  loading: boolean;
  onNotice: (msg: string) => void;
  invalidateAll: () => void;
}) {
  const [handle, setHandle] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [note, setNote] = useState("");
  const [handleError, setHandleError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<number | null>(null);

  const addAccount = useMutation({
    mutationFn: () =>
      api.addAccount({ handle: handle.trim(), displayName, note }),
    onSuccess: () => {
      setHandle("");
      setDisplayName("");
      setNote("");
      onNotice("账号已添加");
      invalidateAll();
    },
    onError: (e) => onNotice(`添加失败：${errText(e)}`),
  });
  const deleteAccount = useMutation({
    mutationFn: (id: number) => api.deleteAccount({ id }),
    onSuccess: () => invalidateAll(),
    onError: (e) => onNotice(`删除失败：${errText(e)}`),
  });

  return (
    <section aria-label="推特账号" className="mt-5">
      <h1 className="font-serif-cn text-2xl font-bold">推特账号</h1>
      <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
        把你要运营的 X 账号都加进来，写文章时可以一次选多个账号加入发布队列。发布时用你自己的浏览器打开
        X 并登录对应账号确认发出，这里不保存任何账号密码。
      </p>

      <form
        className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (!handle.trim()) {
            setHandleError("请填写账号名，例如 @myaccount");
            return;
          }
          setHandleError(null);
          addAccount.mutate();
        }}
      >
        <label htmlFor="acc-handle" className="text-sm font-medium">
          账号名 *
        </label>
        <input
          id="acc-handle"
          {...FIELDS.addAccount.handle}
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          placeholder="@myaccount"
          className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
        />
        {handleError && (
          <p className="mt-1 text-sm text-[var(--accent)]">{handleError}</p>
        )}
        <label htmlFor="acc-name" className="mt-3 block text-sm font-medium">
          显示名称（可选）
        </label>
        <input
          id="acc-name"
          {...FIELDS.addAccount.displayName}
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          placeholder="例如：旅行日记"
          className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
        />
        <label htmlFor="acc-note" className="mt-3 block text-sm font-medium">
          备注（可选）
        </label>
        <input
          id="acc-note"
          {...FIELDS.addAccount.note}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="例如：主账号，发生活和旅行"
          className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={addAccount.isPending}
          className="mt-4 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {addAccount.isPending ? "添加中…" : "添加账号"}
        </button>
      </form>

      {loading && <p className="mt-6 text-sm text-[var(--dim)]">加载中…</p>}
      {!loading && accounts.length === 0 && (
        <p className="mt-8 text-center text-sm text-[var(--dim)]">
          还没有账号，用上面的表单添加第一个。
        </p>
      )}
      <ul className="mt-4 space-y-3">
        {accounts.map((a) => (
          <li
            key={a.id}
            className="flex items-start justify-between gap-3 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-sm"
          >
            <div className="min-w-0">
              <p className="font-serif-cn text-base font-bold">{a.handle}</p>
              {a.display_name && (
                <p className="mt-0.5 text-sm">{a.display_name}</p>
              )}
              {a.note && (
                <p className="mt-0.5 text-sm text-[var(--dim)]">{a.note}</p>
              )}
              <a
                href={`https://x.com/${a.handle.replace(/^@/, "")}`}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-block py-1 text-sm text-[var(--accent)] underline"
              >
                打开主页 ↗
              </a>
            </div>
            {confirmId === a.id ? (
              <span className="flex shrink-0 gap-3 text-sm">
                <button
                  type="button"
                  onClick={() => {
                    deleteAccount.mutate(a.id);
                    setConfirmId(null);
                  }}
                  className="font-medium text-[var(--accent)]"
                >
                  确认删除
                </button>
                <button type="button" onClick={() => setConfirmId(null)}>
                  取消
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmId(a.id)}
                className="shrink-0 px-1 text-sm text-[var(--dim)]"
              >
                删除
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
