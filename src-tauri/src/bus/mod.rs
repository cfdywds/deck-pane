//! 卡片消息总线公共规范（Card Bus Contract）：
//! - `contract`：声明式契约结构体、统一请求/回执信封与轻量 JSON Schema 校验；
//! - `registry`：双源汇聚（核心内置卡 + 已加载插件 manifest）能力注册表；
//! - `router`：在线实例登记、双执行端路由、`oneshot` 超时回执与内存 Trace 环；
//! - `handlers`：第一批内置卡片的 backend 处理器。

pub mod contract;
pub mod handlers;
pub mod registry;
pub mod router;

pub use contract::{
    validate_bus_contract, validate_params_against_schema, BusCallRequest, BusCallResult,
    BusErrorCode, BusErrorDetail, BusPublishInput, BusReplyInput, BusSource, BusTarget,
    BusTraceEntry, CardBusApiSpec, CardBusContract, CardCapabilityDetail, CardCapabilitySummary,
    OnlineCardInstance,
};
pub use registry::{build_capability_registry, core_card_contracts};
pub use router::{dispatch_bus_call, publish_bus_event, BusRuntime};
