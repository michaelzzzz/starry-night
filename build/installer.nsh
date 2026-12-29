; 繁星 NSIS 安装脚本扩展（electron-builder 会自动 include build/installer.nsh）
;
; 1. 安装/升级/卸载前静默结束正在运行的 繁星（含子进程），避免文件被占用、安装卡在「请关闭 繁星」。
; 2. 给 繁星.exe 添加 Windows 防火墙入站放行规则（局域网直连需要对方能连进来），卸载时删除。
;    默认按用户安装、没有管理员权限时 netsh 会失败：静默忽略，首次被连接时 Windows 会弹防火墙提示，点「允许」即可。

!define STARRY_NIGHT_FW_RULE "繁星"

!macro customCheckAppRunning
  ; 这个宏插在 electron-builder 自己的流程中间，借用 $0 前先保存，结束时还原
  Push $0
  DetailPrint "正在停止 繁星 服务与进程…"
  nsExec::Exec `"$SYSDIR\sc.exe" stop StarryNightService`
  Pop $0
  Sleep 800
  nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "starry-night-service.exe"`
  Pop $0
  nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  ; 等进程完全退出、释放文件锁
  Sleep 1200
  Pop $0
!macroend

!macro customInstall
  Push $0
  ; 先删同名旧规则（升级或改了安装目录），再按当前路径添加；失败（无管理员权限）静默忽略
  nsExec::Exec `"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="${STARRY_NIGHT_FW_RULE}"`
  Pop $0
  nsExec::Exec `"$SYSDIR\netsh.exe" advfirewall firewall add rule name="${STARRY_NIGHT_FW_RULE}" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" enable=yes profile=any protocol=udp description="繁星 星轨互联：允许局域网点对点直连"`
  Pop $0
  nsExec::Exec `"$SYSDIR\netsh.exe" advfirewall firewall add rule name="${STARRY_NIGHT_FW_RULE}" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" enable=yes profile=any protocol=tcp description="繁星 星轨互联：允许局域网点对点直连"`
  Pop $0
  ; 若包内附带 Windows 系统服务程序（服务模式构建），且当前有管理员权限，则自动注册并启动服务
  ${if} ${FileExists} "$INSTDIR\resources\starry-night-service.exe"
    DetailPrint "正在安装 繁星 系统服务（锁屏远控支持）…"
    nsExec::Exec `"$INSTDIR\resources\starry-night-service.exe" --install`
    Pop $0
  ${endIf}
  Pop $0
!macroend

!macro customUnInstall
  Push $0
  nsExec::Exec `"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="${STARRY_NIGHT_FW_RULE}"`
  Pop $0
  ${if} ${FileExists} "$INSTDIR\resources\starry-night-service.exe"
    nsExec::Exec `"$INSTDIR\resources\starry-night-service.exe" --uninstall`
    Pop $0
  ${endIf}
  Pop $0
!macroend
