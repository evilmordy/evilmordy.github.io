---
date: '2026-09-05'
---

# React 白屏：后端扁平化的字段名与前端类型对不上

---

## 问题现象

博客项目 `blog-web` 前端打开是白屏——浏览器里 `<body>` 只剩一个空的 `<div id="root">`，控制台一堆红色报错。排查过程中还出现过另一种表现：标题、正文、标签都能显示，唯独作者名那块是空的。

两件事是同一个坑。

## 踩坑点：接口返回的「形状」和前端想的「形状」不一样

前端渲染作者名和标签的代码长这样（`PostGrid.tsx`）：

```tsx
<h3>{post.title}</h3>
<Tags tags={post.tags} />              // 期望 tags 是 string[]
<p>{post.author_name}</p>              // 期望是顶层字段 author_name
```

对应的类型定义（`types/post.ts`）也是这么声明的：

```ts
export type Post = {
  id: number;
  title: string;
  body: string;
  published: boolean;
  author_name: string;   // 顶层字符串
  tags: string[];        // 纯字符串数组
};
```

也就是说，前端以为每个帖子长这样：

```json
{
  "id": 1,
  "title": "欢迎",
  "author_name": "admin",
  "tags": ["公告"]
}
```

但后端 Prisma 的 `findMany` 用了 `include` 拉关联：

```ts
include: {
  author: { select: { name: true } },
  tags: { select: { tag: { select: { id: true, name: true } } } },
}
```

返回来的真实结构是**嵌套**的：

```json
{
  "id": 1,
  "title": "欢迎",
  "author": { "name": "admin" },        // 字段名是 author，值是个对象
  "tags": [ { "tag": { "name": "公告" } } ] // 数组里是对象，不是字符串
}
```

两处都对不上：

1. **键名**：前端要 `author_name`，后端给的是 `author`。
2. **值的类型**：前端要 `string` / `string[]`，后端给的是对象 `{ name }` / 对象数组 `[{ tag: {...} }]`。

这就是「数据结构不匹配」的具体含义——不是接口挂了，而是形状变了。

## 为什么有时候白屏、有时候只是作者名不显示

看前端怎么用这些字段，能解释两种现象：

- 写 `p.author.name` 或直接拿对象去渲染，会在渲染阶段抛错（`Cannot read properties of undefined` / React 不允许渲染对象），React 直接把整棵树卸载 → **白屏**。
- 如果访问的是一个**不存在的顶层字段**（比如 `post.author_name`），JS 里只会得到 `undefined`，React 渲染 `{undefined}` 是合法的、只是什么都不显示 → **不崩，但作者名是空的**。

所以排查时别被「HTTP 200」骗了。接口通了、数据也在，不代表字段名对得上。先别怀疑 CORS 或 500，直接用 `curl` 把返回的 `keys()` 打出来，跟 `types/post.ts` 一行行比对：

```bash
curl -s "http://localhost:3000/api/posts?published=true" \
  | python3 -c "import sys,json; print(list(json.load(sys.stdin)['items'][0].keys()))"
```

## 解决方案：后端做扁平化，键名逐字对齐前端类型

在返回前把嵌套结构拍平，字段名必须和前端类型**一字不差**：

```ts
const posts = items.map(p => ({
  ...p,
  author_name: p.author.name,           // 键名 = 类型里的 author_name
  tags: p.tags.map(t => t.tag.name),    // 从 [{tag:{name}}] 抽成 string[]
}));

res.json({ items: posts, page, pageSize, total });
```

最容易翻车的点：拍平做了，但键名顺手写成了 `author`（或 `authorName`），跟前端 `author_name` 还是对不上。改了之后 `tsx watch` / HMR 会自己重启，别忘再用上面的 `curl` 验证一遍 `keys()`。

## 通用教训

前后端分离项目里，前端有 `Post` 类型、后端 JSON 又「看起来差不多」，是最隐蔽的坑之一：

- `author` vs `author_name`、`{ name }` vs `"admin"` 这种差异，IDE 静态检查**发现不了**，因为两端是两份独立的代码，只有跑起来、请求打到真接口那一刻才暴露。
- 契约应当只有一份：要么以后端返回结构为准、前端照着写类型；要么两端共享同一份类型/ schema。否则任何一方「顺手改一下」都会再次引发这类白屏。
