// 语音输入自定义 Hook：基于 WebView2 原生 SpeechRecognition API，零重型本地依赖
import { useCallback, useEffect, useRef, useState } from "react";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function resolveSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function mapSpeechError(code: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "未获得麦克风权限，请在系统设置中允许访问";
    case "no-speech":
      return "未检测到语音输入，请重试";
    case "audio-capture":
      return "未找到可用的麦克风设备";
    case "network":
      return "语音识别服务暂不可用（请检查网络或系统语音组件）";
    default:
      return `语音识别失败（${code || "unknown"}）`;
  }
}

export interface UseVoiceInputOptions {
  /** 识别语言（默认 zh-CN） */
  lang?: string;
  /** 识别到最终文本时的回调 */
  onFinalTranscript: (text: string) => void;
}

export interface UseVoiceInputResult {
  supported: boolean;
  listening: boolean;
  interimText: string;
  error: string | null;
  toggle: () => void;
  stop: () => void;
  clearError: () => void;
}

/** 轻量语音输入控制 Hook */
export function useVoiceInput({
  lang = "zh-CN",
  onFinalTranscript,
}: UseVoiceInputOptions): UseVoiceInputResult {
  const [supported] = useState<boolean>(() => resolveSpeechRecognitionCtor() !== null);
  const [listening, setListening] = useState(false);
  const [interimText, setInterimText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const callbackRef = useRef(onFinalTranscript);
  callbackRef.current = onFinalTranscript;

  const stop = useCallback(() => {
    const rec = recognitionRef.current;
    if (rec) {
      try {
        rec.stop();
      } catch {
        // 忽略已停止实例的重复调用异常
      }
      recognitionRef.current = null;
    }
    setListening(false);
    setInterimText("");
  }, []);

  const toggle = useCallback(() => {
    if (listening) {
      stop();
      return;
    }
    const Ctor = resolveSpeechRecognitionCtor();
    if (!Ctor) {
      setError("当前运行环境不支持浏览器原生语音识别");
      return;
    }
    setError(null);
    setInterimText("");
    try {
      const rec = new Ctor();
      rec.lang = lang;
      rec.continuous = false;
      rec.interimResults = true;
      rec.onresult = (event) => {
        let finalChunk = "";
        let interimChunk = "";
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const text = result?.[0]?.transcript ?? "";
          if (result?.isFinal) {
            finalChunk += text;
          } else {
            interimChunk += text;
          }
        }
        setInterimText(interimChunk.trim());
        const cleaned = finalChunk.trim();
        if (cleaned) {
          callbackRef.current(cleaned);
        }
      };
      rec.onerror = (event) => {
        if (event.error !== "aborted") {
          setError(mapSpeechError(event.error));
        }
        setListening(false);
        setInterimText("");
        recognitionRef.current = null;
      };
      rec.onend = () => {
        setListening(false);
        setInterimText("");
        recognitionRef.current = null;
      };
      recognitionRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      setError("启动语音识别失败，请检查麦克风权限");
      setListening(false);
      recognitionRef.current = null;
    }
  }, [lang, listening, stop]);

  useEffect(() => {
    return () => {
      const rec = recognitionRef.current;
      if (rec) {
        try {
          rec.abort();
        } catch {
          // 忽略卸载阶段的清理异常
        }
        recognitionRef.current = null;
      }
    };
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return {
    supported,
    listening,
    interimText,
    error,
    toggle,
    stop,
    clearError,
  };
}
