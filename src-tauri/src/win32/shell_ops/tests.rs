use super::*;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;

#[test]
fn parses_quick_command_shell_values() {
    assert_eq!(
        QuickCommandShell::parse(None),
        QuickCommandShell::PowerShell
    );
    assert_eq!(
        QuickCommandShell::parse(Some("")),
        QuickCommandShell::PowerShell
    );
    assert_eq!(
        QuickCommandShell::parse(Some("powershell")),
        QuickCommandShell::PowerShell
    );
    assert_eq!(
        QuickCommandShell::parse(Some("PWSH")),
        QuickCommandShell::Pwsh
    );
    assert_eq!(
        QuickCommandShell::parse(Some(" cmd ")),
        QuickCommandShell::Cmd
    );
    assert_eq!(
        QuickCommandShell::parse(Some("bash")),
        QuickCommandShell::PowerShell
    );
}

#[test]
fn powershell_encoded_command_keeps_semicolons_inside_script() {
    let command =
        r#"cd "D:\file_save\workspace\github\tool-dock"; .\scripts\build_local.ps1 -CleanRelease"#;
    let encoded = encode_powershell_command(command);
    assert!(!encoded.contains(';'));

    let bytes = BASE64_STANDARD.decode(encoded.as_bytes()).unwrap();
    let units: Vec<u16> = bytes
        .chunks(2)
        .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
        .collect();
    assert_eq!(String::from_utf16(&units).unwrap(), command);

    let args = QuickCommandShell::PowerShell.interactive_args(command);
    assert!(args.iter().all(|arg| !arg.contains(';')));
    assert!(args.contains(&"-EncodedCommand".to_string()));
    assert_eq!(args.last().unwrap(), &encoded);
}

