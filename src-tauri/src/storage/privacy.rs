// 私密领域会话门禁：动态 domain、惰性过期、无后台轮询，只维护「授权到什么时候」与「最后活动时间」
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};

/// 内置邮箱插件的统一 domain
pub const MAIL_DOMAIN: &str = "plugin:mail";
/// 内置保险箱卡片的统一 domain
pub const VAULT_DOMAIN: &str = "core:vault";

/// 允许的自动锁超时（分钟），0 表示不自动锁
pub const ALLOWED_TIMEOUT_MINUTES: &[u32] = &[0, 1, 3, 5, 10, 15];
/// 默认自动锁超时
pub const DEFAULT_TIMEOUT_MINUTES: u32 = 5;

/// 统一 domain 标识（旧 mail / vault 作为兼容别名，不作为权威 key）。
pub fn normalize_domain(value: &str) -> Result<String, String> {
    let value = value.trim();
    match value {
        "mail" => return Ok(MAIL_DOMAIN.to_string()),
        "vault" => return Ok(VAULT_DOMAIN.to_string()),
        _ => {}
    }
    let (prefix, rest) = value
        .split_once(':')
        .ok_or_else(|| format!("未知的私密领域: {value}"))?;
    if prefix != "plugin" && prefix != "core" {
        return Err(format!("未知的私密领域: {value}"));
    }
    if rest.is_empty()
        || rest.len() > 200
        || rest
            .chars()
            .any(|c| c.is_whitespace() || c == ':' || c.is_control())
    {
        return Err(format!("非法的私密领域: {value}"));
    }
    Ok(format!("{prefix}:{rest}"))
}

/// 读取 protection map 中某 domain 的开关；旧 key（mail / vault）作为 fallback。
pub fn protection_enabled(map: &HashMap<String, bool>, domain: &str) -> bool {
    let legacy = match domain {
        MAIL_DOMAIN => Some("mail"),
        VAULT_DOMAIN => Some("vault"),
        _ => None,
    };
    if let Some(value) = map.get(domain) {
        return *value;
    }
    if let Some(legacy_key) = legacy {
        if let Some(value) = map.get(legacy_key) {
            return *value;
        }
    }
    true
}

/// 将设置里的 protection map 归一为权威 domain key（prefer canonical key）。
pub fn normalize_protection_map(map: &HashMap<String, bool>) -> BTreeMap<String, bool> {
    let mut out = BTreeMap::new();
    // 第一遍：已经是权威 key 的优先
    for (key, value) in map {
        if let Ok(canonical) = normalize_domain(key) {
            if &canonical == key {
                out.insert(canonical, *value);
            }
        }
    }
    // 第二遍：旧别名 / 任意兼容写法，只在目标 key 尚不存在时补位
    for (key, value) in map {
        if let Ok(canonical) = normalize_domain(key) {
            out.entry(canonical).or_insert(*value);
        }
    }
    out
}

/// 单个领域的授权状态
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainState {
    /// 是否启用隐私锁；false 时该领域始终视为未锁定，不参与自动锁/失焦锁
    pub enabled: bool,
    /// 授权截止时间（Unix 秒）；None 表示未授权
    pub unlocked_until: Option<i64>,
    /// 自动锁超时（分钟），0 表示不自动锁
    pub timeout_minutes: u32,
    /// 最后一次活动时间（Unix 秒）
    pub last_activity: i64,
}

impl DomainState {
    fn new(timeout_minutes: u32, enabled: bool) -> Self {
        Self {
            enabled,
            unlocked_until: None,
            timeout_minutes,
            last_activity: 0,
        }
    }

    /// 惰性判定：授权是否仍有效（不做任何轮询）
    pub fn is_unlocked(&self, now: i64) -> bool {
        if !self.enabled {
            return true;
        }
        match self.unlocked_until {
            Some(until) => now < until,
            None => false,
        }
    }

