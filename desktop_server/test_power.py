"""Windows companion regression tests. Never control an installed LM Studio."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, MagicMock
import sys

import lmstudio
import main


class PowerTests(unittest.TestCase):
    def test_discovery_is_dashboard_only_and_expires(self):
        fake = MagicMock()
        with patch.dict(sys.modules, zeroconf=fake), patch.object(main, 'get_local_ip', return_value='192.168.1.5'), \
                patch.object(main.threading, 'Thread') as thread, patch.object(main, 'quitting') as quitting, patch.object(main, 'pc_beacon') as beacon:
            self.assertEqual(self.client.post('/api/discoverable', environ_overrides={'power.phone': True}).status_code, 403)
            fake.Zeroconf.assert_not_called()
            self.assertEqual(self.client.post('/api/discoverable').status_code, 200)
            try:
                self.assertEqual(self.client.post('/api/discoverable').status_code, 409)
                fake.Zeroconf.return_value.register_service.assert_called_once_with(
                    fake.ServiceInfo.return_value, allow_name_change=True, ttl=60)
            finally:
                thread.call_args.kwargs['target']()
            beacon.assert_called_once_with('192.168.1.5', main.get_configured_port())
            beacon.return_value.close.assert_called_once()
            fake.Zeroconf.return_value.unregister_service.assert_called_once()
            fake.Zeroconf.return_value.close.assert_called_once()
            self.assertFalse(main.discovery_lock.locked())

    def test_discovery_beacon_has_only_wake_port_and_stops(self):
        with patch.object(main.socket, 'socket') as sock:
            beacon = main.pc_beacon('192.168.0.5', 5001)
            next(beacon)
            next(beacon)
            beacon.close()
            sender = sock.return_value
            sender.close.assert_called_once()
            sender.bind.assert_called_once_with(('192.168.0.5', 0))
            self.assertEqual(sender.sendto.call_count, 2)
            sender.sendto.assert_called_with(b'resolver-pc/1 5001', ('255.255.255.255', 49536))

    def test_discovery_refuses_public_interfaces_and_handles_failure(self):
        fake = MagicMock()
        with patch.dict(sys.modules, zeroconf=fake), patch.object(main, 'get_local_ip', return_value='203.0.113.9') as ip:
            self.assertEqual(self.client.post('/api/discoverable').status_code, 400)
            fake.Zeroconf.assert_not_called()
            ip.return_value = '10.0.0.5'
            fake.Zeroconf.return_value.register_service.side_effect = OSError()
            with patch.object(main.socket, 'socket', side_effect=OSError()):
                self.assertEqual(self.client.post('/api/discoverable').status_code, 503)
            fake.Zeroconf.return_value.close.assert_called_once()
            self.assertFalse(main.discovery_lock.locked())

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
        self.enterContext(patch.dict(main.processes, {name:None for name in main.SERVICE_NAMES}))
        self.enterContext(patch.object(lmstudio, "check_binding"))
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
        main.control_service(main.LM, "start")
        main.control_service(main.LM, "start")
        self.assertEqual(self.calls.count(("server", "start", "--bind", "127.0.0.1")), 1)
        self.assertEqual(main.service_states[main.LM], "RUNNING")
        self.assertIn("2345", main.log_history[main.LM][-1]["text"])
        self.assertEqual(self.client.post("/power/off").json["status"], "stopped_all")
        self.assertFalse(self.daemon)
        self.assertIn(("unload","--all"), self.calls)
        self.close.assert_called_once()

    def test_global_quit_external_and_api_off(self):
        for route in ("/power/off", "/api/services/stop"):
            for api in (True, False):
                self.daemon, self.running = True, api
                self.calls.clear()
                result = self.client.post(route)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.json["results"][main.LM], "STOPPED")
                self.assertFalse(self.daemon)
                self.assertIn(("unload", "--all"), self.calls)

    def test_global_errors_and_disabled(self):
        self.running = True
        main.config["enable_lm"] = False
        self.assertEqual(self.client.post("/power/off").json["results"][main.LM], "disabled")
        self.run_cli.assert_not_called()
        main.config["enable_lm"] = True
        self.run_cli.side_effect = RuntimeError("timeout")
        self.assertEqual(self.client.post("/power/off").status_code, 502)
        self.assertTrue(self.running)

    def test_global_headless(self):
        self.running = self.headless = True
        self.assertEqual(self.client.post("/power/off").status_code, 200)
        self.assertIn(("daemon","down"), self.calls)
        self.assertFalse(self.daemon)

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
        main.control_service(main.LM, "start")
        main.refresh_lm()
        self.run_cli.assert_not_called()
        main.config.update(enable_lm=True)
        lmstudio.default_cli.return_value = ""
        main.refresh_lm()
        self.assertIn("lms.exe", main.log_history[main.LM][-1]["text"])
        self.assertEqual(main.service_states[main.LM], "ERROR")

    def test_failure_is_reported(self):
        self.run_cli.side_effect = RuntimeError("Could not bind")
        main.control_service(main.LM, "start")
        self.assertEqual(main.service_states[main.LM], "ERROR")
        self.assertIn("Could not bind", main.log_history[main.LM][-1]["text"])

    def test_dashboard_and_phone_controls(self):
        html = self.client.get("/").get_data(as_text=True)
        self.assertIn('"LM Studio": "lm"', html)
        self.assertIn('"ComfyUI": "comfy"', html)
        with patch.object(main, "control_service") as control:
            for key, name in (("comfy", "ComfyUI"), ("comfyui", "ComfyUI"), ("forge", "Forge")):
                for action in ("start", "stop"):
                    control.return_value = "RUNNING" if action == "start" else "STOPPED"
                    self.assertEqual(self.client.post(f"/api/services/{key}/{action}").status_code, 200)
                    control.assert_called_with(name, action)

    def test_phone_confirms_state_and_preserves_path(self):
        main.config.update(lm_path=self.cli)
        for prefix, start, stop in (("/power/lm/", "on", "off"),
                                   ("/api/services/lm/", "start", "stop"),
                                   ("/api/services/lmstudio/", "start", "stop")):
            for action, expected in ((start, True), (stop, False)):
                response = self.client.post(prefix + action)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json["status"], "lm_started" if expected else "lm_stopped")
                self.assertEqual(self.running, expected)
                self.assertIn(("server" if expected else "daemon", "status", "--json"), self.calls)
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
        for action in ("on", "off"):
            response = self.client.post("/power/lm/" + action)
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.json["status"], "lm_disabled")
        self.assertEqual(self.client.options("/power/lm/off").status_code, 204)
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

    def test_process_denied_retains_ownership(self):
        for key,name in (("forge","Forge"),("comfy","ComfyUI")):
            proc = MagicMock()
            proc.poll.return_value = None
            proc.stop.side_effect = PermissionError("denied")
            main.processes[name] = proc
            self.assertEqual(self.client.post(f"/power/{key}/off").status_code, 502)
            self.assertIs(proc, main.processes[name])
            self.assertEqual(main.service_status_snapshot()[name], "RUNNING")

    def test_old_event_ignored(self):
        old = MagicMock(stdout=None)
        old.wait.return_value = 0
        main.processes["Forge"] = MagicMock()
        with patch.object(main, "publish_event") as event:
            main.monitor_output("Forge", old)
            event.assert_not_called()

    def test_job_recovery_with_detached_launcher(self):
        with tempfile.TemporaryDirectory(prefix="Power Test ") as folder:
            script = Path(folder) / "start service.cmd"
            script.write_text(f'@echo test-running\nstart "" /b "{sys.executable}" -c "import time;time.sleep(10)"\n')
            job = main.Job(main.job_id, "test")
            job.launch(str(script))
            root = job.root
            try:
                root.wait(timeout=4)
                self.assertIn("test-running", root.stdout.readline())
                del job
                reopened = main.Job(main.job_id, "test")
                self.assertIsNone(reopened.poll())
            finally:
                main.Job(main.job_id, "test").stop()
                root.stdout.close()
            self.assertIsNotNone(reopened.poll())

    def test_no_overlap_or_false_success(self):
        with main.control_lock:
            self.assertEqual(self.client.post("/power/off").status_code, 409)
        self.assertEqual(self.client.post("/power/forge/on").status_code, 502)
        self.assertEqual(self.client.post("/power/comfy/on").status_code, 502)

    def test_port_failure_leaves_original(self):
        with patch.object(main,"WakeServer",side_effect=OSError("busy")):
            self.assertEqual(self.client.post("/api/settings/port",json={"port":5001}).status_code,409)
            self.assertEqual(main.get_configured_port(),5000)
            main.save_config.assert_not_called()

    def test_original_phone_client_and_private_dashboard(self):
        from werkzeug.test import Client
        client = Client(main.phone_only(main.app_flask))
        for path in ("/", "/api/state", "/api/logs", "/api/events"):
            self.assertEqual(client.get(path, environ_overrides={"REMOTE_ADDR":"127.0.0.1"}).status_code,403)
        lan = {"REMOTE_ADDR":"192.168.1.4"}
        self.assertEqual(client.get("/power", environ_overrides=lan).status_code,405)
        self.running = True
        result = client.post("/power/off",headers={"Origin":"http://localhost"},environ_overrides=lan)
        self.assertEqual(result.json["status"],"stopped_all")
        self.assertFalse(self.daemon)
        self.assertIn(("unload", "--all"), self.calls)

    def test_local_tunnel_and_origin_guards(self):
        client = main.app_flask.test_client()
        self.assertEqual(client.post("/power/forge/off",headers={"X-Forwarded-For":"203.0.113.1"}).status_code,200)
        self.assertEqual(client.post("/power/off",headers={"Origin":"https://example.org"}).status_code,403)
        self.assertEqual(client.post("/power/off",environ_overrides={"REMOTE_ADDR":"203.0.113.1"}).status_code,403)
        self.run_cli.assert_not_called()

    def test_lan_mismatch_never_reports_success(self):
        self.running = True
        lmstudio.check_binding.side_effect = RuntimeError("network mismatch")
        self.assertEqual(self.client.post("/power/lm/on").status_code,502)
        self.assertTrue(self.running)
