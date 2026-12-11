// 插件图标取址与降级
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PluginIcon } from "../components/PluginIcon";
import {
  pluginAssetUrls,
  primaryAssetUrl,
  sanitizeAssetPath,
} from "../shared/pluginAssets";

describe("pluginAssets 取址", () => {
  it("生成 jsDelivr 主源与 npmmirror 回退", () => {
    const urls = pluginAssetUrls("@deckpane/themes-atelier", "1.0.0", "icon.png");
    expect(urls).toEqual([
      "https://cdn.jsdelivr.net/npm/@deckpane/themes-atelier@1.0.0/icon.png",
      "https://registry.npmmirror.com/@deckpane/themes-atelier/1.0.0/files/icon.png",
    ]);
    expect(primaryAssetUrl("@deckpane/x", "1.0.0", "a/b.png")).toContain(
      "cdn.jsdelivr.net",
    );
  });

  it("拒绝越界与绝对路径", () => {
    expect(sanitizeAssetPath("../secret.png")).toBeNull();
    expect(sanitizeAssetPath("a/../../b.png")).toBeNull();
    expect(sanitizeAssetPath("C:\\x.png")).toBeNull();
    expect(sanitizeAssetPath("https://evil.test/x.png")).toBeNull();
    expect(sanitizeAssetPath("/icon.png")).toBe("icon.png");
    expect(pluginAssetUrls("@a/b", "1.0.0", "../x.png")).toEqual([]);
    expect(pluginAssetUrls("", "1.0.0", "icon.png")).toEqual([]);
    expect(pluginAssetUrls("@a/b", "", "icon.png")).toEqual([]);
  });
});

describe("PluginIcon 降级", () => {
  afterEach(() => cleanup());

  it("有版本时先渲染主源图片", () => {
    render(
      <PluginIcon name="@deckpane/themes-atelier" version="1.0.0" fallbackText="质" />,
    );
    const image = screen.getByTestId("plugin-icon-image");
    expect(image).toHaveAttribute(
      "src",
      "https://cdn.jsdelivr.net/npm/@deckpane/themes-atelier@1.0.0/icon.png",
    );
    expect(image).toHaveAttribute("data-source", "0");
  });

  it("主源失败后换镜像；镜像也失败则用首字占位", () => {
    render(<PluginIcon name="@x/y" version="1.0.0" fallbackText="演" />);
    const first = screen.getByTestId("plugin-icon-image");
    fireEvent.error(first);
    const second = screen.getByTestId("plugin-icon-image");
    expect(second).toHaveAttribute("data-source", "1");
    expect(second.getAttribute("src")).toContain("registry.npmmirror.com");
    fireEvent.error(second);
    expect(screen.getByTestId("plugin-icon-fallback")).toHaveTextContent("演");
  });

  it("没有版本信息时直接占位，不去请求网络", () => {
    render(<PluginIcon name="@x/y" version={null} fallbackText="占" />);
    expect(screen.queryByTestId("plugin-icon-image")).toBeNull();
    expect(screen.getByTestId("plugin-icon-fallback")).toHaveTextContent("占");
  });
});