    fn unlock(&mut self, now: i64) {
        if !self.enabled {
            self.unlocked_until = None;
            return;
        }
        self.last_activity = now;
        self.unlocked_until = if self.timeout_minutes == 0 {
            Some(i64::MAX)
        } else {
            Some(now + i64::from(self.timeout_minutes) * 60)
        };
    }

    fn touch(&mut self, now: i64) {
        if self.enabled && self.is_unlocked(now) && self.timeout_minutes > 0 {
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
        if self.enabled && self.is_unlocked(now) {
            self.unlock(now);
        }
    }

    /// 开启保护时立即重新锁定；关闭保护时清空授权
    fn set_enabled(&mut self, enabled: bool) {
        self.enabled = enabled;
        self.unlocked_until = None;
    }
}

/// 私密门禁快照：domain key → 授权状态（前端直接按 domain 查找）
pub type PrivacySnapshot = BTreeMap<String, DomainState>;

/// 私密门禁总状态
#[derive(Debug, Clone)]
pub struct PrivacyState {
    domains: BTreeMap<String, DomainState>,
    base_timeout: u32,
}

impl Default for PrivacyState {
    fn default() -> Self {
        Self::new(DEFAULT_TIMEOUT_MINUTES)
    }
}

impl PrivacyState {
    /// 初始化内置 domain；插件 domain 由 sync_domains 按插件清单补齐
    pub fn new(timeout_minutes: u32) -> Self {
        let minutes = normalize_timeout(timeout_minutes);
        let mut domains = BTreeMap::new();
        for key in [MAIL_DOMAIN, VAULT_DOMAIN] {
            domains.insert(key.to_string(), DomainState::new(minutes, true));
        }
        Self {
            domains,
            base_timeout: minutes,
        }
    }

    /// 按期望的 domain 列表同步：新增缺失 domain（应用 protection 开关），移除已不存在的 domain；
    /// 已存在 domain 保留当前授权状态。返回是否发生了 domain 增删。
    pub fn sync_domains(&mut self, desired: &BTreeMap<String, bool>) -> bool {
        let mut changed = false;
        let existing: Vec<String> = self.domains.keys().cloned().collect();
        for key in existing {
            if !desired.contains_key(&key) {
                self.domains.remove(&key);
                changed = true;
            }
        }
        for (key, enabled) in desired {
            if !self.domains.contains_key(key) {
                self.domains
                    .insert(key.clone(), DomainState::new(self.base_timeout, *enabled));
                changed = true;
            }
        }
        changed
    }

    /// 启动时应用设置：补齐 domain 并按配置设置 enabled（全部重新锁定）
    pub fn apply_base_protection(&mut self, desired: &BTreeMap<String, bool>) {
        self.sync_domains(desired);
        for (key, enabled) in desired {
            if let Some(state) = self.domains.get_mut(key) {
                state.enabled = *enabled;
                state.unlocked_until = None;
                state.timeout_minutes = self.base_timeout;
            }
        }
    }

    /// 当前快照（含惰性过期后的真实锁定态）
    pub fn snapshot(&self, now: i64) -> PrivacySnapshot {
        let mut snapshot = self.domains.clone();
        for state in snapshot.values_mut() {
            if !state.enabled || !state.is_unlocked(now) {
                state.unlocked_until = None;
            }
        }
        snapshot
    }

    pub fn is_registered(&self, domain: &str) -> bool {
        self.domains.contains_key(domain)
    }

    /// 领域是否已锁（惰性过期：授权到期即视为锁定；未知 domain 按锁定处理）
    pub fn is_locked(&self, domain: &str, now: i64) -> bool {
        self.domains
            .get(domain)
            .map(|state| !state.is_unlocked(now))
            .unwrap_or(true)
    }

    fn domain_mut(&mut self, domain: &str) -> Result<&mut DomainState, String> {
        self.domains
            .get_mut(domain)
            .ok_or_else(|| format!("未知的私密领域: {domain}"))
    }

