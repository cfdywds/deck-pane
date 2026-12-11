// 插件包内静态资源（icon / 截图）的取址规则
//
// 我们不自建图床：索引里存的是**包内相对路径**，客户端按「CDN + 包名@版本 + 路径」取。
// 主源 jsDelivr，失败回退 npmmirror 的文件服务，再失败由 UI 用令牌底色占位。

/** 包内路径清洗：只允许相对路径，拒绝绝对路径与穿越 */
export function sanitizeAssetPath(input: string): string | null {
  const trimmed = input.trim().replace(/^\/+/, "");
  if (!trimmed) return null;
  if (trimmed.includes("..") || trimmed.includes("\\")) return null;
  if (/^[a-z]+:/i.test(trimmed)) return null;
  return trimmed;
}

/** 依次尝试的候选地址；顺序即优先级 */
export function pluginAssetUrls(
  name: string,
  version: string,
  path: string,
): string[] {
  const safe = sanitizeAssetPath(path);
  if (!safe || !name || !version) return [];
  return [
    `https://cdn.jsdelivr.net/npm/${name}@${version}/${safe}`,
    `https://registry.npmmirror.com/${name}/${version}/files/${safe}`,
  ];
}

/** 便于测试与文档引用：默认主源 */
export function primaryAssetUrl(
  name: string,
  version: string,
  path: string,
): string | null {
  return pluginAssetUrls(name, version, path)[0] ?? null;
}
