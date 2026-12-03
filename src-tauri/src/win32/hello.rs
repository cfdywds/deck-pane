// Windows Hello 生物识别校验：可用性探测与当前 Windows 用户绑定的一次性验证
use serde::Serialize;

/// Hello 可用性
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HelloAvailability {
    Available,
    DeviceNotPresent,
    NotConfiguredForUser,
    DisabledByPolicy,
    DeviceBusy,
    Unknown,
}

/// Hello 验证结果
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HelloOutcome {
    Verified,
    DeviceNotPresent,
    NotConfiguredForUser,
    DisabledByPolicy,
    DeviceBusy,
    RetriesExhausted,
    Canceled,
    Unknown,
}

#[cfg(windows)]
pub fn availability() -> HelloAvailability {
    use windows::Security::Credentials::UI::{
        UserConsentVerifier, UserConsentVerifierAvailability,
    };

    let Ok(operation) = UserConsentVerifier::CheckAvailabilityAsync() else {
        return HelloAvailability::Unknown;
    };
    match operation.get() {
        Ok(UserConsentVerifierAvailability::Available) => HelloAvailability::Available,
        Ok(UserConsentVerifierAvailability::DeviceNotPresent) => {
            HelloAvailability::DeviceNotPresent
        }
        Ok(UserConsentVerifierAvailability::NotConfiguredForUser) => {
            HelloAvailability::NotConfiguredForUser
        }
        Ok(UserConsentVerifierAvailability::DisabledByPolicy) => {
            HelloAvailability::DisabledByPolicy
        }
        Ok(UserConsentVerifierAvailability::DeviceBusy) => HelloAvailability::DeviceBusy,
        _ => HelloAvailability::Unknown,
    }
}

/// 弹出系统 Hello 校验框（阻塞直到用户完成或取消）
#[cfg(windows)]
pub fn request_verification(message: &str) -> Result<HelloOutcome, String> {
    use windows::core::HSTRING;
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier};

    let operation = UserConsentVerifier::RequestVerificationAsync(&HSTRING::from(message))
        .map_err(|err| format!("发起 Windows Hello 校验失败: {}", err.message()))?;
    let result = operation
        .get()
        .map_err(|err| format!("等待 Windows Hello 结果失败: {}", err.message()))?;
    Ok(match result {
        UserConsentVerificationResult::Verified => HelloOutcome::Verified,
        UserConsentVerificationResult::DeviceNotPresent => HelloOutcome::DeviceNotPresent,
        UserConsentVerificationResult::NotConfiguredForUser => HelloOutcome::NotConfiguredForUser,
        UserConsentVerificationResult::DisabledByPolicy => HelloOutcome::DisabledByPolicy,
        UserConsentVerificationResult::DeviceBusy => HelloOutcome::DeviceBusy,
        UserConsentVerificationResult::RetriesExhausted => HelloOutcome::RetriesExhausted,
        UserConsentVerificationResult::Canceled => HelloOutcome::Canceled,
        _ => HelloOutcome::Unknown,
    })
}

/// 非 Windows 平台占位：恒为不可用
#[cfg(not(windows))]
pub fn availability() -> HelloAvailability {
    HelloAvailability::DeviceNotPresent
}

#[cfg(not(windows))]
pub fn request_verification(_message: &str) -> Result<HelloOutcome, String> {
    Err("当前平台不支持 Windows Hello".to_string())
}
