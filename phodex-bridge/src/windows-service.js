// FILE: windows-service.js
// Purpose: Owns Windows Task Scheduler helpers for the background Remodex bridge.
// Layer: CLI helper
// Exports: start/stop/status helpers plus the Windows service runner used by `remodex up`.
// Depends on: child_process, fs, os, path, ./bridge, ./daemon-state, ./codex-desktop-refresher, ./qr, ./secure-device-state

const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { startBridge } = require("./bridge");
const { readBridgeConfig } = require("./codex-desktop-refresher");
const { printQR } = require("./qr");
const { resetBridgeDeviceState } = require("./secure-device-state");
const {
  clearBridgeStatus,
  clearPairingSession,
  ensureRemodexLogsDir,
  ensureRemodexStateDir,
  readBridgeStatus,
  readDaemonConfig,
  readPairingSession,
  resolveBridgeStderrLogPath,
  resolveBridgeStdoutLogPath,
  resolveRemodexStateDir,
  writeBridgeStatus,
  writeDaemonConfig,
  writePairingSession,
} = require("./daemon-state");
const { mergeBridgeStatusForDaemon } = require("./macos-launch-agent");

const TASK_NAME = "RemodexBridge";
const DEFAULT_PAIRING_WAIT_TIMEOUT_MS = 10_000;
const DEFAULT_PAIRING_WAIT_INTERVAL_MS = 200;

function runWindowsBridgeService({ env = process.env } = {}) {
  assertWindowsPlatform();
  const config = readDaemonConfig({ env });
  if (!config?.relayUrl) {
    const message = "No relay URL configured for the Windows bridge service.";
    clearPairingSession({ env });
    writeBridgeStatus({
      state: "error",
      connectionStatus: "error",
      pid: process.pid,
      lastError: message,
    }, { env });
    console.error(`[remodex] ${message}`);
    return;
  }

  startBridge({
    config,
    printPairingQr: false,
    onPairingSession(pairingSession) {
      writePairingSession(pairingSession, { env });
    },
    onBridgeStatus(status) {
      writeBridgeStatus(
        mergeBridgeStatusForDaemon(status, readBridgeStatus({ env })),
        { env }
      );
    },
  });
}

async function startWindowsBridgeService({
  env = process.env,
  platform = process.platform,
  fsImpl = fs,
  execFileSyncImpl = execFileSync,
  osImpl = os,
  nodePath = process.execPath,
  cliPath = path.resolve(__dirname, "..", "bin", "remodex.js"),
  waitForPairing = false,
  pairingTimeoutMs = DEFAULT_PAIRING_WAIT_TIMEOUT_MS,
  pairingPollIntervalMs = DEFAULT_PAIRING_WAIT_INTERVAL_MS,
} = {}) {
  assertWindowsPlatform(platform);
  const config = readBridgeConfig({ env, platform });
  assertRelayConfigured(config);
  const startedAt = Date.now();

  writeDaemonConfig(config, { env, fsImpl });
  clearPairingSession({ env, fsImpl });
  clearBridgeStatus({ env, fsImpl });
  ensureRemodexStateDir({ env, fsImpl, osImpl });
  ensureRemodexLogsDir({ env, fsImpl, osImpl });

  const commandPath = writeWindowsServiceCommand({
    env,
    fsImpl,
    osImpl,
    nodePath,
    cliPath,
  });
  restartScheduledTask({
    execFileSyncImpl,
    commandPath,
  });

  if (!waitForPairing) {
    return {
      taskName: TASK_NAME,
      commandPath,
      pairingSession: null,
    };
  }

  const pairingSession = await waitForFreshPairingSession({
    env,
    fsImpl,
    startedAt,
    timeoutMs: pairingTimeoutMs,
    intervalMs: pairingPollIntervalMs,
  });
  return {
    taskName: TASK_NAME,
    commandPath,
    pairingSession,
  };
}

function stopWindowsBridgeService({
  platform = process.platform,
  execFileSyncImpl = execFileSync,
  fsImpl = fs,
  env = process.env,
} = {}) {
  assertWindowsPlatform(platform);
  stopScheduledTask({ execFileSyncImpl, ignoreMissing: true });
  deleteScheduledTask({ execFileSyncImpl, ignoreMissing: true });
  clearPairingSession({ env, fsImpl });
  clearBridgeStatus({ env, fsImpl });
}

