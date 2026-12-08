; Custom NSIS installer hooks for Recursos UPNA
; - Leaves the "Create desktop shortcut" checkbox unchecked by default on the finish page.
; - Prevents silent/passive installations (including updates from older versions without /UPDATE)
;   from creating a desktop shortcut when one did not already exist.

Var HadDesktopShortcut

!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $HadDesktopShortcut 0
  IfFileExists "$DESKTOP\${PRODUCTNAME}.lnk" 0 +2
    StrCpy $HadDesktopShortcut 1
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${If} $HadDesktopShortcut <> 1
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}
!macroend
