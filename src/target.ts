import { type Api, type Fields, Failure } from "./http.js";
import { findPage } from "./fields.js";
import { addable, bases, directory, media } from "./knowledge.js";
import { verifyPrivate } from "./manage.js";
const verified = { status: "verified" };
function partial(reason: string) {
  return { status: "partial_success", reason };
}
function uncertain(reason: string) {
  return { status: "accepted_unverified", reason };
}
export type Target = { knowledge_base_id: string; folder_id?: string };
type Listing = Awaited<ReturnType<typeof directory>>;
function location(page: Listing, target: Target) {
  const root = target.knowledge_base_id;
  const parent = target.folder_id ?? root;
  if (!page.current_path) return undefined;
  const path = page.current_path;
  if (path.length === 0) return parent === root ? [root] : undefined;
  const ids = path.map((p) => p.folder_id);
  if (
    ids[0] !== root ||
    ids.at(-1) !== parent ||
    new Set(ids).size !== ids.length ||
    path.some((p, i) => i > 0 && p.parent_folder_id !== undefined && p.parent_folder_id !== ids[i - 1])
  )
    return undefined;
  return ids;
}

function titleEvidence(expected: string, observed: string) {
  if (observed === expected) return undefined;
  const text = observed.trim().normalize();
  const prefix = text.replace(/(?:\.{2,3}|…)$/, "");
  if (
    !text ||
    text === expected.normalize() ||
    (prefix !== text && expected.startsWith(prefix)) ||
    (text.startsWith(expected) && /^_\d{12}_\d+\.?$/.test(text.slice(expected.length)))
  )
    return uncertain("目录标题为空或可能经过转换，无法确认完整标题");
  return partial("目录标题与提交标题冲突");
}

export async function checkDestination(api: Api, target: Target) {
  if (!api.cfg.writable) throw new Failure("READ_ONLY", "当前为只读模式。");
  const { knowledge_base_id } = target;
  const denied = () => new Failure("BASE_NOT_ALLOWED", "未确认目标库的挂库权限或目录归属。", { ...target });
  if (!api.cfg.allowed.has(knowledge_base_id)) throw denied();
  if (api.cfg.privateOnly) await verifyPrivate(api, knowledge_base_id);
  const allowed = await findPage(
    (cursor) => addable(api, { cursor, limit: 50 }),
    (page) => page.addable_knowledge_base_list.some((b) => b.id === knowledge_base_id),
  );
  if (!allowed || !(await bases(api, { ids: [knowledge_base_id] })).infos.length) throw denied();
  const list = (cursor: string) => directory(api, { ...target, cursor, limit: 50 });
  const path = location(await list(""), target);
  if (!path) throw denied();
  return path;
}
export async function authorize(api: Api, target: Target) {
  await checkDestination(api, target);
}
export async function verifyMedia(
  api: Api,
  target: Target,
  media_id: string,
  media_type: number,
  title?: string,
  note_id?: string,
  path?: string[],
): Promise<Fields> {
  const { knowledge_base_id, folder_id } = target;
  const list = (cursor: string) => directory(api, { ...target, cursor, limit: 50 });
  const info = await media(api, { media_id });
  if (info.media_type !== media_type || (note_id !== undefined && info.note_id !== note_id))
    return partial("媒体类型或笔记 ID 不匹配");
  if (
    (info.knowledge_base_id !== undefined && info.knowledge_base_id !== knowledge_base_id) ||
    (info.parent_folder_id !== undefined && info.parent_folder_id !== (folder_id ?? knowledge_base_id))
  )
    return partial("媒体归属与目标位置冲突");
  let issue: ReturnType<typeof titleEvidence>;
  const found = await findPage(list, (page) => {
    if (!page.current_path) {
      issue = uncertain("目录缺少路径信息");
      return true;
    }
    const current = location(page, target);
    if (!current || (path && JSON.stringify(current) !== JSON.stringify(path))) {
      issue = partial("目录路径与挂库目标冲突");
      return true;
    }
    path = current;
    let matched = false;
    for (const item of page.knowledge_list) {
      if (item.kind !== "media" || item.media_id !== media_id) continue;
      matched = true;
      if (
        (item.parent_folder_id !== undefined && item.parent_folder_id !== (folder_id ?? knowledge_base_id)) ||
        (item.media_type !== undefined && item.media_type !== media_type)
      ) {
        issue = partial("父目录或媒体类型冲突");
        return true;
      }
      const titleIssue = title === undefined ? undefined : titleEvidence(title, item.title);
      if (titleIssue?.status === "partial_success") {
        issue = titleIssue;
        return true;
      }
      issue ??= titleIssue;
      if (item.parent_folder_id === undefined) issue ??= uncertain("未返回条目的父目录");
    }
    return matched;
  });
  if (issue) return issue;
  return found ? { ...verified, path } : uncertain("目录内尚未查到返回的媒体 ID");
}