function resetWindowsBridgePairing({
  env = process.env,
  platform = process.platform,
  execFileSyncImpl = execFileSync,
  fsImpl = fs,
  resetBridgePairingImpl = resetBridgeDeviceState,
} = {}) {
  assertWindowsPlatform(platform);
  stopWindowsBridgeService({
    env,
    platform,
    execFileSyncImpl,
    fsImpl,
  });
  return resetBridgePairingImpl();
}

function getWindowsBridgeServiceStatus({
  env = process.env,
  platform = process.platform,
  execFileSyncImpl = execFileSync,
  fsImpl = fs,
} = {}) {
  assertWindowsPlatform(platform);
  const task = readScheduledTaskState({ execFileSyncImpl });
  return {
    label: TASK_NAME,
    platform: "win32",
    installed: task.installed,
    taskState: task.state,
    taskPid: readBridgeStatus({ env, fsImpl })?.pid || null,
    daemonConfig: readDaemonConfig({ env, fsImpl }),
    bridgeStatus: readBridgeStatus({ env, fsImpl }),
    pairingSession: readPairingSession({ env, fsImpl }),
    stdoutLogPath: resolveBridgeStdoutLogPath({ env }),
    stderrLogPath: resolveBridgeStderrLogPath({ env }),
  };
}

function printWindowsBridgeServiceStatus(options = {}) {
  const status = getWindowsBridgeServiceStatus(options);
  const bridgeState = status.bridgeStatus?.state || "unknown";
  const connectionStatus = status.bridgeStatus?.connectionStatus || "unknown";
  const pairingCreatedAt = status.pairingSession?.createdAt || "none";
  console.log(`[remodex] Service label: ${status.label}`);
  console.log(`[remodex] Installed: ${status.installed ? "yes" : "no"}`);
  console.log(`[remodex] Task state: ${status.taskState || "unknown"}`);
  console.log(`[remodex] PID: ${status.taskPid || "unknown"}`);
  console.log(`[remodex] Bridge state: ${bridgeState}`);
  console.log(`[remodex] Connection: ${connectionStatus}`);
  console.log(`[remodex] Pairing payload: ${pairingCreatedAt}`);
  console.log(`[remodex] Stdout log: ${status.stdoutLogPath}`);
  console.log(`[remodex] Stderr log: ${status.stderrLogPath}`);
}

function printWindowsBridgePairingQr({ pairingSession = null, env = process.env, fsImpl = fs } = {}) {
  const nextPairingSession = pairingSession || readPairingSession({ env, fsImpl });
  const pairingPayload = nextPairingSession?.pairingPayload;
  if (!pairingPayload) {
    throw new Error("The Windows bridge service did not publish a pairing payload yet.");
  }

  printQR(nextPairingSession);
}

function writeWindowsServiceCommand({
  env = process.env,
  fsImpl = fs,
  osImpl = os,
  nodePath = process.execPath,
  cliPath = path.resolve(__dirname, "..", "bin", "remodex.js"),
} = {}) {
  const stateDir = resolveRemodexStateDir({ env, osImpl });
  const stdoutLogPath = resolveBridgeStdoutLogPath({ env, osImpl });
  const stderrLogPath = resolveBridgeStderrLogPath({ env, osImpl });
  const commandPath = path.join(stateDir, "remodex-bridge-service.cmd");
  const serialized = buildWindowsServiceCommand({
    stateDir,
    stdoutLogPath,
    stderrLogPath,
    nodePath,
    cliPath,
  });

  fsImpl.mkdirSync(path.dirname(commandPath), { recursive: true });
  fsImpl.writeFileSync(commandPath, serialized, "utf8");
  return commandPath;
}

function buildWindowsServiceCommand({
  stateDir,
  stdoutLogPath,
  stderrLogPath,
  nodePath,
  cliPath,
}) {
  return [
    "@echo off",
    "setlocal",
    `set "REMODEX_DEVICE_STATE_DIR=${stateDir}"`,
    `"${nodePath}" "${cliPath}" run-service >> "${stdoutLogPath}" 2>> "${stderrLogPath}"`,
    "endlocal",
    "",
  ].join("\r\n");
}

