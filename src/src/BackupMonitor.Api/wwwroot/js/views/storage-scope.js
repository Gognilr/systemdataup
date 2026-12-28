import { api } from '../api.js';

export const read = path => api('/api/v1/admin/' + path, { signal: AbortSignal.timeout(15000) });

// 分页期间对象增减或重复时，不能把已读部分标成全库。
export async function allPages(path, key, current) {
  const rows = new Map();
  const join = path.includes('?') ? '&' : '?';
  let total;
  for (let page = 1; current(); page++) {
    const data = await read(`${path}${join}page=${page}&pageSize=200`);
    total ??= data.totalCount;
    if (!Number.isSafeInteger(total) || total < 0 || data.totalCount !== total)
      throw new Error('统计范围已变化');
    for (const item of data.items) {
      const id = key(item);
      if (!id || rows.has(id)) throw new Error('分组不完整');
      rows.set(id, item);
    }
    if (rows.size === total) return [...rows.values()];
    if (!data.items.length || rows.size > total) throw new Error('列表不完整');
  }
  throw new Error('已离开当前页面');
}