#[test]
fn tracks_and_clears_desktop_icon_hidden_dirty_flag() {
    let dir = std::env::temp_dir().join("tooldock_icon_flag_test");
    std::fs::remove_dir_all(&dir).ok();
    std::fs::create_dir_all(&dir).unwrap();
    let flag_file = dir.join("desktop_icons_hidden.flag");

    mark_icons_hidden_flag(&flag_file, true).unwrap();
    assert!(flag_file.exists());
    mark_icons_hidden_flag(&flag_file, false).unwrap();
    assert!(!flag_file.exists());
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn restores_desktop_icons_only_when_dirty_flag_exists() {
    let dir = std::env::temp_dir().join("tooldock_icon_restore_test");
    std::fs::remove_dir_all(&dir).ok();
    std::fs::create_dir_all(&dir).unwrap();
    let flag_file = dir.join("desktop_icons_hidden.flag");

    let called = AtomicBool::new(false);
    let restored = restore_desktop_icons_if_dirty_with(&flag_file, || {
        called.store(true, Ordering::SeqCst);
        Ok(())
    })
    .unwrap();
    assert!(!restored);
    assert!(!called.load(Ordering::SeqCst));
    assert!(!restore_desktop_icons_if_dirty(&flag_file).unwrap());

    mark_icons_hidden_flag(&flag_file, true).unwrap();
    let restored_dirty = restore_desktop_icons_if_dirty_with(&flag_file, || {
        called.store(true, Ordering::SeqCst);
        Ok(())
    })
    .unwrap();
    assert!(restored_dirty);
    assert!(called.load(Ordering::SeqCst));
    assert!(!flag_file.exists());
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn extracts_html_title_and_decodes_entities() {
    let html =
        "<html><head><titlebar>Ignore</titlebar><TITLE lang=\"en\">  Tool &amp; Dock\n  Docs &#39;v1&#39; </Title></head></html>";
    assert_eq!(
        extract_html_title(html),
        Some("Tool & Dock Docs 'v1'".to_string())
    );
    assert_eq!(extract_html_title("<titlebar>Not a title</titlebar>"), None);
    assert_eq!(
        extract_html_title("<html><body>No title</body></html>"),
        None
    );
    assert_eq!(extract_html_title("<title>   </title>"), None);
}

#[test]
fn validates_http_and_https_urls_only() {
    assert!(validate_http_url("https://example.com").is_ok());
    assert!(validate_http_url("https://example.com/docs").is_ok());
    assert!(validate_http_url("https://example.com/a.ps1").is_ok());
    assert!(validate_http_url("https://example.com/path?a=1").is_ok());
    assert!(validate_http_url("http://localhost:1420").is_ok());
    assert!(validate_http_url("HTTP://127.0.0.1:8080").is_ok());
    assert!(validate_http_url("javascript:alert(1)").is_err());
    assert!(validate_http_url("file:///C:/a.exe").is_err());
    assert!(validate_http_url("file:///C:/Windows/win.ini").is_err());
    assert!(validate_http_url("ftp://example.com").is_err());
    assert!(validate_http_url("").is_err());
    assert!(validate_http_url("https://").is_err());
}

#[test]
fn open_http_url_rejects_disallowed_schemes_before_shell_open() {
    assert!(open_http_url("javascript:alert(1)").is_err());
    assert!(open_http_url("file:///C:/a.exe").is_err());
    assert!(open_http_url("ftp://example.com/file").is_err());
    assert!(open_http_url("").is_err());
    assert!(open_http_url("https://").is_err());
}

#[test]
fn parses_command_args_with_quotes() {
    let parsed =
        split_command_args(r#"--config "C:\My Tools\cfg.json" 'hello world' --silent"#).unwrap();
    assert_eq!(
        parsed,
        vec![
            "--config",
            r"C:\My Tools\cfg.json",
            "hello world",
            "--silent"
        ]
    );
    let trailing_slash = split_command_args(r#"--dir "C:\My Folder\" --out "D:\Out\""#).unwrap();
    assert_eq!(
        trailing_slash,
        vec!["--dir", r"C:\My Folder\", "--out", r"D:\Out\"]
    );
    let escaped_inner = split_command_args(r#"--msg "hello \"world\"""#).unwrap();
    assert_eq!(escaped_inner, vec!["--msg", r#"hello "world""#]);
    assert!(split_command_args(r#"--broken "unclosed"#).is_err());
}

#[test]
fn scans_desktop_shortcuts_and_skips_desktop_ini() {
    let dir = std::env::temp_dir().join("tooldock_shortcuts_test");
    std::fs::remove_dir_all(&dir).ok();
    let user_dir = dir.join("user");
    let public_dir = dir.join("public");
    std::fs::create_dir_all(user_dir.join("Projects")).unwrap();
    std::fs::create_dir_all(&public_dir).unwrap();

    std::fs::write(user_dir.join("desktop.ini"), "[.ShellClassInfo]").unwrap();
    std::fs::write(user_dir.join("GitHub.url"), "[InternetShortcut]").unwrap();
    std::fs::write(user_dir.join("notes.txt"), "hello").unwrap();
    std::fs::write(public_dir.join("VS Code.lnk"), "lnk").unwrap();

    let items = scan_desktop_shortcuts_in_dirs(Some(&user_dir), Some(&public_dir));
    assert_eq!(items.len(), 4);
    assert!(!items
        .iter()
        .any(|i| i.name.eq_ignore_ascii_case("desktop.ini")));

    let vscode = items.iter().find(|i| i.name == "VS Code").unwrap();
    assert_eq!(vscode.kind, "app");
    assert_eq!(vscode.scope, "public");

    let github = items.iter().find(|i| i.name == "GitHub").unwrap();
    assert_eq!(github.kind, "url");

    let folder = items.iter().find(|i| i.name == "Projects").unwrap();
    assert_eq!(folder.kind, "folder");
    assert!(folder.modified_at_ms.is_some());
    assert_eq!(folder.size_bytes, None);

    let txt = items.iter().find(|i| i.name == "notes.txt").unwrap();
    assert_eq!(txt.kind, "file");
    assert!(txt.modified_at_ms.is_some());
    assert_eq!(txt.size_bytes, Some(5));

    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn creates_desktop_folders_files_and_valid_zip_with_auto_numbering() {
    let dir = std::env::temp_dir().join(format!(
        "deck_pane_create_desktop_test_{}",
        std::process::id()
    ));
    std::fs::remove_dir_all(&dir).ok();
    std::fs::create_dir_all(&dir).unwrap();

    let templates = list_desktop_new_templates();
    assert!(templates.iter().any(|t| t.id == "folder" && t.is_dir));
    assert!(templates
        .iter()
        .any(|t| t.id == "txt" && t.extension == ".txt"));
    assert!(templates
        .iter()
        .any(|t| t.id == "zip" && t.extension == ".zip"));

    // 1. 默认一键新建文件夹，连续两次自动防重名：新建文件夹 -> 新建文件夹 (2)
    let f1 = create_desktop_item_in_dir(&dir, "folder", None).unwrap();
    let f2 = create_desktop_item_in_dir(&dir, "folder", None).unwrap();
    assert_eq!(f1.name, "新建文件夹");
    assert_eq!(f2.name, "新建文件夹 (2)");
    assert!(Path::new(&f1.path).is_dir());
    assert!(Path::new(&f2.path).is_dir());

    // 2. 默认一键新建文本文档 + 压缩包（验证 ZIP 文件包含合法 22 字节 EOCD 头）
    let t1 = create_desktop_item_in_dir(&dir, "txt", None).unwrap();
    let t2 = create_desktop_item_in_dir(&dir, "txt", None).unwrap();
    assert_eq!(t1.name, "新建文本文档.txt");
    assert_eq!(t2.name, "新建文本文档 (2).txt");

    let z1 = create_desktop_item_in_dir(&dir, "zip", None).unwrap();
    assert_eq!(z1.name, "新建压缩文件夹.zip");
    assert_eq!(std::fs::read(&z1.path).unwrap(), EMPTY_ZIP_ARCHIVE_BYTES);

    // 3. 显式命名：自动补全模板扩展名；同名冲突时明确报错不覆盖
    let named_md = create_desktop_item_in_dir(&dir, "md", Some("会议纪要")).unwrap();
    assert_eq!(named_md.name, "会议纪要.md");
    assert!(create_desktop_item_in_dir(&dir, "md", Some("会议纪要")).is_err());

    // 4. 自定义任意扩展名文件 & 非法文件名校验拦截
    let custom = create_desktop_item_in_dir(&dir, "custom", Some("config.json")).unwrap();
    assert_eq!(custom.name, "config.json");
    assert!(create_desktop_item_in_dir(&dir, "custom", Some("../escape.txt")).is_err());
    assert!(create_desktop_item_in_dir(&dir, "custom", Some("CON.txt")).is_err());

    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn copies_dropped_files_and_folders_to_desktop_safely_with_dedup_and_guards() {
    let base = std::env::temp_dir().join(format!(
        "deck_pane_copy_to_desktop_test_{}",
        std::process::id()
    ));
    std::fs::remove_dir_all(&base).ok();
    let desktop = base.join("desktop");
    let external = base.join("external");
    std::fs::create_dir_all(&desktop).unwrap();
    std::fs::create_dir_all(external.join("资料夹").join("子目录")).unwrap();

    let ext_file = external.join("方案.txt");
    std::fs::write(&ext_file, "hello copy").unwrap();
    std::fs::write(external.join("资料夹").join("子目录").join("a.md"), "# doc").unwrap();
    let existing_on_desktop = desktop.join("方案.txt");
    std::fs::write(&existing_on_desktop, "already on desktop").unwrap();

    let res = copy_items_to_dir(
        &desktop,
        &[
            ext_file.to_string_lossy().into_owned(),
            external.join("资料夹").to_string_lossy().into_owned(),
            existing_on_desktop.to_string_lossy().into_owned(),
            base.to_string_lossy().into_owned(),
        ],
    )
    .unwrap();

    // 1. 外部同名文件自动防重名复制，原桌面文件保持完整不被覆盖
    assert_eq!(res.copied.len(), 2);
    let copied_file = res.copied.iter().find(|c| !c.is_dir).unwrap();
    assert_eq!(copied_file.name, "方案 (2).txt");
    assert_eq!(
        std::fs::read_to_string(&copied_file.path).unwrap(),
        "hello copy"
    );
    assert_eq!(
        std::fs::read_to_string(&existing_on_desktop).unwrap(),
        "already on desktop"
    );

    // 2. 外部目录递归复制成功
    let copied_dir = res.copied.iter().find(|c| c.is_dir).unwrap();
    assert_eq!(copied_dir.name, "资料夹");
    assert_eq!(
        std::fs::read_to_string(Path::new(&copied_dir.path).join("子目录").join("a.md")).unwrap(),
        "# doc"
    );

    // 3. 已在桌面目录顶层的项目被跳过（防止自拖回卡片重复复制）
    assert_eq!(res.skipped.len(), 1);
    // 4. 包含桌面目录的父级路径被拒绝（防止递归死循环）
    assert_eq!(res.failed.len(), 1);

    std::fs::remove_dir_all(&base).ok();
}

#[test]
fn truncates_quick_command_output_to_last_20_lines() {
    let lines: Vec<String> = (1..=30).map(|i| format!("line-{i}")).collect();
    let joined = lines.join("\n");
    let truncated = truncate_last_lines(&joined, 20);
    let out_lines: Vec<&str> = truncated.lines().collect();
    assert_eq!(out_lines.len(), 20);
    assert_eq!(out_lines[0], "line-11");
    assert_eq!(out_lines[19], "line-30");
}

#[test]
fn routes_lnk_url_and_docs_to_shell_open_and_executables_to_command() {
    assert!(should_use_shell_open(
        r"C:\Users\Demo\Desktop\VS Code.lnk",
        None,
        false
    ));
    assert!(should_use_shell_open(
        r"C:\Users\Demo\Desktop\GitHub.URL",
        None,
        false
    ));
    assert!(should_use_shell_open(
        r"C:\Docs\manual.pdf",
        Some("   "),
        false
    ));
    assert!(should_use_shell_open(r"C:\Docs\notes.txt", None, false));

    assert!(should_use_shell_open(
        r"shell:::{645FF040-5081-101B-9F08-00AA002F954E}",
        None,
        false
    ));
    assert!(should_use_shell_open(
        r"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}",
        None,
        false
    ));
    assert_eq!(
        extract_shell_clsid(r"shell:::{645ff040-5081-101b-9f08-00aa002f954e}").as_deref(),
        Some(RECYCLE_BIN_CLSID)
    );
    assert!(extract_shell_clsid(r"shell:::not-a-guid").is_none());
    assert!(
        extract_shell_clsid(r"shell:::{645FF040-5081-101B-9F08-00AA002F954E} & calc").is_none()
    );
    // 格式合法但不在桌面系统应用白名单内的 CLSID 应被拒绝（如上帝模式）
    assert!(extract_shell_clsid(r"shell:::{ED7BA470-8E54-465E-825C-99712043E01C}").is_none());

    assert!(!should_use_shell_open(r"C:\Tools\tool.exe", None, false));
    assert!(!should_use_shell_open(
        r"C:\Tools\tool.exe",
        Some("--help"),
        false
    ));
    assert!(!should_use_shell_open(r"C:\Tools\tool.exe", None, true));
    assert!(!should_use_shell_open(r"C:\Scripts\run.bat", None, false));
    assert!(!should_use_shell_open(r"C:\Scripts\run.cmd", None, false));
    assert!(!should_use_shell_open(r"C:\Scripts\run.com", None, false));
    assert!(!should_use_shell_open(r"C:\Scripts\run.ps1", None, false));
    assert!(!should_use_shell_open(r"C:\Docs\notes.txt", None, true));
    assert!(!should_use_shell_open(
        r"C:\Docs\notes.txt",
        Some("--arg"),
        false
    ));
}

#[test]
fn encodes_valid_rgba_png_signature_and_dimensions() {
    let rgba = vec![
        10, 20, 30, 255, // (0,0)
        40, 50, 60, 128, // (1,0)
        70, 80, 90, 255, // (0,1)
        100, 110, 120, 0, // (1,1)
    ];
    let png = encode_rgba_png(2, 2, &rgba);
    assert!(png.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]));
    assert!(png.windows(4).any(|w| w == b"IHDR"));
    assert!(png.windows(4).any(|w| w == b"IDAT"));
    assert!(png.windows(4).any(|w| w == b"IEND"));
    assert_eq!(&png[16..20], &2u32.to_be_bytes());
    assert_eq!(&png[20..24], &2u32.to_be_bytes());
    assert!(encode_rgba_png(0, 2, &rgba).is_empty());
}

/// 建一个只属于本次测试的临时目录
fn unique_temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "deck-pane-icon-{}-{}-{}",
        tag,
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    std::fs::create_dir_all(&dir).expect("创建临时目录");
    dir
}

#[test]
fn icon_cache_file_name_is_stable_hex_png() {
    let dir = unique_temp_dir("hash");
    let target = dir.join("demo.lnk");
    std::fs::write(&target, b"payload").expect("写入测试文件");

    let first = icon_cache_file_name(&target);
    let second = icon_cache_file_name(&target);
    assert_eq!(first, second, "同一份文件必须得到稳定缓存名");

    let stem = first.strip_suffix(".png").expect("缓存名必须以 .png 结尾");
    assert_eq!(stem.len(), 32, "缓存名应取 SHA-256 前 32 位 hex");
    assert!(
        stem.bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)),
        "缓存名只能是十六进制小写字符: {stem}"
    );

    // 内容一变（大小与 mtime 都变）就应换名，避免读到过期图标
    std::fs::write(&target, b"payload-changed-longer").expect("改写测试文件");
    let changed = icon_cache_file_name(&target);
    assert_ne!(first, changed, "文件内容变化后缓存名必须变化");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn rejects_unsafe_icon_request_names() {
    let valid = format!("{}.png", "a1b2c3d4e5f60718");
    assert_eq!(
        sanitize_icon_request_path(&valid).as_deref(),
        Some(valid.as_str()),
        "合法 hex 文件名应放行"
    );
    assert_eq!(
        sanitize_icon_request_path(&format!("/{valid}")).as_deref(),
        Some(valid.as_str()),
        "允许一个前导斜杠（tdicon://localhost/<name>）"
    );

    for bad in [
        "../secrets.png",
        "..\\secrets.png",
        "/a1b2c3d4e5f60718.png/../../x.png",
        "a1b2c3d4e5f60718.png.exe",
        "a1b2c3d4e5f6071.png",  // 只有 15 位
        "A1B2C3D4E5F60718.png", // 大写 hex
        "zzzzzzzzzzzzzzzz.png", // 非 hex
        "",
    ] {
        assert!(
            sanitize_icon_request_path(bad).is_none(),
            "应拒绝非法图标请求: {bad:?}"
        );
    }
}

#[test]
fn prunes_oldest_icon_cache_files_beyond_limit() {
    let dir = unique_temp_dir("prune");
    let mut written = Vec::new();
    for index in 0..5u8 {
        let path = dir.join(format!("{index:032x}.png"));
        std::fs::write(&path, [index]).expect("写入缓存文件");
        written.push(path);
        // 保证 mtime 严格递增，让淘汰顺序可预测
        std::thread::sleep(std::time::Duration::from_millis(12));
    }

    prune_icon_cache(&dir, 3);

    let remaining: Vec<_> = std::fs::read_dir(&dir)
        .expect("读取缓存目录")
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(remaining.len(), 3, "超上限后应只保留 3 个文件");
    for oldest in written.iter().take(2) {
        let name = oldest.file_name().unwrap().to_string_lossy().into_owned();
        assert!(!remaining.contains(&name), "最旧的 {name} 应被淘汰");
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(windows)]
#[test]
fn reuses_existing_icon_cache_file_without_reencoding() {
    let dir = unique_temp_dir("reuse");
    let source = dir.join("demo.lnk");
    std::fs::write(&source, b"payload").expect("写入测试文件");
    let cache_dir = dir.join("icon-cache");

    // 预先按同一指纹放一份「已缓存」文件：命中后不应再走 GDI 提取
    std::fs::create_dir_all(&cache_dir).expect("创建缓存目录");
    let expected = icon_cache_file_name(&source);
    let cached_path = cache_dir.join(&expected);
    std::fs::write(&cached_path, b"cached-png").expect("写入缓存占位");

    let resolved = extract_path_icon_cache_file(&source, &cache_dir);
    assert_eq!(resolved.as_deref(), Some(expected.as_str()));
    assert_eq!(
        std::fs::read(&cached_path).expect("缓存文件应保持原样"),
        b"cached-png",
        "命中已有缓存时不得重写文件"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(windows)]
#[test]
fn concurrent_clipboard_reads_stay_serialized_without_heap_corruption() {
    use std::sync::{Arc, Barrier};

    let worker_count = 8;
    let barrier = Arc::new(Barrier::new(worker_count));
    let mut handles = Vec::with_capacity(worker_count);

    for _ in 0..worker_count {
        let b = Arc::clone(&barrier);
        handles.push(std::thread::spawn(move || {
            b.wait();
            for _ in 0..40 {
                let _ = is_clipboard_excluded_from_monitor();
                let _ = read_clipboard_text_if_safe();
            }
        }));
    }

    for h in handles {
        h.join().expect("并发读取剪贴板线程不应 panic 或崩溃");
    }
}

#[test]
fn computes_cpu_usage_percent_from_kernel_user_idle_deltas() {
    // kernel_delta = 600 (含 idle 400), user_delta = 400 => total = 1000, busy = 600 => 60.0%
    let pct = compute_cpu_usage_percent((1000, 2000, 3000), (1400, 2600, 3400));
    assert!((pct - 60.0).abs() < f32::EPSILON);

    // 无时间推进时安全返回 0.0
    assert_eq!(
        compute_cpu_usage_percent((100, 200, 300), (100, 200, 300)),
        0.0
    );

    #[cfg(windows)]
    {
        let mut monitor = SystemMonitor::new();
        let sample = monitor.sample();
        assert!(sample.total_memory_mb > 0);
        assert!(sample.used_memory_mb <= sample.total_memory_mb);
        assert!((0.0..=100.0).contains(&sample.cpu_percent));
        assert!((0.0..=100.0).contains(&sample.memory_percent));
    }
}

#[test]
fn normalizes_local_target_paths_for_fast_shell_dispatch() {
    assert_eq!(normalize_local_target_path("   "), "");
    assert_eq!(normalize_local_target_path("D:"), r"D:\");
    assert_eq!(normalize_local_target_path("D:/"), r"D:\");
    assert_eq!(normalize_local_target_path(r"D:\\"), r"D:\");
    assert_eq!(
        normalize_local_target_path("  D:/Projects/deck-pane/  "),
        r"D:\Projects\deck-pane"
    );
    assert_eq!(
        normalize_local_target_path(r"\\nas\share\folder\"),
        r"\\nas\share\folder"
    );
    // 常规长度 \\?\ 与 \\?\UNC\ 前缀自动剥离以兼容 Shell API / wt.exe
    assert_eq!(normalize_local_target_path(r"\\?\D:\"), r"D:\");
    assert_eq!(
        normalize_local_target_path(r"\\?\D:\Projects\deck-pane\"),
        r"D:\Projects\deck-pane"
    );
    assert_eq!(
        normalize_local_target_path(r"\\?\UNC\nas\share\folder\"),
        r"\\nas\share\folder"
    );
    // 超长路径保留 \\?\ 前缀
    let long_seg = "a".repeat(260);
    let long_raw = format!(r"\\?\D:\{long_seg}\");
    let long_expected = format!(r"\\?\D:\{long_seg}");
    assert_eq!(normalize_local_target_path(&long_raw), long_expected);
}

#[test]
fn guards_drive_root_ancestor_public_desktop_skip_and_preserves_mtime() {
    // 1. 盘符根路径（末尾已带 \）必须正确命中祖先目录防递归守卫，同时避免前缀误伤
    assert!(is_same_or_ancestor_path(r"c:\", r"c:\users\admin\desktop"));
    assert!(is_same_or_ancestor_path(
        r"c:\users",
        r"c:\users\admin\desktop"
    ));
    assert!(!is_same_or_ancestor_path(
        r"c:\user",
        r"c:\users\admin\desktop"
    ));

    // 2. 公共桌面顶层项应自动跳过，且顶层文件复制应保留原修改时间
    let base =
        std::env::temp_dir().join(format!("deck_pane_copy_guard_test_{}", std::process::id()));
    std::fs::remove_dir_all(&base).ok();
    let user_desktop = base.join("user_desktop");
    let public_desktop = base.join("public_desktop");
    let external = base.join("external");
    std::fs::create_dir_all(&user_desktop).unwrap();
    std::fs::create_dir_all(&public_desktop).unwrap();
    std::fs::create_dir_all(&external).unwrap();

    let pub_lnk = public_desktop.join("App.lnk");
    std::fs::write(&pub_lnk, "public shortcut").unwrap();

    let ext_doc = external.join("report.txt");
    std::fs::write(&ext_doc, "mtime check").unwrap();
    let old_time =
        std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
    std::fs::OpenOptions::new()
        .write(true)
        .open(&ext_doc)
        .unwrap()
        .set_modified(old_time)
        .unwrap();

    let res = copy_items_to_dir_with_skip_dirs(
        &user_desktop,
        &[public_desktop.as_path()],
        &[
            pub_lnk.to_string_lossy().into_owned(),
            ext_doc.to_string_lossy().into_owned(),
        ],
    )
    .unwrap();

    assert_eq!(res.skipped.len(), 1);
    assert_eq!(res.copied.len(), 1);
    let copied_mtime = std::fs::metadata(&res.copied[0].path)
        .unwrap()
        .modified()
        .unwrap();
    let diff = copied_mtime
        .duration_since(old_time)
        .or_else(|_| old_time.duration_since(copied_mtime))
        .unwrap();
    assert!(diff.as_secs() <= 2);

    std::fs::remove_dir_all(&base).ok();
}

#[test]
fn rejects_empty_or_missing_paths_before_shell_launch() {
    assert_eq!(
        open_folder_or_terminal("   ", false),
        Err("目标路径不能为空".to_string())
    );
    assert_eq!(
        open_folder_or_terminal("shell:::{645FF040-5081-101B-9F08-00AA002F954E}", true),
        Err("系统虚拟应用不支持在终端中打开".to_string())
    );
    let missing = r"Z:\__deck_pane_nonexistent_mirror_dir_9f8e7d__";
    let err = open_folder_or_terminal(missing, false).expect_err("不存在的路径应立即返回错误");
    assert!(err.contains("目标路径不存在"));
}