async function waitForFreshPairingSession({
  env = process.env,
  fsImpl = fs,
  startedAt = Date.now(),
  timeoutMs = DEFAULT_PAIRING_WAIT_TIMEOUT_MS,
  intervalMs = DEFAULT_PAIRING_WAIT_INTERVAL_MS,
} = {}) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() <= deadline) {
    const pairingSession = readPairingSession({ env, fsImpl });
    const createdAt = Date.parse(pairingSession?.createdAt || "");
    if (pairingSession?.pairingPayload && Number.isFinite(createdAt) && createdAt >= startedAt) {
      return pairingSession;
    }
    await sleep(intervalMs);
  }

  throw new Error(
    `Timed out waiting for the Windows bridge service to publish a pairing QR. `
    + `Check ${resolveBridgeStderrLogPath({ env })}.`
  );
}

function restartScheduledTask({ execFileSyncImpl = execFileSync, commandPath } = {}) {
  deleteScheduledTask({ execFileSyncImpl, ignoreMissing: true });
  execFileSyncImpl("schtasks.exe", [
    "/Create",
    "/TN", TASK_NAME,
    "/SC", "ONLOGON",
    "/TR", buildScheduledTaskRunCommand(commandPath),
    "/F",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  execFileSyncImpl("schtasks.exe", [
    "/Run",
    "/TN", TASK_NAME,
  ], { stdio: ["ignore", "ignore", "pipe"] });
}

function buildScheduledTaskRunCommand(commandPath) {
  return `cmd.exe /d /c "${commandPath}"`;
}

function stopScheduledTask({ execFileSyncImpl = execFileSync, ignoreMissing = false } = {}) {
  try {
    execFileSyncImpl("schtasks.exe", [
      "/End",
      "/TN", TASK_NAME,
    ], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (error) {
    if (ignoreMissing && isMissingScheduledTaskError(error)) {
      return;
    }
    throw error;
  }
}

function deleteScheduledTask({ execFileSyncImpl = execFileSync, ignoreMissing = false } = {}) {
  try {
    execFileSyncImpl("schtasks.exe", [
      "/Delete",
      "/TN", TASK_NAME,
      "/F",
    ], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (error) {
    if (ignoreMissing && isMissingScheduledTaskError(error)) {
      return;
    }
    throw error;
  }
}

function readScheduledTaskState({ execFileSyncImpl = execFileSync } = {}) {
  try {
    const output = execFileSyncImpl("schtasks.exe", [
      "/Query",
      "/TN", TASK_NAME,
      "/FO", "LIST",
      "/V",
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return {
      installed: true,
      state: parseTaskState(output),
      raw: output,
    };
  } catch (error) {
    if (isMissingScheduledTaskError(error)) {
      return {
        installed: false,
        state: "",
        raw: "",
      };
    }
    throw error;
  }
}

function parseTaskState(output) {
  const match = typeof output === "string" ? output.match(/^\s*(?:Status|Task Status):\s*(.+)$/mi) : null;
  return match ? match[1].trim() : "";
}

function assertWindowsPlatform(platform = process.platform) {
  if (platform !== "win32") {
    throw new Error("Windows bridge service management is only available on Windows.");
  }
}

function assertRelayConfigured(config) {
  if (typeof config?.relayUrl === "string" && config.relayUrl.trim()) {
    return;
  }
  throw new Error("No relay URL configured. Set REMODEX_RELAY before enabling the Windows bridge service.");
}

function isMissingScheduledTaskError(error) {
  const combined = [
    error?.message,
    error?.stderr?.toString?.("utf8"),
    error?.stdout?.toString?.("utf8"),
  ].filter(Boolean).join("\n").toLowerCase();
  return combined.includes("cannot find")
    || combined.includes("does not exist")
    || combined.includes("no such")
    || combined.includes("指定されたファイルが見つかりません");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  buildScheduledTaskRunCommand,
  buildWindowsServiceCommand,
  getWindowsBridgeServiceStatus,
  printWindowsBridgePairingQr,
  printWindowsBridgeServiceStatus,
  resetWindowsBridgePairing,
  runWindowsBridgeService,
  startWindowsBridgeService,
  stopWindowsBridgeService,
};
