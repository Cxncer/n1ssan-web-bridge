// n1ssan Bridge / control actions
// Re-inject the native runtime, restart the Bridge, or restart CS2 through
// Steam and inject again once the game is ready. These back the buttons in the
// Armory Diagnostics panel. Nothing here runs without an explicit request from
// the UI.

import { spawn, execFile } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export class ControlError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

type RunResult = { code: number; stdout: string; stderr: string }

function run(file: string, args: string[], timeoutMs: number): Promise<RunResult> {
  return new Promise(resolve => {
    execFile(file, args, {
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
    }, (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === 'number'
        ? (error as { code: number }).code
        : error ? 1 : 0
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function argQuote(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`
}

// Walks up from the Bridge process (its cwd and its script path) looking for
// the packaged layout: injector\n1ssan-injector.exe and dll\n1ssan-dll.dll.
export function resolveInstallRoot(): string | null {
  const starts = [process.cwd(), path.dirname(path.resolve(process.argv[1] ?? ''))]
  for (const start of starts) {
    let current = path.resolve(start)
    for (let depth = 0; depth < 8; depth++) {
      if (
        existsSync(path.join(current, 'injector', 'n1ssan-injector.exe')) &&
        existsSync(path.join(current, 'dll', 'n1ssan-dll.dll'))
      ) {
        return current
      }
      const parent = path.dirname(current)
      if (parent === current) break
      current = parent
    }
  }
  return null
}

async function findCs2Pid(): Promise<number> {
  const script = [
    '$p = Get-Process -Name cs2 -ErrorAction SilentlyContinue',
    'if ($p) { ($p | Sort-Object StartTime -Descending | Select-Object -First 1).Id }',
  ].join('; ')
  const result = await run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command', script,
  ], 10_000)
  const pid = Number(result.stdout.trim())
  return Number.isInteger(pid) && pid > 0 ? pid : 0
}

export async function reinjectRuntime(): Promise<string> {
  const root = resolveInstallRoot()
  if (!root) {
    throw new ControlError('E_CONTROL_LAYOUT', 'The packaged n1ssan folder was not found next to the Bridge.')
  }

  const pid = await findCs2Pid()
  if (!pid) {
    throw new ControlError('E_GAME_NOT_FOUND', 'Counter-Strike 2 is not running. Start it first.')
  }

  const injector = path.join(root, 'injector', 'n1ssan-injector.exe')
  const dll = path.join(root, 'dll', 'n1ssan-dll.dll')
  const result = await run(injector, [
    '--pid', String(pid), '--dll', dll, '--wait', '0', '--quiet',
  ], 180_000)

  const output = `${result.stdout}\n${result.stderr}`
  if (result.code === 0) {
    if (/status=already-loaded/i.test(output) || /already loaded/i.test(output)) {
      return 'The runtime is already loaded in CS2. Use Restart CS2 to load it fresh.'
    }
    return `Runtime injected into CS2 (PID ${pid}).`
  }

  const reason = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-2).join(' · ')
  throw new ControlError('E_REINJECT_FAILED', reason || `The injector exited with code ${result.code}.`)
}

export function scheduleBridgeRestart(): void {
  const args = [...process.execArgv, ...process.argv.slice(1)]
  const scriptPath = path.join(os.tmpdir(), `n1ssan-bridge-restart-${process.pid}.ps1`)
  const lines = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 200 }`,
    `$env:N1SSAN_WEB_DIST = ${psQuote(process.env.N1SSAN_WEB_DIST ?? '')}`,
    `$argList = @(${args.map(arg => psQuote(argQuote(arg))).join(', ')})`,
    `Start-Process -FilePath ${psQuote(process.execPath)} -ArgumentList $argList -WorkingDirectory ${psQuote(process.cwd())} -WindowStyle Hidden`,
    `Remove-Item -LiteralPath ${psQuote(scriptPath)} -Force -ErrorAction SilentlyContinue`,
  ]
  writeFileSync(scriptPath, lines.join('\r\n'), 'utf8')

  const helper = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-WindowStyle', 'Hidden', '-File', scriptPath,
  ], { detached: true, stdio: 'ignore', windowsHide: true })
  helper.unref()
}

export function buildGameRestartScript(root: string, scriptPath: string): string {
  const injector = path.join(root, 'injector', 'n1ssan-injector.exe')
  const dll = path.join(root, 'dll', 'n1ssan-dll.dll')

  const lines = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$logDirectory = Join-Path $env:LOCALAPPDATA "n1ssan\\logs"',
    'New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null',
    '$logPath = Join-Path $logDirectory "game-restart.log"',
    '"$(Get-Date -Format o) Restart requested: closing CS2 and starting it through Steam" | Out-File -LiteralPath $logPath -Encoding utf8',
    'Stop-Process -Name cs2 -Force -ErrorAction SilentlyContinue',
    '$deadline = (Get-Date).AddSeconds(20)',
    'while ((Get-Process -Name cs2 -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }',
    '$steam = $null',
    '$steamRoot = $null',
    "try { $steamRoot = (Get-ItemProperty -Path 'HKCU:\\Software\\Valve\\Steam' -Name SteamPath -ErrorAction Stop).SteamPath } catch { }",
    "if (-not $steamRoot) { try { $steamRoot = (Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\WOW6432Node\\Valve\\Steam' -Name InstallPath -ErrorAction Stop).InstallPath } catch { } }",
    'if ($steamRoot) {',
    '  $candidate = Join-Path $steamRoot "steam.exe"',
    '  if (Test-Path -LiteralPath $candidate) { $steam = $candidate }',
    '}',
    'if ($steam) {',
    "  Start-Process -FilePath $steam -ArgumentList '-applaunch 730 -allow_third_party_software'",
    '  "$(Get-Date -Format o) Started Steam app 730 with -allow_third_party_software" | Out-File -LiteralPath $logPath -Append -Encoding utf8',
    '} else {',
    "  Start-Process 'steam://rungameid/730//-allow_third_party_software'",
    '  "$(Get-Date -Format o) Started Steam URL steam://rungameid/730//-allow_third_party_software" | Out-File -LiteralPath $logPath -Append -Encoding utf8',
    '}',
    '$deadline = (Get-Date).AddMinutes(5)',
    'while (-not (Get-Process -Name cs2 -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }',
    'if (-not (Get-Process -Name cs2 -ErrorAction SilentlyContinue)) {',
    '  "$(Get-Date -Format o) CS2 did not start within 5 minutes" | Out-File -LiteralPath $logPath -Append -Encoding utf8',
    `  Remove-Item -LiteralPath ${psQuote(scriptPath)} -Force -ErrorAction SilentlyContinue`,
    '  exit 1',
    '}',
    '"$(Get-Date -Format o) CS2 process found; injector waits for the game window and home screen" | Out-File -LiteralPath $logPath -Append -Encoding utf8',
    `& ${psQuote(injector)} --dll ${psQuote(dll)} --wait 300 --quiet *>> $logPath`,
    '$injectorCode = $LASTEXITCODE',
    '"$(Get-Date -Format o) Injector finished with exit code $injectorCode" | Out-File -LiteralPath $logPath -Append -Encoding utf8',
    `Remove-Item -LiteralPath ${psQuote(scriptPath)} -Force -ErrorAction SilentlyContinue`,
  ]

  return lines.join('\r\n')
}

export async function scheduleGameRestart(): Promise<string> {
  const root = resolveInstallRoot()
  if (!root) {
    throw new ControlError('E_CONTROL_LAYOUT', 'The packaged n1ssan folder was not found next to the Bridge.')
  }

  const pid = await findCs2Pid()
  if (!pid) {
    throw new ControlError('E_GAME_NOT_FOUND', 'Counter-Strike 2 is not running. Start it first.')
  }

  const scriptPath = path.join(os.tmpdir(), `n1ssan-game-restart-${Date.now()}.ps1`)
  writeFileSync(scriptPath, buildGameRestartScript(root, scriptPath), 'utf8')

  const helper = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-WindowStyle', 'Hidden', '-File', scriptPath,
  ], { detached: true, stdio: 'ignore', windowsHide: true })
  helper.unref()

  return 'Restarting CS2 through Steam with -allow_third_party_software. n1ssan injects when the game is ready.'
}