    /// 解锁某个领域（指纹/Hello 或主密码验证通过后调用）
    pub fn unlock(&mut self, domain: &str, now: i64) -> Result<(), String> {
        self.domain_mut(domain)?.unlock(now);
        Ok(())
    }

    /// 记录活动并顺延授权
    pub fn touch(&mut self, domain: &str, now: i64) -> Result<(), String> {
        self.domain_mut(domain)?.touch(now);
        Ok(())
    }

    /// 立即锁定
    pub fn lock(&mut self, domain: &str) -> Result<(), String> {
        self.domain_mut(domain)?.lock();
        Ok(())
    }

    /// 锁定全部领域；返回是否实际有状态变化
    pub fn lock_all(&mut self) -> bool {
        let mut changed = false;
        for state in self.domains.values_mut() {
            if state.unlocked_until.is_some() {
                state.lock();
                changed = true;
            }
        }
        changed
    }

    /// 设置单个领域是否启用隐私锁（开启会立即锁定该领域）
    pub fn set_protection(&mut self, domain: &str, enabled: bool) -> Result<(), String> {
        self.domain_mut(domain)?.set_enabled(enabled);
        Ok(())
    }

    /// 设置全局默认超时（启动时初始化当前所有 domain 的超时字段）
    pub fn set_base_timeout(&mut self, minutes: u32) {
        let normalized = normalize_timeout(minutes);
        self.base_timeout = normalized;
        for state in self.domains.values_mut() {
            state.timeout_minutes = normalized;
        }
    }

    /// 设置超时并立即作用于当前所有 domain（等同于修改全局超时设置）
    pub fn set_timeout_all(&mut self, minutes: u32, now: i64) -> u32 {
        let normalized = normalize_timeout(minutes);
        self.base_timeout = normalized;
        for state in self.domains.values_mut() {
            state.set_timeout(normalized, now);
        }
        normalized
    }

    /// 设置单个领域超时（主要供单测与兼容命令使用）
    pub fn set_timeout(&mut self, domain: &str, minutes: u32, now: i64) -> Result<u32, String> {
        let normalized = normalize_timeout(minutes);
        self.domain_mut(domain)?.set_timeout(normalized, now);
        Ok(normalized)
    }

    /// 读取超时
    pub fn timeout(&self, domain: &str) -> u32 {
        self.domains
            .get(domain)
            .map(|state| state.timeout_minutes)
            .unwrap_or(self.base_timeout)
    }

