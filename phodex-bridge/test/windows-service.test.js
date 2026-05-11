// FILE: windows-service.test.js
// Purpose: Verifies Windows Task Scheduler command generation for the bridge service.
// Layer: Unit test
// Exports: node:test suite
// Depends on: node:test, node:assert/strict, ../src/windows-service

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildScheduledTaskRunCommand,
  buildWindowsServiceCommand,
} = require("../src/windows-service");

test("buildWindowsServiceCommand runs remodex run-service with state and log paths", () => {
  const command = buildWindowsServiceCommand({
    stateDir: "C:\\Users\\dev\\.remodex",
    stdoutLogPath: "C:\\Users\\dev\\.remodex\\logs\\bridge.stdout.log",
    stderrLogPath: "C:\\Users\\dev\\.remodex\\logs\\bridge.stderr.log",
    nodePath: "C:\\Program Files\\nodejs\\node.exe",
    cliPath: "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\remodex\\bin\\remodex.js",
  });

  assert.match(command, /set "REMODEX_DEVICE_STATE_DIR=C:\\Users\\dev\\.remodex"/);
  assert.match(command, /"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\remodex\\bin\\remodex.js" run-service/);
  assert.match(command, />> "C:\\Users\\dev\\.remodex\\logs\\bridge.stdout.log" 2>> "C:\\Users\\dev\\.remodex\\logs\\bridge.stderr.log"/);
});

test("buildScheduledTaskRunCommand preserves command paths with spaces", () => {
  assert.equal(
    buildScheduledTaskRunCommand("C:\\Users\\dev user\\.remodex\\remodex-bridge-service.cmd"),
    'cmd.exe /d /c "C:\\Users\\dev user\\.remodex\\remodex-bridge-service.cmd"'
  );
});
