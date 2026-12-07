// Windows Phone Metro 磁贴统一矢量图标渲染组件
import {
  AppWindow,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  Globe,
  Presentation,
  ShieldCheck,
  StickyNote,
  Terminal,
} from "lucide-react";
import type { MetroIconKind } from "../shared/metroTileStyle";

interface MetroTileIconProps {
  kind: MetroIconKind;
  size?: number;
  className?: string;
}

/**
 * 按 Metro 语义类型渲染锐利单色矢量图标
 */
export function MetroTileIcon({
  kind,
  size = 15,
  className,
}: MetroTileIconProps) {
  const sharedProps = {
    size,
    strokeWidth: 2,
    className,
    "aria-hidden": true as const,
  };

  switch (kind) {
    case "app":
      return <AppWindow {...sharedProps} />;
    case "script":
      return <Terminal {...sharedProps} />;
    case "folder":
      return <Folder {...sharedProps} />;
    case "url":
      return <Globe {...sharedProps} />;
    case "file-pdf":
    case "file-doc":
      return <FileText {...sharedProps} />;
    case "file-sheet":
      return <FileSpreadsheet {...sharedProps} />;
    case "file-slide":
      return <Presentation {...sharedProps} />;
    case "file-code":
      return <FileCode2 {...sharedProps} />;
    case "file-archive":
      return <FileArchive {...sharedProps} />;
    case "file-media":
      return <FileImage {...sharedProps} />;
    case "note":
      return <StickyNote {...sharedProps} />;
    case "vault":
      return <ShieldCheck {...sharedProps} />;
    case "file-default":
    default:
      return <File {...sharedProps} />;
  }
}
