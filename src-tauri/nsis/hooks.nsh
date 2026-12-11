; 安装前先结束正在运行的 Deck Pane，避免「应用正在运行，请先关闭」的阻塞提示
!macro NSIS_HOOK_PREINSTALL
  DetailPrint "结束正在运行的 ${PRODUCTNAME}..."
  ; 结束进程后再等一会儿，确保句柄释放，随后的 CheckIfAppIsRunning 才不会命中
  nsExec::Exec 'taskkill /F /IM "${MAINBINARYNAME}.exe" /T'
  Sleep 2500
!macroend

; 卸载前同样结束进程，避免文件占用导致卸载不完整
!macro NSIS_HOOK_PREUNINSTALL
  nsExec::Exec 'taskkill /F /IM "${MAINBINARYNAME}.exe" /T'
  Sleep 300
!macroend

; ===== 卸载时删除「真正的」应用数据 =====
;
; 背景：Tauri 模板里「删除应用数据」勾选框执行的是
;   RmDir /r "$APPDATA\${BUNDLEID}"        → %APPDATA%\io.github.deck-pane
;   RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
; 而本应用的数据目录是 %APPDATA%\deck-pane（APP_DIR_NAME = "deck-pane"），
; 两者对不上，所以勾了也没有任何效果。
;
; 为什么不在钩子里直接读勾选框：$DeleteAppDataCheckboxState 在
; pages\uninstall-confirm.nsh 里才 Var 声明，而 hooks.nsh 在那之前就被 include，
; 引用它会编译报「未知变量」。因此这里改读命令行参数 `/DELETEAPPDATA`
; （静默卸载会带），交互模式则在结束时显式问一次，选「否」就完整保留。
;
; 说明：卸载器对非空目录的 RMDir 不会递归删除，所以 $INSTDIR\plugins 里
; 用户自己装的插件本来就会残留；勾了删除数据时这里显式清掉。

; 顶层定义（钩子会被插入到 Section 内部，Section 里不能声明 Function）
Function un.DeckPaneDeleteAppDataIfConfirmed
  ${GetOptions} $CMDLINE "/DELETEAPPDATA" $R0
  ${If} ${Errors}
    IfSilent un_dp_done
    MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONEXCLAMATION \
      "应用已卸载。是否同时删除应用数据？$\r$\n$\r$\n将永久删除：$\r$\n  %APPDATA%\deck-pane（笔记 / 卡片 / 提醒 / 保险箱 / 插件配置）$\r$\n  %LOCALAPPDATA%\deck-pane（缓存与运行日志）$\r$\n  $INSTDIR\plugins（你自己安装的插件）$\r$\n$\r$\n删除后无法恢复。选择「否」会完整保留，重新安装后自动读回。" \
      IDNO un_dp_done
  ${EndIf}

  RmDir /r "$APPDATA\deck-pane"
  RmDir /r "$LOCALAPPDATA\deck-pane"
  RmDir /r "$INSTDIR\plugins"

  un_dp_done:
FunctionEnd

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    ; 只有确实存在数据时才打扰用户（LogicLib 的多 ${OrIf} 链在宏里展开会踩坑，这里用标记位）
    StrCpy $R1 0
    ${If} ${FileExists} "$APPDATA\deck-pane\*.*"
      StrCpy $R1 1
    ${EndIf}
    ${If} ${FileExists} "$LOCALAPPDATA\deck-pane\*.*"
      StrCpy $R1 1
    ${EndIf}
    ${If} ${FileExists} "$INSTDIR\plugins\*.*"
      StrCpy $R1 1
    ${EndIf}

    ${If} $R1 = 1
      Call un.DeckPaneDeleteAppDataIfConfirmed
    ${EndIf}
  ${EndIf}

  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x0000, p 0, p 0)'
!macroend

; Deck Pane NSIS 安装与卸载钩子：重建带独立版本图标路径的桌面/开始菜单快捷方式并通知 Shell 刷新图标缓存
!macro NSIS_HOOK_PREFINISHPAGE
  !ifdef MUI_FINISHPAGE_SHOWREADME_FUNCTION
    !undef MUI_FINISHPAGE_SHOWREADME_FUNCTION
  !endif
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateDesktopShortcutWithFreshIcon

  Function CreateDesktopShortcutWithFreshIcon
    Call CreateOrUpdateDesktopShortcut
    ${If} ${FileExists} "$INSTDIR\icons\app-v2.ico"
      ${If} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
        Delete "$DESKTOP\${PRODUCTNAME}.lnk"
        CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\icons\app-v2.ico" 0
        !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
      ${EndIf}
    ${EndIf}
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x0000, p 0, p 0)'
  FunctionEnd
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} ${FileExists} "$INSTDIR\icons\app-v2.ico"
    ${If} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
      CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\icons\app-v2.ico" 0
      !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
    ${If} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\icons\app-v2.ico" 0
      !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x0000, p 0, p 0)'
!macroend
