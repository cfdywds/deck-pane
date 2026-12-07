// 联系人头像：颜色只从主题令牌取（--td-avatar-1…6），组件内不写死色值
import { avatarIndexFor, avatarLabel } from "../../shared/mailContacts";

interface Props {
  /** 显示名 */
  name: string;
  /** 邮箱（决定头像色与首字母兜底） */
  email: string;
  /** 尺寸（px） */
  size?: number;
  /** 覆盖配色索引（1~6） */
  index?: number;
}

/** 首字母圆形头像 */
export function ContactAvatar({ name, email, size = 26, index }: Props) {
  const paletteIndex = index ?? avatarIndexFor(email);
  return (
    <span
      aria-hidden="true"
      data-avatar-index={paletteIndex}
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white select-none"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(9, Math.round(size * 0.42)),
        backgroundColor: `var(--td-avatar-${paletteIndex})`,
        boxShadow: "inset 0 0 0 1px var(--td-card-border)",
      }}
    >
      {avatarLabel(name, email)}
    </span>
  );
}
