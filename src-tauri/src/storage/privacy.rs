// 私密领域会话门禁：惰性过期、无后台轮询，只维护「授权到什么时候」与「最后活动时间」
use serde::{Deserialize, Serialize};

/// 受保护的私密领域
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PrivacyDomain {
    Vault,
    Mail,
}

impl PrivacyDomain {
    /// 从命令参数解析领域名
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "vault" => Ok(Self::Vault),
            "mail" => Ok(Self::Mail),
            other => Err(format!("未知的私密领域: {other}")),
        }
    }

    /// 领域键名（用于广播与前端状态对齐）
    pub fn key(self) -> &'static str {
        match self {
            Self::Vault => "vault",
            Self::Mail => "mail",
        }
    }
}

/// 允许的自动锁超时（分钟），0 表示不自动锁
pub const ALLOWED_TIMEOUT_MINUTES: &[u32] = &[0, 1, 3, 5, 10, 15];
/// 默认自动锁超时
pub const DEFAULT_TIMEOUT_MINUTES: u32 = 5;

/// 单个领域的授权状态
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainState {
    /// 授权截止时间（Unix 秒）；None 表示未授权
    pub unlocked_until: Option<i64>,
    /// 自动锁超时（分钟），0 表示不自动锁
    pub timeout_minutes: u32,
    /// 最后一次活动时间（Unix 秒）
    pub last_activity: i64,
}

impl DomainState {
    fn new(timeout_minutes: u32) -> Self {
        Self {
            unlocked_until: None,
            timeout_minutes,
            last_activity: 0,
        }
    }

    /// 惰性判定：授权是否仍有效（不做任何轮询）
    pub fn is_unlocked(&self, now: i64) -> bool {
        match self.unlocked_until {
            Some(until) => now < until,
            None => false,
        }
    }

    fn unlock(&mut self, now: i64) {
        self.last_activity = now;
        self.unlocked_until = if self.timeout_minutes == 0 {
            Some(i64::MAX)
        } else {
            Some(now + i64::from(self.timeout_minutes) * 60)
        };
    }

    fn touch(&mut self, now: i64) {
        if self.is_unlocked(now) && self.timeout_minutes > 0 {
            self.last_activity = now;
            self.unlocked_until = Some(now + i64::from(self.timeout_minutes) * 60);
        }
    }

    fn lock(&mut self) {
        self.unlocked_until = None;
    }

    fn set_timeout(&mut self, minutes: u32, now: i64) {
        self.timeout_minutes = minutes;
        // 修改超时立即按新值重算，避免旧的 unlocked_until 继续放行
        if self.is_unlocked(now) {
            self.unlock(now);
        }
    }
}

/// 私密门禁总状态
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacySnapshot {
    pub vault: DomainState,
    pub mail: DomainState,
}

#[derive(Debug, Clone)]
pub struct PrivacyState {
    vault: DomainState,
    mail: DomainState,
}

impl Default for PrivacyState {
    fn default() -> Self {
        Self::new(DEFAULT_TIMEOUT_MINUTES)
    }
}

impl PrivacyState {
    /// 全领域统一默认超时
    pub fn new(timeout_minutes: u32) -> Self {
        let minutes = normalize_timeout(timeout_minutes);
        Self {
            vault: DomainState::new(minutes),
            mail: DomainState::new(minutes),
        }
    }

    fn domain(&self, domain: PrivacyDomain) -> &DomainState {
        match domain {
            PrivacyDomain::Vault => &self.vault,
            PrivacyDomain::Mail => &self.mail,
        }
    }

    fn domain_mut(&mut self, domain: PrivacyDomain) -> &mut DomainState {
        match domain {
            PrivacyDomain::Vault => &mut self.vault,
            PrivacyDomain::Mail => &mut self.mail,
        }
    }

    /// 当前快照（含惰性过期后的真实锁定态）
    pub fn snapshot(&self, now: i64) -> PrivacySnapshot {
        PrivacySnapshot {
            vault: self.vault.clone(),
            mail: self.mail.clone(),
        }
        .with_expired(now)
    }

    /// 领域是否已锁（惰性过期：授权到期即视为锁定）
    pub fn is_locked(&self, domain: PrivacyDomain, now: i64) -> bool {
        !self.domain(domain).is_unlocked(now)
    }

    /// 解锁某个领域（指纹/Hello 或主密码验证通过后调用）
    pub fn unlock(&mut self, domain: PrivacyDomain, now: i64) {
        self.domain_mut(domain).unlock(now);
    }

    /// 记录活动并顺延授权
    pub fn touch(&mut self, domain: PrivacyDomain, now: i64) {
        self.domain_mut(domain).touch(now);
    }

    /// 立即锁定
    pub fn lock(&mut self, domain: PrivacyDomain) {
        self.domain_mut(domain).lock();
    }

    /// 锁定全部领域
    pub fn lock_all(&mut self) {
        self.vault.lock();
        self.mail.lock();
    }

