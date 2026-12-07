// 地址簿同步：AD 的 LDAP（389 明文）simple bind + 分页搜索 + uSNChanged 增量。
//
// 只读取「有邮箱且未禁用」的账号，字段映射到 ContactRow 所需的扁平结构；
// 分页使用 RFC 2696 Paged Results（AD 单页上限 1000，这里取 500）。
// 连接走明文 389：企业内网可接受，界面会显式提示风险；不启用 TLS 特性以免引入 OpenSSL。

use ldap3::controls::Control;
use ldap3::controls::PagedResults;
use ldap3::controls::RawControl;
use ldap3::LdapConnAsync;
use ldap3::LdapConnSettings;
use ldap3::Scope;
use ldap3::SearchEntry;
use std::collections::HashMap;
use std::time::Duration;

/// 单页条数（AD 默认上限 1000）
const PAGE_SIZE: i32 = 500;
/// 分页控件 OID
const PAGED_RESULTS_OID: &str = "1.2.840.113556.1.4.319";
/// 防御异常分页的最大条数
const MAX_CONTACTS: usize = 20_000;
/// 需要读取的属性
const CONTACT_ATTRS: [&str; 8] = [
    "displayName",
    "mail",
    "department",
    "title",
    "telephoneNumber",
    "mobile",
    "physicalDeliveryOfficeName",
    "uSNChanged",
];

/// LDAP 连接参数（全部为非敏感公开信息）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LdapTarget {
    /// 主机
    pub host: String,
    /// 端口（389 明文）
    pub port: u16,
    /// 搜索基准 DN
    pub base_dn: String,
}

/// 从 AD 读取到的联系人（尚未落库）
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LdapContact {
    /// 邮箱
    pub email: String,
    /// 显示名
    pub display_name: String,
    /// 部门
    pub department: String,
    /// 职务
    pub title: String,
    /// 座机
    pub phone: String,
    /// 手机
    pub mobile: String,
    /// 办公地点
    pub office: String,
    /// AD 的 `uSNChanged`，用于增量同步
    pub usn: Option<i64>,
}

/// 构造 LDAP 过滤器：只取有邮箱且未被禁用的用户
///
/// `userAccountControl:1.2.840.113556.1.4.803:=2` 是 AD 的「账号已禁用」位掩码匹配。
pub fn build_filter(since_usn: Option<i64>) -> String {
    let base = "(&(objectClass=user)(mail=*)(!(userAccountControl:1.2.840.113556.1.4.803:=2))";
    match since_usn.filter(|usn| *usn > 0) {
        Some(usn) => format!("{base}(uSNChanged>={usn}))"),
        None => format!("{base})"),
    }
}

/// 连接 AD 并拉取联系人（`since_usn` 为空表示全量）
pub async fn fetch_contacts(
    target: &LdapTarget,
    bind_name: &str,
    password: &str,
    since_usn: Option<i64>,
) -> Result<Vec<LdapContact>, String> {
    let ldap = connect(target, bind_name, password).await?;
    let filter = build_filter(since_usn);
    let mut contacts = Vec::new();
    let mut cookie: Vec<u8> = Vec::new();

    loop {
        // Ldap 句柄是 Clone 的：每页新建一个带分页控件的句柄，避免控件累积
        let mut page = ldap.clone();
        page.with_controls(vec![RawControl::from(PagedResults {
            size: PAGE_SIZE,
            cookie: cookie.clone(),
        })]);
        let (entries, result) = page
            .search(
                &target.base_dn,
                Scope::Subtree,
                &filter,
                CONTACT_ATTRS.to_vec(),
            )
            .await
            .map_err(|err| format!("LDAP 搜索失败：{err}"))?
            .success()
            .map_err(|err| format!("LDAP 搜索被服务器拒绝：{err}"))?;

        for entry in entries {
            let attrs = SearchEntry::construct(entry).attrs;
            if let Some(contact) = contact_from_attrs(&attrs) {
                contacts.push(contact);
            }
        }

        cookie = paged_cookie(&result.ctrls);
        if cookie.is_empty() || contacts.len() >= MAX_CONTACTS {
            break;
        }
    }

    Ok(contacts)
}

/// 诊断 LDAP：绑定成功后做一次极小搜索，确认基准 DN 与权限可用
pub async fn test_connection(
    target: &LdapTarget,
    bind_name: &str,
    password: &str,
) -> Result<String, String> {
    let mut ldap = connect(target, bind_name, password).await?;
    let (entries, _result) = ldap
        .search(
            &target.base_dn,
            Scope::Subtree,
            "(objectClass=user)",
            vec!["mail"],
        )
        .await
        .map_err(|err| format!("LDAP 搜索失败：{err}"))?
        .success()
        .map_err(|err| format!("LDAP 搜索被服务器拒绝：{err}"))?;
    Ok(format!(
        "LDAP 绑定成功，基准 DN 下可读取 {} 个用户条目",
        entries.len()
    ))
}

