# Bojro Dev Power 7.0.0

- **KILL! and STOP ALL now quit LM Studio** and unload models when LM Studio is enabled. This includes sessions opened manually and sessions with the API off. Save active work first.
- Dev Power checks each enabled service before it confirms a command. Failed stops stay visible. Start and stop commands for different services run in parallel.
- Windows tracks Forge and ComfyUI launchers and their child processes together. Dev Power can reconnect to running jobs that retain the Windows job handle. Independently launched Forge and ComfyUI processes stay outside its control.
- The dashboard, settings and console stay on the PC. Set the PC address and Wake port in **Config → Connection**.
- Changing to a busy Wake port keeps the working port. The installer upgrades the existing v6 installation, keeps service paths and removes obsolete runtime files.

## Resolver users

The existing Resolver 3.5 APK works directly with Dev Power 7. The optional 3.5.1 web update improves remote Wake and shows verified service results. Anyone who can reach the Wake port can send commands. Use a trusted LAN or an HTTPS tunnel with access controls.