    /// 设置超时（非法值会归一为默认值）
    pub fn set_timeout(&mut self, domain: PrivacyDomain, minutes: u32, now: i64) -> u32 {
        let normalized = normalize_timeout(minutes);
        self.domain_mut(domain).set_timeout(normalized, now);
        normalized
    }

    /// 应用全局默认超时（启动时按设置初始化两个领域）
    pub fn set_base_timeout(&mut self, minutes: u32) {
        let normalized = normalize_timeout(minutes);
        self.vault.timeout_minutes = normalized;
        self.mail.timeout_minutes = normalized;
    }

    /// 读取超时
    pub fn timeout(&self, domain: PrivacyDomain) -> u32 {
        self.domain(domain).timeout_minutes
    }
}

impl PrivacySnapshot {
    /// 把已过期的授权标记成锁定态再返回，前端无需自行计时
    fn with_expired(mut self, now: i64) -> Self {
        for state in [&mut self.vault, &mut self.mail] {
            if !state.is_unlocked(now) {
                state.unlocked_until = None;
            }
        }
        self
    }
}

/// 超时归一：只接受白名单值，其余回退默认
pub fn normalize_timeout(minutes: u32) -> u32 {
    if ALLOWED_TIMEOUT_MINUTES.contains(&minutes) {
        minutes
    } else {
        DEFAULT_TIMEOUT_MINUTES
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starts_locked_and_unlocks_with_timeout() {
        let mut state = PrivacyState::new(5);
        assert!(state.is_locked(PrivacyDomain::Vault, 1_000));
        assert!(state.is_locked(PrivacyDomain::Mail, 1_000));

        state.unlock(PrivacyDomain::Vault, 1_000);
        assert!(!state.is_locked(PrivacyDomain::Vault, 1_000));
        assert!(
            state.is_locked(PrivacyDomain::Mail, 1_000),
            "领域之间必须隔离"
        );

        // 5 分钟后惰性过期
        assert!(!state.is_locked(PrivacyDomain::Vault, 1_000 + 299));
        assert!(state.is_locked(PrivacyDomain::Vault, 1_000 + 300));
    }

    #[test]
    fn touch_extends_and_lock_closes() {
        let mut state = PrivacyState::new(5);
        state.unlock(PrivacyDomain::Mail, 100);
        state.touch(PrivacyDomain::Mail, 250);
        assert!(!state.is_locked(PrivacyDomain::Mail, 250 + 299));
        assert!(state.is_locked(PrivacyDomain::Mail, 250 + 300));

        state.unlock(PrivacyDomain::Mail, 1_000);
        state.lock(PrivacyDomain::Mail);
        assert!(state.is_locked(PrivacyDomain::Mail, 1_000));

        state.unlock(PrivacyDomain::Vault, 1_000);
        state.lock_all();
        assert!(state.is_locked(PrivacyDomain::Vault, 1_000));
    }

    #[test]
    fn zero_timeout_never_auto_locks() {
        let mut state = PrivacyState::new(0);
        state.unlock(PrivacyDomain::Vault, 10);
        assert!(!state.is_locked(PrivacyDomain::Vault, i64::MAX - 1));
    }

    #[test]
    fn invalid_timeout_falls_back_to_default() {
        assert_eq!(normalize_timeout(2), DEFAULT_TIMEOUT_MINUTES);
        assert_eq!(normalize_timeout(7), DEFAULT_TIMEOUT_MINUTES);
        assert_eq!(normalize_timeout(15), 15);
        let state = PrivacyState::new(99);
        assert_eq!(state.timeout(PrivacyDomain::Vault), DEFAULT_TIMEOUT_MINUTES);
    }

    #[test]
    fn set_timeout_recomputes_deadline_for_unlocked_domain() {
        let mut state = PrivacyState::new(5);
        state.unlock(PrivacyDomain::Vault, 0);
        state.set_timeout(PrivacyDomain::Vault, 1, 0);
        assert!(!state.is_locked(PrivacyDomain::Vault, 59));
        assert!(state.is_locked(PrivacyDomain::Vault, 60));
    }

    #[test]
    fn snapshot_does_not_leak_expired_deadlines() {
        let mut state = PrivacyState::new(5);
        state.unlock(PrivacyDomain::Vault, 0);
        let snapshot = state.snapshot(10_000);
        assert_eq!(snapshot.vault.unlocked_until, None);
        assert_eq!(snapshot.mail.unlocked_until, None);
        assert_eq!(snapshot.vault.timeout_minutes, 5);
    }

    #[test]
    fn parses_domain_names() {
        assert_eq!(PrivacyDomain::parse("vault").unwrap(), PrivacyDomain::Vault);
        assert_eq!(PrivacyDomain::parse("mail").unwrap(), PrivacyDomain::Mail);
        assert!(PrivacyDomain::parse("notes").is_err());
        assert_eq!(PrivacyDomain::Mail.key(), "mail");
    }
}
