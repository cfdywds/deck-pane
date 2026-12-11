// 插件市场错误码 → 用户可读的标题、处置建议与是否可重试
//
// 后端返回的是 `{ code, message, detail, retryable }`；message 偏技术，
// 这里补一句「用户该干什么」，避免界面上只出现一句看不懂的英文错误码。

export interface MarketErrorHint {
  title: string;
  advice: string;
  canRetry: boolean;
}

const HINTS: Record<string, MarketErrorHint> = {
  E_NETWORK: {
    title: "网络不通",
    advice: "检查网络或代理后重试；镜像源也会自动尝试。",
    canRetry: true,
  },
  E_NOT_FOUND: {
    title: "找不到该版本",
    advice: "刷新索引后再试；插件可能已被下架。",
    canRetry: true,
  },
  E_INTEGRITY: {
    title: "安装包校验失败",
    advice: "已中止安装，未写入任何文件。重试一次；若反复失败请反馈。",
    canRetry: true,
  },
  E_MANIFEST: {
    title: "插件包内容不合法",
    advice: "该版本可能打包有误，换一个版本或联系插件作者。",
    canRetry: false,
  },
  E_VERSION: {
    title: "版本不兼容",
    advice: "升级 Deck Pane，或选择支持当前版本的插件版本。",
    canRetry: false,
  },
  E_PERMISSIONS: {
    title: "需要确认新权限",
    advice: "确认新增权限后才会安装；不确认则保留原版本。",
    canRetry: false,
  },
  E_LOCKED: {
    title: "有任务正在占用",
    advice: "等待当前安装结束，或关掉正在使用该插件的窗口后重试。",
    canRetry: true,
  },
  E_CANCELLED: {
    title: "已取消",
    advice: "安装已中止，未做任何改动。",
    canRetry: true,
  },
  E_FORMAT: {
    title: "索引版本过新",
    advice: "当前客户端不支持该索引格式，请升级 Deck Pane。",
    canRetry: false,
  },
  E_IO: {
    title: "本地写入失败",
    advice: "检查数据目录权限与磁盘剩余空间后重试。",
    canRetry: true,
  },
};

/** 未收录的错误码也要给出可用的兜底文案，不能显示空白或 undefined */
export function describeMarketErrorCode(
  code?: string,
  retryable = true,
): MarketErrorHint {
  const known = code ? HINTS[code] : undefined;
  if (known) return known;
  return {
    title: "操作失败",
    advice: "可以重试一次；持续失败请带上详情反馈。",
    canRetry: retryable,
  };
}

/** 已知错误码列表（供测试与文档对照） */
export const MARKET_ERROR_CODES = Object.keys(HINTS);
