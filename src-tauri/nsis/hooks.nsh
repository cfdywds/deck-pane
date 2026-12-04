; 安装前先结束正在运行的 Deck Pane，避免「应用正在运行，请先关闭」的阻塞提示
!macro NSIS_HOOK_PREINSTALL
  DetailPrint "结束正在运行的 ${PRODUCTNAME}..."
  ; 结束进程后再等一会儿，确保句柄释放，随后的 CheckIfAppIsRunning 才不会命中
  nsExec::Exec 'taskkill /F /IM "${MAINBINARYNAME}.exe" /T'
  Sleep 1200
!macroend

; 卸载前同样结束进程，避免文件占用导致卸载不完整
!macro NSIS_HOOK_PREUNINSTALL
  nsExec::Exec 'taskkill /F /IM "${MAINBINARYNAME}.exe" /T'
  Sleep 300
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

!macro NSIS_HOOK_POSTUNINSTALL
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x0000, p 0, p 0)'
!macroend
