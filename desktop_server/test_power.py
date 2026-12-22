"""Windows companion regression tests. Never control an installed LM Studio."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import lmstudio
import main


class PowerTests(unittest.TestCase):
    def setUp(self):
        self.client = main.app_flask.test_client()
        self.cli = r"C:\AI Tools\lms.exe"
        self.running = False
        self.daemon = True
        self.headless = False
        self.calls = []
        self.enterContext(patch.dict(main.config, enable_lm=True, lm_path="", lm_lan=False))
        self.enterContext(patch.dict(main.service_states, {main.LM: "STOPPED"}))
        self.enterContext(patch.dict(main.log_history, {main.LM: []}))
        self.enterContext(patch.object(main, "lm_owner", None))
        self.desktop = self.enterContext(patch.object(lmstudio, "desktop_process"))
        self.close = self.enterContext(patch.object(lmstudio, "close_desktop",
                                     side_effect=lambda proc: setattr(self, "daemon", False)))
        self.enterContext(patch.object(lmstudio, "default_cli", return_value=self.cli))
        self.run_cli = self.enterContext(patch.object(lmstudio, "run", side_effect=self.simulate))
        self.enterContext(patch.object(main, "save_config"))

    def simulate(self, cli, *args, **kwargs):
        self.assertEqual(cli, self.cli)
        self.calls.append(args)
        if args == ("daemon", "status", "--json"):
            if not self.daemon:
                return '{"status":"not-running"}'
            return json.dumps({"status":"running","pid":41,"isDaemon":self.headless})
        if args == ("server", "status", "--json"):
            return json.dumps({"running": self.running, "port": 2345})
        if args[:2] == ("server", "start"):
            self.running = True
        elif args == ("server", "stop"):
            self.running = False
        elif args == ("daemon", "up"):
            self.daemon = True
        elif args == ("daemon", "down"):
            self.daemon = self.running = False
        elif args == ("ps", "--json"):
            return '[{"identifier":"test"}]'
        elif args != ("unload", "--all"):
            raise AssertionError(args)
        return ""

    def test_launch_once_and_stop_owned(self):
        main.start_service(main.LM)
        main.start_service(main.LM)
        self.assertEqual(self.calls.count(("server", "start", "--bind", "127.0.0.1")), 1)
        self.assertEqual(main.service_states[main.LM], "RUNNING")
        self.assertIn("2345", main.log_history[main.LM][-1]["text"])
        main.stop_service(main.LM, all_services=True)
        self.assertFalse(self.running)
        self.assertEqual(main.service_states[main.LM], "API OFF")
        self.close.assert_not_called()

    def test_keep_external_server_until_individual_stop(self):
        self.running = True
        main.refresh_lm()
        main.start_service(main.LM)
        main.stop_service(main.LM, all_services=True)
        self.assertTrue(self.running)
        self.assertIsNone(main.lm_owner)
        main.stop_service(main.LM)
        self.assertFalse(self.running)

    def test_cold_start_with_lan_opt_in(self):
        main.config.update(lm_path=self.cli, lm_lan=True)
        self.run_cli.side_effect = None
        self.run_cli.return_value = '{"status":"not-running"}'
        before = lmstudio.status(self.cli)
        self.assertEqual(before, (False, None, None))
        self.run_cli.side_effect = self.simulate
        self.assertTrue(lmstudio.start(self.cli, "", True, before)[0])
        self.assertEqual(self.calls[0], ("daemon", "up"))
        self.assertIn(("server", "start", "--bind", "0.0.0.0"), self.calls)

    def test_gui_path_and_auto_started_api(self):
        gui = r"C:\AI Tools\LM Studio.exe"
        self.assertEqual(lmstudio.resolve(gui), (self.cli, gui))
        self.running = True
        with patch.object(lmstudio.subprocess, "Popen") as launch, patch.object(lmstudio.time, "sleep"):
            self.assertTrue(lmstudio.start(self.cli, gui, False, (False, None, None))[0])
            self.assertEqual(launch.call_args.args[0], [gui])
        self.assertFalse(any(args[:2] == ("server", "start") for args in self.calls))

    def test_disabled_and_missing_cli(self):
        main.config.update(enable_lm=False)
        main.start_service(main.LM)
        main.refresh_lm()
        self.run_cli.assert_not_called()
        main.config.update(enable_lm=True)
        lmstudio.default_cli.return_value = ""
        main.refresh_lm()
        self.assertIn("lms.exe", main.log_history[main.LM][-1]["text"])
        self.assertEqual(main.service_states[main.LM], "ERROR")

    def test_failure_is_reported(self):
        self.run_cli.side_effect = RuntimeError("Could not bind")
        main.start_service(main.LM)
        self.assertEqual(main.service_states[main.LM], "ERROR")
        self.assertIn("Could not bind", main.log_history[main.LM][-1]["text"])

    def test_dashboard_and_phone_controls(self):
        html = self.client.get("/").get_data(as_text=True)
        self.assertIn('"LM Studio": "lm"', html)
        self.assertIn('"ComfyUI": "comfy"', html)
        with patch.object(main.threading, "Thread") as thread:
            for key, name in (("comfy", "ComfyUI"),
                              ("comfyui", "ComfyUI"), ("forge", "Forge")):
                for action, target in (("start", main.start_service), ("stop", main.stop_service)):
                    response = self.client.post(f"/api/services/{key}/{action}")
                    self.assertEqual(response.status_code, 200)
                    thread.assert_called_with(target=target, args=(name,), daemon=True)

    def test_phone_confirms_state_and_preserves_path(self):
        main.config.update(lm_path=self.cli)
        for prefix, start, stop in (("/power/lm/", "on", "off"),
                                   ("/api/services/lm/", "start", "stop"),
                                   ("/api/services/lmstudio/", "start", "stop")):
            for action, expected in ((start, True), (stop, False)):
                response = self.client.post(prefix + action, environ_base={"REMOTE_ADDR": "192.168.0.9"})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json["status"], "lm_started" if expected else "lm_stopped")
                self.assertEqual(self.running, expected)
                self.assertEqual(self.calls[-1], ("server" if expected else "daemon", "status", "--json"))
                self.assertEqual(self.daemon, expected)
                self.assertEqual(main.config["lm_path"], self.cli)
        main.save_config.assert_not_called()

    def test_quit_even_when_api_is_already_off(self):
        gui = r"C:\AI Tools\LM Studio.exe"
        main.config.update(lm_path=gui)
        response = self.client.post("/power/lm/off")
        self.assertEqual(response.status_code, 200)
        self.desktop.assert_called_once_with(41, gui)
        self.close.assert_called_once_with(self.desktop.return_value)
        self.assertIn(("unload", "--all"), self.calls)
        self.assertFalse(self.daemon)
        self.assertEqual(main.config["lm_path"], gui)

    def test_headless_quit(self):
        self.headless = self.running = True
        self.assertEqual(self.client.post("/power/lm/off").status_code, 200)
        self.assertIn(("daemon", "down"), self.calls)
        self.assertFalse(self.daemon)
        self.close.assert_not_called()

    def test_wrong_desktop_identity_blocks_quit(self):
        self.running = True
        self.desktop.side_effect = RuntimeError("Unexpected executable")
        self.assertEqual(self.client.post("/power/lm/off").status_code, 502)
        self.assertTrue(self.running)
        self.close.assert_not_called()

    def test_disabled_phone_commands_never_report_success(self):
        main.config["enable_lm"] = False
        main.lm_owner = (self.cli, 2345, 41)
        for action in ("on", "off"):
            response = self.client.post("/power/lm/" + action)
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.json["status"], "lm_disabled")
        self.assertEqual(self.client.options("/power/lm/off").status_code, 200)
        self.run_cli.assert_not_called()

    def test_failed_kill_never_reports_success(self):
        self.running = True
        with patch.object(lmstudio, "stop", side_effect=RuntimeError("still running")):
            response = self.client.post("/power/lm/off")
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json["status"], "lm_error")
        self.assertTrue(self.running)

    def test_settings_are_local(self):
        payload = {"lm_path": self.cli, "enable_lm": True, "lm_lan": True}
        with patch.object(main.threading, "Thread") as thread:
            self.assertEqual(self.client.post("/api/settings", json=payload,
                environ_base={"REMOTE_ADDR": "192.168.0.9"}).status_code, 403)
            self.assertEqual(self.client.post("/api/settings", json=payload,
                headers={"Origin": "https://example.com"}).status_code, 403)
            thread.assert_not_called()
            self.assertEqual(self.client.post("/api/settings", json=payload,
                headers={"Origin": "http://localhost"}).status_code, 200)
            thread.assert_called_once_with(target=main.refresh_lm, daemon=True)
        self.assertTrue(main.config["lm_lan"])

    def test_legacy_blank_path_does_not_enable_a_new_service(self):
        with tempfile.TemporaryDirectory() as folder:
            config_path = Path(folder) / "config.json"
            config_path.write_text('{"enable_lm":true,"lm_path":""}')
            with patch.object(main, "get_config_path", return_value=config_path):
                main.load_config_at_startup()
                self.assertFalse(main.config["enable_lm"])

    def test_icon_and_initial_status(self):
        with self.client.get("/favicon.ico") as response:
            self.assertEqual(response.data, Path(main.resource_path("app.ico")).read_bytes())
        self.running = True
        main.refresh_lm()
        with self.client.get("/api/events", buffered=False) as response:
            snapshot = json.loads(next(response.response).decode().split("data: ")[1])
            self.assertEqual(snapshot["services"][main.LM], "RUNNING")
            self.assertIn("2345", snapshot["logs"][main.LM][0])

    def test_custom_script_with_spaces(self):
        with tempfile.TemporaryDirectory(prefix="Power Test ") as folder:
            script = Path(folder) / "start service.cmd"
            script.write_text("@echo test-running\n")
            main.config["lm_path"] = str(script)
            with patch.object(main.threading, "Thread"):
                main.start_service(main.LM)
            proc = main.processes[main.LM]
            self.assertIsNotNone(proc)
            main.monitor_output(main.LM, proc)
            proc.stdout.close()
            self.assertIn("test-running", "".join(e["text"] for e in main.log_history[main.LM]))
            self.run_cli.assert_not_called()
