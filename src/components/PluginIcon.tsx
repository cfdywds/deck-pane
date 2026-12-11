// 插件图标：按 CDN 主源 → 镜像 → 令牌底色首字母占位 的顺序降级
import { useEffect, useMemo, useState } from "react";
import { pluginAssetUrls } from "../shared/pluginAssets";

export interface PluginIconProps {
  name: string;
  version?: string | null;
  /** 包内相对路径，通常是 icon.png */
  asset?: string | null;
  /** 取不到图时显示的首字（一般是标题首字） */
  fallbackText: string;
  size?: number;
}

export function PluginIcon({
  name,
  version,
  asset = "icon.png",
  fallbackText,
  size = 36,
}: PluginIconProps) {
  const candidates = useMemo(() => {
    if (!asset || !version) return [];
    return pluginAssetUrls(name, version, asset);
  }, [name, version, asset]);
  const [index, setIndex] = useState(0);

  // 换插件要重置回主源
  useEffect(() => {
    setIndex(0);
  }, [candidates.join("|")]);

  const src = candidates[index];
  const style = {
    width: size,
    height: size,
    borderRadius: 8,
    background: "var(--td-item-bg)",
    color: "var(--td-text-muted)",
  } as const;

  if (src) {
    return (
      <img
        src={src}
        alt=""
        data-testid="plugin-icon-image"
        data-source={index}
        style={{ ...style, objectFit: "cover" }}
        onError={() => setIndex((prev) => prev + 1)}
      />
    );
  }

  return (
    <div
      data-testid="plugin-icon-fallback"
      style={{
        ...style,
        display: "grid",
        placeItems: "center",
        fontSize: Math.round(size * 0.32),
        fontWeight: 600,
      }}
    >
      {(fallbackText || "?").slice(0, 1)}
    </div>
  );
}
