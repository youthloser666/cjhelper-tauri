; Ensure background Whatsmeow Go sidecar releases any file lock before NSIS writes or removes files.
!macro NSIS_HOOK_PREINSTALL
  nsExec::Exec 'taskkill /F /IM wa_server.exe'
  Sleep 300
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::Exec 'taskkill /F /IM wa_server.exe'
  Sleep 300
!macroend
