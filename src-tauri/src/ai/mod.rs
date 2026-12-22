//! AI 助手模块：基础协议类型、DPAPI 密钥存储与进程内运行时状态

pub mod clipboard_vision;
pub mod context;
pub mod extras;
pub mod host_tools;
pub mod mcp;
pub mod mentions;
pub mod orchestrator;
pub mod providers;
pub mod secrets;
pub mod store;
pub mod tools;
pub mod types;

use std::collections::HashMap;
use std::sync::Mutex;
use tokio::sync::oneshot;
use tokio::sync::watch;

/// AI 进程内运行时状态（维护活跃流式请求的取消通道与待确认工具调用的挂起通道）
#[derive(Default)]
pub struct AiRuntime {
    /// 活跃流式请求取消信号表（key: request_id）
    active_streams: Mutex<HashMap<String, watch::Sender<bool>>>,
    /// 挂起的人工确认通道表（key: confirm_id）
    pending_confirms: Mutex<HashMap<String, oneshot::Sender<bool>>>,
}

impl AiRuntime {
    /// 创建空的运行时状态容器
    pub fn new() -> Self {
        Self::default()
    }

    /// 登记一次新的流式请求并返回取消信号接收端（收到 `true` 表示请求已被取消）
    pub fn register_stream(&self, request_id: &str) -> watch::Receiver<bool> {
        let (tx, rx) = watch::channel(false);
        if let Ok(mut guard) = self.active_streams.lock() {
            guard.insert(request_id.to_string(), tx);
        }
        rx
    }

    /// 向指定流式请求发送取消信号（若存在且仍有监听端则返回 `true`）
    pub fn cancel_stream(&self, request_id: &str) -> bool {
        let Ok(guard) = self.active_streams.lock() else {
            return false;
        };
        guard
            .get(request_id)
            .map(|tx| tx.send(true).is_ok())
            .unwrap_or(false)
    }

    /// 流式请求结束后注销其取消通道
    pub fn unregister_stream(&self, request_id: &str) {
        if let Ok(mut guard) = self.active_streams.lock() {
            guard.remove(request_id);
        }
    }

    /// 登记一次待人工确认的工具调用并返回一次性结果接收端
    pub fn register_confirm(&self, confirm_id: &str) -> oneshot::Receiver<bool> {
        let (tx, rx) = oneshot::channel();
        if let Ok(mut guard) = self.pending_confirms.lock() {
            guard.insert(confirm_id.to_string(), tx);
        }
        rx
    }

    /// 提交人工确认决定并唤醒等待端（成功投递返回 `true`）
    pub fn resolve_confirm(&self, confirm_id: &str, approved: bool) -> bool {
        let tx = self
            .pending_confirms
            .lock()
            .ok()
            .and_then(|mut guard| guard.remove(confirm_id));
        tx.map(|sender| sender.send(approved).is_ok())
            .unwrap_or(false)
    }

    /// 丢弃超时的确认通道记录（释放资源并使接收端感知已取消）
    pub fn drop_confirm(&self, confirm_id: &str) {
        if let Ok(mut guard) = self.pending_confirms.lock() {
            guard.remove(confirm_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_register_cancel_and_unregister_flow() {
        let runtime = AiRuntime::new();
        let rx = runtime.register_stream("req-1");
        assert!(!*rx.borrow());

        assert!(runtime.cancel_stream("req-1"));
        assert!(*rx.borrow());

        assert!(!runtime.cancel_stream("req-missing"));

        runtime.unregister_stream("req-1");
        assert!(!runtime.cancel_stream("req-1"));
    }

    #[test]
    fn confirm_register_resolve_and_drop_flow() {
        let runtime = AiRuntime::new();
        let mut rx = runtime.register_confirm("cfm-1");
        assert!(runtime.resolve_confirm("cfm-1", true));
        assert_eq!(rx.try_recv(), Ok(true));

        // 重复提交或未知 ID 返回 false
        assert!(!runtime.resolve_confirm("cfm-1", false));
        assert!(!runtime.resolve_confirm("cfm-missing", true));

        let mut rx_dropped = runtime.register_confirm("cfm-2");
        runtime.drop_confirm("cfm-2");
        assert!(rx_dropped.try_recv().is_err());
    }
}
