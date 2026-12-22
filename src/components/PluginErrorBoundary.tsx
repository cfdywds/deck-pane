// 插件沙箱视图错误边界组件：防止单个插件异常导致整个桌面画布白屏
import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";

interface ErrorBoundaryProps {
  onReset?: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class PluginErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: "",
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || "未知渲染错误",
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // 异常已被边界捕获并转为界面降级提示
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-full flex flex-col items-center justify-center gap-2 p-3 text-center rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs">
          <div className="font-semibold text-rose-700">插件卡片渲染异常</div>
          <div className="text-[0.625rem] text-[var(--td-text-muted)] break-all">
            {this.state.errorMessage}
          </div>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, errorMessage: "" });
              this.props.onReset?.();
            }}
            className="px-2.5 py-1 rounded-md bg-rose-600 text-white text-[0.625rem]"
          >
            重试加载
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