    /// 当前全局默认超时（用于 settings 同步时判断是否需要重算）
    pub fn default_timeout(&self) -> u32 {
        self.base_timeout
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
    fn normalizes_domains_and_legacy_aliases() {
        assert_eq!(normalize_domain("mail").unwrap(), MAIL_DOMAIN);
        assert_eq!(normalize_domain("vault").unwrap(), VAULT_DOMAIN);
        assert_eq!(
            normalize_domain("plugin:demo.secret-card").unwrap(),
            "plugin:demo.secret-card"
        );
        assert_eq!(normalize_domain("core:vault").unwrap(), "core:vault");
        assert!(normalize_domain("notes").is_err());
        assert!(normalize_domain("plugin:").is_err());
        assert!(normalize_domain("plugin:a b").is_err());
    }

    #[test]
    fn protection_map_migrates_legacy_keys_and_prefers_canonical() {
        let mut raw = HashMap::new();
        raw.insert("mail".to_string(), false);
        raw.insert("vault".to_string(), false);
        let map = normalize_protection_map(&raw);
        assert_eq!(map.get(MAIL_DOMAIN), Some(&false));
        assert_eq!(map.get(VAULT_DOMAIN), Some(&false));
        assert!(!protection_enabled(&raw, MAIL_DOMAIN));
        assert!(!protection_enabled(&raw, VAULT_DOMAIN));
        assert!(protection_enabled(&HashMap::new(), MAIL_DOMAIN));

        let mut mixed = HashMap::new();
        mixed.insert("mail".to_string(), false);
        mixed.insert(MAIL_DOMAIN.to_string(), true);
        assert!(protection_enabled(&mixed, MAIL_DOMAIN));
        let normalized = normalize_protection_map(&mixed);
        assert_eq!(normalized.get(MAIL_DOMAIN), Some(&true));
    }

    #[test]
    fn default_state_contains_only_builtin_domains() {
        let state = PrivacyState::new(5);
        let snapshot = state.snapshot(0);
        assert!(snapshot.contains_key(MAIL_DOMAIN));
        assert!(snapshot.contains_key(VAULT_DOMAIN));
        assert_eq!(snapshot.len(), 2);
        assert!(state.is_locked(MAIL_DOMAIN, 0));
        assert!(state.is_locked(VAULT_DOMAIN, 0));
    }

    #[test]
    fn plugin_domain_is_independent_of_builtin_domains() {
        let mut state = PrivacyState::new(5);
        let mut desired = BTreeMap::new();
        desired.insert(MAIL_DOMAIN.to_string(), true);
        desired.insert(VAULT_DOMAIN.to_string(), true);
        desired.insert("plugin:demo.secret".to_string(), false);
        assert!(state.sync_domains(&desired));
        assert!(state.is_registered("plugin:demo.secret"));
        let snapshot = state.snapshot(0);
        assert!(snapshot.contains_key("plugin:demo.secret"));

        // 已存在 domain 保留授权状态
        state.unlock("plugin:demo.secret", 100).unwrap();
        assert!(!state.is_locked("plugin:demo.secret", 101));
        assert!(state.is_locked(MAIL_DOMAIN, 101));
        assert!(!state.sync_domains(&desired));

        // 移除插件 domain 后快照不再包含它
        desired.remove("plugin:demo.secret");
        assert!(state.sync_domains(&desired));
        assert!(!state.snapshot(101).contains_key("plugin:demo.secret"));
        assert!(state.unlock("plugin:demo.secret", 101).is_err());
    }

    #[test]
    fn sync_domains_applies_protection_to_new_domains_only() {
        let mut state = PrivacyState::new(5);
        let mut desired = BTreeMap::new();
        desired.insert(MAIL_DOMAIN.to_string(), true);
        desired.insert(VAULT_DOMAIN.to_string(), true);
        desired.insert("plugin:demo.secret".to_string(), false);
        state.sync_domains(&desired);
        assert!(!state.is_locked("plugin:demo.secret", 10));
        assert!(!state.snapshot(10)["plugin:demo.secret"].enabled);

        // 重新同步为启用：已有 domain 保留当前状态，不自动翻 enabled
        desired.insert("plugin:demo.secret".to_string(), true);
        state.sync_domains(&desired);
        assert!(!state.snapshot(10)["plugin:demo.secret"].enabled);
    }

    #[test]
    fn zero_timeout_never_auto_locks() {
        let mut state = PrivacyState::new(0);
        state.unlock(VAULT_DOMAIN, 10).unwrap();
        assert!(!state.is_locked(VAULT_DOMAIN, i64::MAX - 1));
    }

    #[test]
    fn invalid_timeout_falls_back_to_default() {
        assert_eq!(normalize_timeout(2), DEFAULT_TIMEOUT_MINUTES);
        assert_eq!(normalize_timeout(7), DEFAULT_TIMEOUT_MINUTES);
        assert_eq!(normalize_timeout(15), 15);
        let state = PrivacyState::new(99);
        assert_eq!(state.timeout(VAULT_DOMAIN), DEFAULT_TIMEOUT_MINUTES);
    }

    #[test]
    fn touch_extends_and_lock_closes() {
        let mut state = PrivacyState::new(5);
        state.unlock(MAIL_DOMAIN, 100).unwrap();
        state.touch(MAIL_DOMAIN, 250).unwrap();
        assert!(!state.is_locked(MAIL_DOMAIN, 250 + 299));
        assert!(state.is_locked(MAIL_DOMAIN, 250 + 300));

        state.unlock(MAIL_DOMAIN, 1_000).unwrap();
        state.lock(MAIL_DOMAIN).unwrap();
        assert!(state.is_locked(MAIL_DOMAIN, 1_000));

        state.unlock(VAULT_DOMAIN, 1_000).unwrap();
        assert!(state.lock_all());
        assert!(state.is_locked(VAULT_DOMAIN, 1_000));
        assert!(!state.lock_all());
    }

    #[test]
    fn set_timeout_recomputes_deadline_for_unlocked_domain() {
        let mut state = PrivacyState::new(5);
        state.unlock(VAULT_DOMAIN, 0).unwrap();
        state.set_timeout(VAULT_DOMAIN, 1, 0).unwrap();
        assert!(!state.is_locked(VAULT_DOMAIN, 59));
        assert!(state.is_locked(VAULT_DOMAIN, 60));
    }

    #[test]
    fn set_timeout_all_recomputes_every_domain() {
        let mut state = PrivacyState::new(5);
        let mut desired = BTreeMap::new();
        desired.insert(MAIL_DOMAIN.to_string(), true);
        desired.insert(VAULT_DOMAIN.to_string(), true);
        desired.insert("plugin:demo.secret".to_string(), true);
        state.sync_domains(&desired);
        state.unlock(MAIL_DOMAIN, 0).unwrap();
        state.unlock("plugin:demo.secret", 0).unwrap();
        state.set_timeout_all(1, 0);
        assert!(!state.is_locked(MAIL_DOMAIN, 59));
        assert!(state.is_locked(MAIL_DOMAIN, 60));
        assert!(state.is_locked("plugin:demo.secret", 60));
        assert_eq!(state.timeout("plugin:demo.secret"), 1);
    }

    #[test]
    fn snapshot_does_not_leak_expired_deadlines() {
        let mut state = PrivacyState::new(5);
        state.unlock(VAULT_DOMAIN, 0).unwrap();
        let snapshot = state.snapshot(10_000);
        assert_eq!(snapshot[VAULT_DOMAIN].unlocked_until, None);
        assert_eq!(snapshot[MAIL_DOMAIN].unlocked_until, None);
        assert_eq!(snapshot[VAULT_DOMAIN].timeout_minutes, 5);
    }

    #[test]
    fn disabled_domain_is_never_locked_and_reenable_locks_immediately() {
        let mut state = PrivacyState::new(5);
        state.set_protection(MAIL_DOMAIN, false).unwrap();
        assert!(!state.is_locked(MAIL_DOMAIN, 1_000));
        assert!(!state.snapshot(1_000)[MAIL_DOMAIN].enabled);
        // 禁用期间解锁/触摸不应重新产生授权期限
        state.unlock(MAIL_DOMAIN, 1_000).unwrap();
        state.touch(MAIL_DOMAIN, 1_100).unwrap();
        let snapshot = state.snapshot(1_200);
        assert_eq!(snapshot[MAIL_DOMAIN].unlocked_until, None);
        assert!(!state.is_locked(MAIL_DOMAIN, 1_200));

        // 重新开启保护立即锁定，仍然遵守超时
        state.set_protection(MAIL_DOMAIN, true).unwrap();
        assert!(state.is_locked(MAIL_DOMAIN, 1_300));
        state.unlock(MAIL_DOMAIN, 1_300).unwrap();
        assert!(!state.is_locked(MAIL_DOMAIN, 1_500));
        assert!(state.is_locked(MAIL_DOMAIN, 1_600));
        // 领域隔离：关闭邮箱不影响保险箱
        state.set_protection(MAIL_DOMAIN, false).unwrap();
        assert!(state.is_locked(VAULT_DOMAIN, 1_600));
        assert!(state.set_protection("plugin:missing", false).is_err());
    }
}
