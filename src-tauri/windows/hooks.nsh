; arkDrop Explorer right-click entry: "Send with arkDrop".
;
; Per-user registry only (HKCU, no admin rights). This is just a menu
; entry Windows reads when you right-click — nothing runs in the
; background and no RAM or processor time is used until it is clicked.
; On Windows 11 it appears in the classic menu (right-click, then
; "Show more options", or Shift+right-click).
;
; The auto-updater runs this same installer, so the entry also appears
; for existing installs when they update. The uninstaller removes it.

!macro NSIS_HOOK_POSTINSTALL
  ; All files
  WriteRegStr HKCU "Software\Classes\*\shell\arkDrop" "" "Send with arkDrop"
  WriteRegStr HKCU "Software\Classes\*\shell\arkDrop" "Icon" "$INSTDIR\arkDrop.exe,0"
  WriteRegStr HKCU "Software\Classes\*\shell\arkDrop\command" "" '"$INSTDIR\arkDrop.exe" "%1"'
  ; Folders
  WriteRegStr HKCU "Software\Classes\Directory\shell\arkDrop" "" "Send with arkDrop"
  WriteRegStr HKCU "Software\Classes\Directory\shell\arkDrop" "Icon" "$INSTDIR\arkDrop.exe,0"
  WriteRegStr HKCU "Software\Classes\Directory\shell\arkDrop\command" "" '"$INSTDIR\arkDrop.exe" "%1"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegKey HKCU "Software\Classes\*\shell\arkDrop"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\arkDrop"
!macroend
