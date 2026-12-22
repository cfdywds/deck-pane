// 轻量语音输入按钮（复用 useVoiceInput 状态，适配所有主题令牌）
import { Mic, MicOff } from "lucide-react";

export interface AiVoiceButtonProps {
  supported: boolean;
  listening: boolean;
  disabled?: boolean;
  onToggle: () => void;
  testId?: string;
}

export function AiVoiceButton({
  supported,
  listening,
  disabled = false,
  onToggle,
  testId = "ai-voice-btn",
}: AiVoiceButtonProps) {
  const title = !supported
    ? "当前运行环境不支持语音识别"
    : listening
      ? "正在聆听，点击停止"
      : "语音输入（中文）";

  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={listening ? "停止语音输入" : "语音输入"}
      aria-pressed={listening}
      title={title}
      disabled={disabled || !supported}
      onClick={onToggle}
      className={
        listening
          ? "inline-flex h-8 w-8 shrink-0 animate-pulse cursor-pointer items-center justify-center rounded-lg bg-[var(--td-accent)] text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-40"
          : "td-surface-hover inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--td-text-muted)] transition-colors hover:text-[var(--td-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
      }
    >
      {supported ? (
        <Mic className="h-4 w-4" />
      ) : (
        <MicOff className="h-3.5 w-3.5" />
      )}
    </button>
  );
}