/// 建立连接并 simple bind
async fn connect(
    target: &LdapTarget,
    bind_name: &str,
    password: &str,
) -> Result<ldap3::Ldap, String> {
    let url = format!("ldap://{}:{}", target.host, target.port);
    let settings = LdapConnSettings::new().set_conn_timeout(Duration::from_secs(10));
    let (conn, mut ldap) = LdapConnAsync::with_settings(settings, &url)
        .await
        .map_err(|err| format!("连接 LDAP 服务器失败：{err}"))?;
    ldap3::drive!(conn);
    let bind = ldap
        .simple_bind(bind_name, password)
        .await
        .map_err(|err| format!("LDAP 绑定请求失败：{err}"))?;
    bind.success()
        .map_err(|err| format!("LDAP 绑定被拒绝（请检查绑定账号与密码）：{err}"))?;
    Ok(ldap)
}

/// 从响应控件里取下一页 cookie
fn paged_cookie(controls: &[Control]) -> Vec<u8> {
    for control in controls {
        let Control(_, raw) = control;
        if raw.ctype == PAGED_RESULTS_OID {
            let page = raw.parse::<PagedResults>();
            return page.cookie;
        }
    }
    Vec::new()
}

/// 把 LDAP 属性映射为联系人；没有邮箱的条目直接丢弃
fn contact_from_attrs(attrs: &HashMap<String, Vec<String>>) -> Option<LdapContact> {
    let email = attr_value(attrs, "mail")?;
    if !email.contains('@') {
        return None;
    }
    let display_name = attr_value(attrs, "displayName").unwrap_or_else(|| email.clone());
    Some(LdapContact {
        email,
        display_name,
        department: attr_value(attrs, "department").unwrap_or_default(),
        title: attr_value(attrs, "title").unwrap_or_default(),
        phone: attr_value(attrs, "telephoneNumber").unwrap_or_default(),
        mobile: attr_value(attrs, "mobile").unwrap_or_default(),
        office: attr_value(attrs, "physicalDeliveryOfficeName").unwrap_or_default(),
        usn: attr_value(attrs, "uSNChanged").and_then(|value| value.parse().ok()),
    })
}

/// 大小写不敏感地取第一个非空属性值
fn attr_value(attrs: &HashMap<String, Vec<String>>, key: &str) -> Option<String> {
    attrs
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(key))
        .and_then(|(_, values)| {
            values
                .iter()
                .find(|value| !value.trim().is_empty())
                .map(|value| value.trim().to_string())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_excludes_disabled_and_requires_mail() {
        let full = build_filter(None);
        assert!(full.contains("mail=*"));
        assert!(full.contains("userAccountControl:1.2.840.113556.1.4.803:=2"));
        assert!(!full.contains("uSNChanged"));

        let incremental = build_filter(Some(1234));
        assert!(incremental.contains("uSNChanged>=1234"));
        // 非法 uSN 退化为全量
        assert!(!build_filter(Some(0)).contains("uSNChanged"));
        assert!(!build_filter(Some(-5)).contains("uSNChanged"));
    }

    #[test]
    fn attrs_map_to_contact_fields_case_insensitively() {
        let mut attrs: HashMap<String, Vec<String>> = HashMap::new();
        attrs.insert("displayName".to_string(), vec!["张三".to_string()]);
        attrs.insert("MAIL".to_string(), vec!["zhang@example.com".to_string()]);
        attrs.insert("department".to_string(), vec!["研发部".to_string()]);
        attrs.insert("title".to_string(), vec!["工程师".to_string()]);
        attrs.insert("telephoneNumber".to_string(), vec!["010-1234".to_string()]);
        attrs.insert("mobile".to_string(), vec!["13800000000".to_string()]);
        attrs.insert(
            "physicalDeliveryOfficeName".to_string(),
            vec!["A 座 3 层".to_string()],
        );
        attrs.insert("uSNChanged".to_string(), vec!["4321".to_string()]);

        let contact = contact_from_attrs(&attrs).unwrap();
        assert_eq!(contact.email, "zhang@example.com");
        assert_eq!(contact.display_name, "张三");
        assert_eq!(contact.department, "研发部");
        assert_eq!(contact.title, "工程师");
        assert_eq!(contact.phone, "010-1234");
        assert_eq!(contact.mobile, "13800000000");
        assert_eq!(contact.office, "A 座 3 层");
        assert_eq!(contact.usn, Some(4321));
    }

    #[test]
    fn entries_without_valid_mail_are_skipped() {
        let mut attrs: HashMap<String, Vec<String>> = HashMap::new();
        attrs.insert("displayName".to_string(), vec!["无邮箱".to_string()]);
        assert!(contact_from_attrs(&attrs).is_none());

        attrs.insert("mail".to_string(), vec!["not-an-email".to_string()]);
        assert!(contact_from_attrs(&attrs).is_none());
    }

    #[test]
    fn display_name_falls_back_to_email() {
        let mut attrs: HashMap<String, Vec<String>> = HashMap::new();
        attrs.insert("mail".to_string(), vec!["a@example.com".to_string()]);
        let contact = contact_from_attrs(&attrs).unwrap();
        assert_eq!(contact.display_name, "a@example.com");
        assert!(contact.usn.is_none());
    }
}
