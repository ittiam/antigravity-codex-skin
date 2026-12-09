/**
 * 幽林深色 · 本地文件桥
 *
 * Input-efficiency file operations adapted from WhiteBr1ck/agy-powertools
 * (MIT License). The renderer cannot spawn processes or write files, so the
 * daemon exposes a token-guarded loopback RPC used only for pasted-text
 * persistence and explicit file actions.
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  enrichWorkspaceGit,
  listWorkspaceBranches,
  switchWorkspaceBranch,
  clearGitContextCache
} from './git-context.mjs';
import { createAccountsStore } from './agy/accounts.mjs';
import {
  scheduleRelaunchWithDebugPort,
  verifyRelaunchStarted,
  manualLaunchCommand
} from './agy/launcher.mjs';
import { isWslEnvironment } from './agy/wsl.mjs';

export const PASTE_FILE_MAX_BYTES = 32 * 1024 * 1024;
export const PASTE_COLLAPSE_MAX_BYTES = 1024 * 1024;
export const COMPOSER_OVERSIZED_THRESHOLD_BYTES = 20 * 1024 * 1024;
const MAX_BODY_BYTES = 48 * 1024 * 1024;
const MAX_PASTED_FILES = 50;
const MAX_PASTED_TOTAL_BYTES = 128 * 1024 * 1024;

const RUNNABLE_FILE_RE = /\.(?:exe|bat|cmd|com|msi|ps1|vbs|vbe|js|jse|wsf|wsh|scr|pif|lnk|reg|hta)$/i;
const CMD_UNSAFE_RE = /[\r\n"&|<>^%!]/;

export function decodeSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Returns a native `file:///c%3A/...` URI without a line/column anchor. */
export function normalizeFileUri(input) {
  let value = String(input || '').trim();
  if (!value) return '';
  if (/^file:\/\//i.test(value)) {
    const parsed = parseUriAnchor(value);
    value = parsed.uri;
    try {
      const url = new URL(value);
      if (url.protocol !== 'file:') return '';
      const host = (url.hostname || '').toLowerCase();
      if (host && host !== 'localhost') return '';
      const filePath = fileURLToPath(url);
      return pathToNativeFileUri(filePath);
    } catch {
      return '';
    }
  }
  if (!/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value)) return '';
  return pathToNativeFileUri(value);
}

export function pathToNativeFileUri(rawPath) {
  const input = String(rawPath || '').trim();
  if (!input) return '';
  if (/^file:\/\//i.test(input)) return normalizeFileUri(input);

  // UNC: \\server\share\file
  const unc = /^(?:\\\\|\/\/)([^\\/]+)[\\/](.*)$/.exec(input);
  if (unc) {
    const host = encodeURIComponent(unc[1].toLowerCase());
    const segments = unc[2].replace(/\\/g, '/').split('/').filter(Boolean).map(encodeURIComponent);
    return segments.length ? `file://${host}/${segments.join('/')}` : `file://${host}/`;
  }

  const normalized = input.replace(/\\/g, '/');
  const drive = /^([A-Za-z]):(?:\/(.*))?$/.exec(normalized);
  if (drive) {
    const letter = drive[1].toLowerCase();
    const segments = String(drive[2] || '').split('/').filter(Boolean).map(encodeURIComponent);
    return segments.length ? `file:///${letter}%3A/${segments.join('/')}` : `file:///${letter}%3A/`;
  }
  if (normalized.startsWith('/')) {
    const segments = normalized.split('/').filter(Boolean).map(encodeURIComponent);
    return segments.length ? `file:///${segments.join('/')}` : 'file:///';
  }
  return '';
}

export function fileUriToPath(input) {
  const value = String(input || '').trim();
  if (!value) throw new Error('文件路径无效');
  if (/^file:\/\//i.test(value)) {
    const parsed = parseUriAnchor(value);
    let url;
    try {
      url = new URL(parsed.uri);
    } catch {
      throw new Error('文件路径格式无效');
    }
    if (url.protocol !== 'file:') throw new Error('仅支持本地文件');
    const host = (url.hostname || '').toLowerCase();
    if (host && host !== 'localhost') throw new Error('仅支持本机文件');
    return fileURLToPath(url);
  }
  if (/^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/')) return path.resolve(value);
  throw new Error('仅支持绝对路径');
}

/**
 * Parses the line anchors Antigravity emits in file links:
 * `#L10`, `#L10:C2`, `#L10-L20`, `...:10:2`, and percent-encoded `%3A`.
 */
export function parseUriAnchor(input) {
  let value = String(input || '').trim();
  if (!value) return { uri: '', line: null, column: null };

  const hashIndex = value.indexOf('#');
  if (hashIndex >= 0) {
    const before = value.slice(0, hashIndex);
    const rawFragment = value.slice(hashIndex + 1);
    let fragment = rawFragment;
    try {
      fragment = decodeURIComponent(rawFragment);
    } catch {}
    const match = /^L(\d+)(?:(?::?C|:)(\d+))?(?:-L?\d+(?:(?::?C|:)\d+)?)?$/i.exec(fragment)
      || /^(\d+)(?:-\d+)?$/.exec(fragment);
    if (match) {
      const line = Number(match[1]);
      const column = match[2] ? Number(match[2]) : null;
      return {
        uri: before,
        line: Number.isInteger(line) && line > 0 ? line : null,
        column: Number.isInteger(column) && column > 0 ? column : null
      };
    }
    return { uri: value, line: null, column: null };
  }

  const queryIndex = value.indexOf('?');
  const pathPart = queryIndex >= 0 ? value.slice(0, queryIndex) : value;
  const queryPart = queryIndex >= 0 ? value.slice(queryIndex) : '';
  const slash = Math.max(pathPart.lastIndexOf('/'), pathPart.lastIndexOf('\\'));
  const base = pathPart.slice(slash + 1);
  const match = /^(.*?)(?::|%3a)(\d+)(?:(?::|%3a)(\d+))?(?:-(\d+))?$/i.exec(base);
  if (!match || !match[1]) return { uri: value, line: null, column: null };
  const line = Number(match[2]);
  const column = match[3] ? Number(match[3]) : null;
  if (!(Number.isInteger(line) && line > 0)) return { uri: value, line: null, column: null };
  return {
    uri: `${pathPart.slice(0, slash + 1)}${match[1]}${queryPart}`,
    line,
    column: Number.isInteger(column) && column > 0 ? column : null
  };
}

export function isWindowsRunnableFile(filePath) {
  return RUNNABLE_FILE_RE.test(String(filePath || ''));
}

function firstExisting(paths, exists = fs.existsSync) {
  for (const candidate of paths) {
    if (candidate && exists(candidate)) return candidate;
  }
  return '';
}

function findInPath(cliNames, { platform = process.platform, env = process.env, exists = fs.existsSync, winExeNames = [] } = {}) {
  const separator = platform === 'win32' ? ';' : ':';
  const dirs = String(env.PATH || env.Path || '').split(separator).map((item) => item.trim()).filter(Boolean);
  let cmdFallback = '';
  for (const dir of dirs) {
    for (const cli of cliNames) {
      if (platform === 'win32') {
        const exe = path.join(dir, `${cli}.exe`);
        if (exists(exe)) return exe;
        const cmd = firstExisting([path.join(dir, `${cli}.cmd`), path.join(dir, `${cli}.bat`)], exists);
        if (cmd) {
          for (const name of winExeNames) {
            const parent = firstExisting(
              [path.join(dir, '..', name), path.join(dir, '..', '..', '..', name)],
              exists
            );
            if (parent) return parent;
          }
          if (!cmdFallback) cmdFallback = cmd;
        }
      } else {
        const candidate = path.join(dir, cli);
        if (exists(candidate)) return candidate;
      }
    }
  }
  return cmdFallback;
}

let appCache = { at: 0, apps: [] };

export function discoverOpenWithApps({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  exists = fs.existsSync,
  refresh = false
} = {}) {
  if (!refresh && platform === process.platform && Date.now() - appCache.at < 60000) return appCache.apps;
  const editors = [];
  const terminals = [];
  const seen = new Set();
  const push = (list, item) => {
    if (!item?.id || seen.has(item.id)) return;
    seen.add(item.id);
    list.push(item);
  };

  if (platform === 'win32') {
    const specs = [
      { id: 'vscode', label: 'VS Code', style: 'vscode', exe: 'Code.exe', cli: ['code'], paths: [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'), env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'Microsoft VS Code', 'Code.exe')] },
      { id: 'vscode-insiders', label: 'VS Code Insiders', style: 'vscode', exe: 'Code - Insiders.exe', cli: ['code-insiders'], paths: [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code Insiders', 'Code - Insiders.exe')] },
      { id: 'cursor', label: 'Cursor', style: 'vscode', exe: 'Cursor.exe', cli: ['cursor'], paths: [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'cursor', 'Cursor.exe'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Cursor', 'Cursor.exe')] },
      { id: 'windsurf', label: 'Windsurf', style: 'vscode', exe: 'Windsurf.exe', cli: ['windsurf'], paths: [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Windsurf', 'Windsurf.exe')] },
      { id: 'trae', label: 'Trae', style: 'vscode', exe: 'Trae.exe', cli: ['trae'], paths: [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Trae', 'Trae.exe')] },
      { id: 'antigravity', label: 'Antigravity', style: 'vscode', exe: 'Antigravity.exe', cli: ['antigravity'], paths: [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Antigravity', 'Antigravity.exe')] },
      { id: 'zed', label: 'Zed', style: 'zed', exe: 'Zed.exe', cli: ['zed'], paths: [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Zed', 'Zed.exe')] },
      { id: 'sublime', label: 'Sublime Text', style: 'sublime', exe: 'sublime_text.exe', cli: ['subl'], paths: [env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'Sublime Text', 'sublime_text.exe'), env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'Sublime Text 3', 'sublime_text.exe')] },
      { id: 'notepadpp', label: 'Notepad++', style: 'notepadpp', exe: 'notepad++.exe', cli: ['notepad++'], paths: [env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'Notepad++', 'notepad++.exe'), env['PROGRAMFILES(X86)'] && path.join(env['PROGRAMFILES(X86)'], 'Notepad++', 'notepad++.exe')] }
    ];
    for (const spec of specs) {
      const command = firstExisting(spec.paths || [], exists)
        || findInPath(spec.cli, { platform, env, exists, winExeNames: [spec.exe] });
      if (command) push(editors, { id: spec.id, label: spec.label, kind: 'editor', style: spec.style, command });
    }

    const windowsApps = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe');
    const terminal = firstExisting([windowsApps], exists) || findInPath(['wt'], { platform, env, exists });
    if (terminal) push(terminals, { id: 'terminal', label: 'Terminal', kind: 'terminal', style: 'terminal-wt', command: terminal });
    const gitBash = firstExisting([
      env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'Git', 'git-bash.exe'),
      env['PROGRAMFILES(X86)'] && path.join(env['PROGRAMFILES(X86)'], 'Git', 'git-bash.exe'),
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Git', 'git-bash.exe')
    ], exists);
    if (gitBash) push(terminals, { id: 'git-bash', label: 'Git Bash', kind: 'terminal', style: 'terminal-gitbash', command: gitBash });
    const wsl = firstExisting([path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe')], exists);
    if (wsl) push(terminals, { id: 'wsl', label: 'WSL', kind: 'terminal', style: 'terminal-wsl', command: wsl });
  } else if (platform === 'darwin') {
    const apps = [
      ['vscode', 'VS Code', 'vscode', ['/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code']],
      ['cursor', 'Cursor', 'vscode', ['/Applications/Cursor.app/Contents/Resources/app/bin/cursor']],
      ['antigravity', 'Antigravity', 'vscode', ['/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity']],
      ['zed', 'Zed', 'zed', ['/Applications/Zed.app/Contents/MacOS/zed']],
      ['sublime', 'Sublime Text', 'sublime', ['/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl']]
    ];
    for (const [id, label, style, paths] of apps) {
      const command = firstExisting(paths, exists);
      if (command) push(editors, { id, label, kind: 'editor', style, command });
    }
    if (exists('/System/Applications/Utilities/Terminal.app')) {
      push(terminals, { id: 'terminal', label: 'Terminal', kind: 'terminal', style: 'terminal-mac', command: '/System/Applications/Utilities/Terminal.app' });
    }
  } else {
    const specs = [
      { id: 'vscode', label: 'VS Code', style: 'vscode', cli: ['code'], paths: [path.join(home, '.local', 'bin', 'code'), '/usr/bin/code', '/usr/local/bin/code', '/snap/bin/code'] },
      { id: 'cursor', label: 'Cursor', style: 'vscode', cli: ['cursor'], paths: [path.join(home, '.local', 'bin', 'cursor'), '/usr/local/bin/cursor'] },
      { id: 'zed', label: 'Zed', style: 'zed', cli: ['zed'], paths: [path.join(home, '.local', 'bin', 'zed'), '/usr/local/bin/zed'] },
      { id: 'sublime', label: 'Sublime Text', style: 'sublime', cli: ['subl'], paths: ['/usr/bin/subl', '/snap/bin/subl'] }
    ];
    for (const spec of specs) {
      const command = firstExisting(spec.paths, exists) || findInPath(spec.cli, { platform, env, exists });
      if (command) push(editors, { id: spec.id, label: spec.label, kind: 'editor', style: spec.style, command });
    }
    for (const [id, label, cli] of [['terminal', 'Terminal', ['gnome-terminal', 'konsole', 'x-terminal-emulator']], ['kitty', 'Kitty', ['kitty']]]) {
      const command = findInPath(cli, { platform, env, exists });
      if (command) push(terminals, { id, label, kind: 'terminal', style: 'terminal-linux', command });
    }
  }

  const apps = [
    ...editors,
    { id: 'default', label: 'Default app', kind: 'system', style: 'default', command: '' },
    { id: 'explorer', label: platform === 'darwin' ? 'Finder' : 'File Explorer', kind: 'system', style: 'explorer', command: '' },
    ...terminals
  ];
  if (platform === process.platform) appCache = { at: Date.now(), apps };
  return apps;
}

function resolveExisting(filePath) {
  let resolved;
  try {
    resolved = fs.realpathSync(filePath);
  } catch {
    throw new Error('文件或文件夹不存在');
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile() && !stat.isDirectory()) throw new Error('不支持的文件类型');
  return { path: resolved, stat };
}

function spawnDetached(command, args, options = {}) {
  const child = spawn(command, args, { detached: true, stdio: 'ignore', ...options });
  child.on('error', () => {});
  child.unref();
  return child;
}

export async function openLocalFile(uri, { action = 'open', platform = process.platform } = {}) {
  if (action !== 'open' && action !== 'reveal') throw new Error('不支持的文件操作');
  const { path: filePath, stat } = resolveExisting(fileUriToPath(uri));
  if (action === 'open' && platform === 'win32' && !stat.isDirectory() && isWindowsRunnableFile(filePath)) {
    throw new Error('该文件类型可能直接执行，已拦截；请使用“打开所在文件夹”');
  }
  if (platform === 'win32') {
    const normalized = /^[A-Za-z]:[\\/]/.test(filePath) ? filePath.replace(/\//g, '\\') : filePath;
    const args = action === 'reveal'
      ? [`/select,"${normalized.replace(/\\+$/, '').replace(/"/g, '')}"`]
      : [normalized];
    spawnDetached('explorer.exe', args, {
      windowsVerbatimArguments: action === 'reveal'
    });
  } else if (platform === 'darwin') {
    spawnDetached('open', action === 'reveal' ? ['-R', filePath] : [filePath]);
  } else {
    spawnDetached('xdg-open', [action === 'reveal' && !stat.isDirectory() ? path.dirname(filePath) : filePath]);
  }
  return { ok: true, path: filePath };
}

export async function openFileWithApp(uri, appId, { line = null, column = null, platform = process.platform } = {}) {
  const id = String(appId || '').trim();
  if (!id || id === 'default') return { ...(await openLocalFile(uri, { action: 'open', platform })), appId: 'default' };
  if (id === 'explorer') return { ...(await openLocalFile(uri, { action: 'reveal', platform })), appId: 'explorer' };

  const app = discoverOpenWithApps({ platform }).find((item) => item.id === id);
  if (!app?.command) throw new Error('未检测到所选应用');
  const { path: filePath, stat } = resolveExisting(fileUriToPath(uri));
  const targetLine = Number.isInteger(Number(line)) && Number(line) > 0 ? Number(line) : null;
  const targetColumn = Number.isInteger(Number(column)) && Number(column) > 0 ? Number(column) : null;
  const isDirectory = stat.isDirectory();
  const targetDir = isDirectory ? filePath : path.dirname(filePath);
  let command = app.command;
  let args = [filePath];
  const spawnOptions = { cwd: undefined, windowsHide: app.kind !== 'terminal', windowsVerbatimArguments: false };

  if (app.style === 'vscode') {
    args = isDirectory ? [filePath] : targetLine ? ['-g', `${filePath}:${targetLine}:${targetColumn || 1}`] : [filePath];
  } else if (app.style === 'zed' || app.style === 'sublime') {
    args = isDirectory ? [filePath] : [targetLine ? `${filePath}:${targetLine}${targetColumn ? `:${targetColumn}` : ''}` : filePath];
  } else if (app.style === 'notepadpp') {
    args = isDirectory ? [filePath] : [...(targetLine ? [`-n${targetLine}`, ...(targetColumn ? [`-c${targetColumn}`] : [])] : []), filePath];
  } else if (app.style === 'terminal-wt') {
    args = ['-d', targetDir];
  } else if (app.style === 'terminal-gitbash') {
    args = [`--cd=${targetDir}`];
  } else if (app.style === 'terminal-wsl') {
    args = ['--cd', targetDir];
  } else if (app.style === 'terminal-mac') {
    command = 'open';
    args = ['-a', app.command, targetDir];
  } else if (app.style === 'terminal-linux') {
    spawnOptions.cwd = targetDir;
    args = [];
  }

  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)) {
    if (CMD_UNSAFE_RE.test(command) || args.some((arg) => CMD_UNSAFE_RE.test(arg))) {
      throw new Error('当前路径包含批处理敏感字符，已拦截；请使用“打开所在文件夹”');
    }
    const commandLine = [command, ...args].map((arg) => `"${arg}"`).join(' ');
    args = ['/d', '/s', '/c', `"${commandLine}"`];
    command = process.env.ComSpec || 'cmd.exe';
    spawnOptions.windowsVerbatimArguments = true;
  }

  spawnDetached(command, args, spawnOptions);
  return { ok: true, path: filePath, appId: app.id, label: app.label, line: targetLine, column: targetColumn };
}

function runProcess(command, args, options = {}, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let stderr = '';
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    let child;
    try {
      child = spawn(command, args, { ...options, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (error) {
      finish({ status: -1, error });
      return;
    }
    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ status: -1, error: new Error('操作超时') });
    }, timeoutMs);
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 2048) stderr += String(chunk);
    });
    child.on('error', (error) => finish({ status: -1, error, stderr }));
    child.on('close', (code) => finish({ status: code ?? 0, error: null, stderr }));
  });
}

export async function copyLocalFile(uri, { platform = process.platform } = {}) {
  const { path: filePath } = resolveExisting(fileUriToPath(uri));
  let result;
  if (platform === 'win32') {
    const shell = firstExisting([
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
    ]) || 'powershell.exe';
    result = await runProcess(shell, [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Set-Clipboard -LiteralPath $env:AG_FOREST_CLIPBOARD_PATH'
    ], {
      windowsHide: true,
      env: { ...process.env, AG_FOREST_CLIPBOARD_PATH: filePath }
    });
  } else if (platform === 'darwin') {
    result = await runProcess('osascript', [
      '-e',
      'set the clipboard to (POSIX file (system attribute "AG_FOREST_CLIPBOARD_PATH"))'
    ], { env: { ...process.env, AG_FOREST_CLIPBOARD_PATH: filePath } });
  } else {
    result = await runProcess('wl-copy', ['--type', 'text/uri-list'], {}, 8000);
    if (result.status !== 0) result = await runProcess('xclip', ['-selection', 'clipboard', '-t', 'text/uri-list']);
  }
  if (result?.error || result?.status !== 0) {
    throw new Error(result?.stderr?.trim() || result?.error?.message || '复制文件失败');
  }
  return { ok: true, path: filePath };
}

// “另存为”复制文件到下载目录；重名时追加 (2)、(3) 序号，避免覆盖既有文件。
export async function saveLocalFileAs(uri, { platform = process.platform, home = os.homedir() } = {}) {
  if (platform !== 'win32' && platform !== 'darwin') {
    throw new Error('当前平台暂不支持另存为');
  }
  const { path: filePath, stat } = resolveExisting(fileUriToPath(uri));
  if (!stat.isFile()) throw new Error('仅支持将文件另存为副本');
  const downloads = path.join(home, 'Downloads');
  let targetDir = downloads;
  try {
    await fsp.mkdir(downloads, { recursive: true });
  } catch {
    targetDir = home;
  }
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext);
  let target = path.join(targetDir, `${base}${ext}`);
  for (let i = 2; fs.existsSync(target); i += 1) {
    target = path.join(targetDir, `${base} (${i})${ext}`);
  }
  await fsp.copyFile(filePath, target);
  return { ok: true, path: target };
}

const ATTACH_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp'],
  ['.pdf', 'application/pdf'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.doc', 'application/msword'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.xls', 'application/vnd.ms-excel'],
  ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['.ppt', 'application/vnd.ms-powerpoint']
]);

export async function readLocalFileForAttach(uri, { maxBytes = 10 * 1024 * 1024 } = {}) {
  const { path: filePath, stat } = resolveExisting(fileUriToPath(uri));
  const name = path.basename(filePath);
  if (stat.isDirectory()) {
    return {
      ok: true,
      mode: 'mention',
      kind: 'directory',
      uri: pathToNativeFileUri(filePath),
      path: filePath,
      name,
      isDirectory: true
    };
  }
  const mimeType = ATTACH_TYPES.get(path.extname(filePath).toLowerCase());
  if (mimeType && stat.size <= maxBytes) {
    const bytes = await fsp.readFile(filePath);
    return {
      ok: true,
      mode: 'media',
      base64: bytes.toString('base64'),
      mimeType,
      name,
      path: filePath
    };
  }
  return {
    ok: true,
    mode: 'mention',
    kind: 'file',
    uri: pathToNativeFileUri(filePath),
    path: filePath,
    name,
    isDirectory: false
  };
}

let pasteTail = Promise.resolve();

async function prunePastedFiles(dir, keepName, keepBytes) {
  let names = [];
  try {
    names = await fsp.readdir(dir);
  } catch {
    return;
  }
  const entries = [];
  for (const name of names) {
    if (!name.endsWith('.txt')) continue;
    const filePath = path.join(dir, name);
    try {
      const stat = await fsp.stat(filePath);
      entries.push({ name, path: filePath, size: stat.size, mtimeMs: stat.mtimeMs });
    } catch {}
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let total = keepBytes;
  let count = 1;
  for (const entry of entries) {
    if (entry.name === keepName) continue;
    if (count < MAX_PASTED_FILES && total + entry.size <= MAX_PASTED_TOTAL_BYTES) {
      total += entry.size;
      count++;
      continue;
    }
    try {
      await fsp.unlink(entry.path);
    } catch {}
  }
}

export async function savePastedText(base64, { dataDir } = {}) {
  if (
    typeof base64 !== 'string' ||
    !base64.length ||
    base64.length > Math.ceil(PASTE_FILE_MAX_BYTES / 3) * 4 ||
    base64.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)
  ) {
    throw new Error('粘贴文本内容无效或超过 32 MiB');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length || bytes.length > PASTE_FILE_MAX_BYTES) {
    throw new Error('粘贴文本内容无效或超过 32 MiB');
  }
  const resolvedDataDir = dataDir || path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'AntigravityForestSkin',
    'data'
  );
  const dir = path.join(resolvedDataDir, 'pasted-text');
  const name = `pasted-${crypto.randomUUID()}.txt`;
  const filePath = path.resolve(dir, name);
  const save = pasteTail.then(async () => {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    await fsp.writeFile(filePath, bytes, { flag: 'wx', mode: 0o600 });
    await prunePastedFiles(dir, name, bytes.length);
  });
  pasteTail = save.catch(() => {});
  await save;
  return {
    ok: true,
    mode: 'mention',
    kind: 'file',
    uri: pathToNativeFileUri(filePath),
    path: filePath,
    name
  };
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'content-type, x-ag-forest-token',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
  });
  response.end(body);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求内容过大'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

// 把页面传来的 workspace file URI（或纯路径）转成 git-context 需要的
// { workspaces: [{ path, name }] } 结构；目录不存在时保留路径，让
// inspectWorkspaceGit 把仓库标记为 missing 而不是直接失败。
function gitWorkspaceSource(payload) {
  const uris = Array.isArray(payload?.workspaceUris) ? payload.workspaceUris : [];
  const workspaces = [];
  for (const uri of uris) {
    try {
      const rawPath = fileUriToPath(uri);
      if (!rawPath) continue;
      workspaces.push({ path: path.resolve(rawPath), name: path.basename(rawPath) });
    } catch (e) {
      // 单个目录转换失败只跳过该目录
    }
  }
  if (workspaces.length) return { workspaces };
  // git.branches / git.switch 可能只带 workspacePath（已解析的仓库路径）
  const single = String(payload?.workspacePath || '').trim();
  if (single) {
    return { workspaces: [{ path: path.resolve(single), name: path.basename(single) }] };
  }
  return null;
}

// 账号 RPC 分发：与 agy-powertools native-host 的 accounts.* 通道一一对应。
// switch/completeAdd 持互斥锁（切换中的第二次请求直接拒绝），sync/refresh 共用串行队列。
async function handleAccountsRpc(method, payload, { store, runSwitchExclusive }) {
  if (method === 'accounts.list') {
    return await (store.listAsync?.() ?? store.list());
  }
  if (method === 'accounts.syncActive') {
    return await runSwitchExclusive(() =>
      store.syncActiveAsync?.(payload.snapshot) ?? store.syncActive(payload.snapshot)
    );
  }
  if (method === 'accounts.prepareAdd') {
    return await runSwitchExclusive(() => store.prepareAdd({ pendingAlias: payload.pendingAlias }), { waitForRelaunch: true });
  }
  if (method === 'accounts.completeAdd') {
    return await runSwitchExclusive(() => store.completeAdd({
      email: payload.email,
      prevEmail: payload.prevEmail,
      prevCredHash: payload.prevCredHash,
      prevRefreshHash: payload.prevRefreshHash,
      triggerRelaunch: payload.relaunch !== false
    }), { switchRequest: true });
  }
  if (method === 'accounts.switch') {
    return await runSwitchExclusive(() => store.switchAccount(payload.accountId, {
      auto: payload.auto === true,
      triggerRelaunch: payload.relaunch !== false
    }), { switchRequest: true });
  }
  if (method === 'accounts.rename') {
    return await runSwitchExclusive(() => store.renameAccount(payload.accountId, payload.alias));
  }
  if (method === 'accounts.setNote') {
    return await runSwitchExclusive(() => store.setAccountNote(payload.accountId, payload.note));
  }
  if (method === 'accounts.setDisabled') {
    return await runSwitchExclusive(() => store.setDisabled(payload.accountId, payload.disabled));
  }
  if (method === 'accounts.reorder') {
    return await runSwitchExclusive(() => store.reorderAccounts(payload.orderedIds));
  }
  if (method === 'accounts.refreshCredentials') {
    return await runSwitchExclusive(() =>
      store.refreshCredentialsAsync?.({ accountId: payload.accountId || '' })
      ?? store.refreshCredentials({ accountId: payload.accountId || '' })
    );
  }
  if (method === 'accounts.refreshLocalQuotas') {
    return await runSwitchExclusive(() => store.refreshLocalQuotas({ accountId: payload.accountId || '' }));
  }
  if (method === 'accounts.remove') {
    return await runSwitchExclusive(() => store.removeAccount(payload.accountId));
  }
  throw new Error('不支持的操作');
}

async function handleRpc(request, response, token, dataDir, accountsCtx = null) {
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'content-type, x-ag-forest-token',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Max-Age': '600'
    });
    response.end();
    return;
  }
  if (request.method !== 'POST') {
    sendJson(response, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  if (request.headers['x-ag-forest-token'] !== token) {
    sendJson(response, 403, { ok: false, error: 'Forbidden' });
    return;
  }
  let payload;
  try {
    payload = JSON.parse(await readBody(request));
  } catch (error) {
    sendJson(response, 400, { ok: false, error: String(error?.message || '请求格式无效') });
    return;
  }
  const method = String(payload?.method || '');
  try {
    let result;
    if (method === 'file.savePastedText') {
      result = await savePastedText(payload.base64, { dataDir });
    } else if (method === 'file.openWithList') {
      result = { ok: true, apps: discoverOpenWithApps() };
    } else if (method === 'file.openWith') {
      result = await openFileWithApp(payload.uri, payload.appId, { line: payload.line, column: payload.column });
    } else if (method === 'file.open') {
      result = await openLocalFile(payload.uri, { action: 'open' });
    } else if (method === 'file.reveal') {
      result = await openLocalFile(payload.uri, { action: 'reveal' });
    } else if (method === 'file.copy') {
      result = await copyLocalFile(payload.uri);
    } else if (method === 'file.saveAs') {
      result = await saveLocalFileAs(payload.uri);
    } else if (method === 'file.path') {
      result = { ok: true, path: resolveExisting(fileUriToPath(payload.uri)).path };
    } else if (method === 'file.attach') {
      result = await readLocalFileForAttach(payload.uri);
    } else if (method === 'git.context') {
      const ws = gitWorkspaceSource(payload);
      result = ws
        ? { ok: true, workspace: await enrichWorkspaceGit(ws, { enabled: true, force: payload.force === true }) }
        : { ok: true, workspace: null };
    } else if (method === 'git.branches') {
      const ws = gitWorkspaceSource(payload);
      const enriched = ws ? await enrichWorkspaceGit(ws, { enabled: true, force: true }) : null;
      const targetPath = enriched?.git?.path || enriched?.path || '';
      result = targetPath
        ? { ok: true, ...(await listWorkspaceBranches(targetPath, { enabled: true, gitRootPath: enriched?.git?.gitRootPath || '' })) }
        : { ok: false, code: 'NOT_A_GIT_REPO', branches: [] };
    } else if (method === 'git.switch') {
      const ws = gitWorkspaceSource(payload);
      const enriched = ws ? await enrichWorkspaceGit(ws, { enabled: true, force: true }) : null;
      const targetPath = enriched?.git?.path || enriched?.path || '';
      const branch = String(payload.branch || '').trim();
      const res = targetPath
        ? await switchWorkspaceBranch(targetPath, branch, { enabled: true, gitRootPath: enriched?.git?.gitRootPath || '' })
        : { ok: false, code: 'NOT_A_GIT_REPO', error: 'Repository unavailable' };
      const refreshed = res.ok && ws
        ? await enrichWorkspaceGit(ws, { enabled: true, force: true })
        : enriched;
      result = {
        ok: Boolean(res.ok),
        branch: res.branch || branch,
        ...(res.ok ? {} : { code: res.code, error: res.error, checkedOutPath: res.checkedOutPath }),
        workspace: refreshed || null
      };
    } else if (method === 'git.openFolder') {
      result = await openLocalFile(payload.path || payload.uri, { action: 'open' });
    } else if (method.startsWith('accounts.')) {
      if (!accountsCtx) throw new Error('账号库不可用');
      result = await handleAccountsRpc(method, payload, accountsCtx);
    } else {
      throw new Error('不支持的操作');
    }
    sendJson(response, 200, result);
  } catch (error) {
    sendJson(response, 400, { ok: false, error: String(error?.message || error || '操作失败') });
  }
}

export async function startFileBridge({ dataDir, log = () => {} } = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  const resolvedDataDir = dataDir || path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'AntigravityForestSkin',
    'data'
  );
  // 账号切换库（移植自 agy-powertools native-host）：凭据存系统钥匙串，切换走
  // 延迟重启（先等 Antigravity 退出再由 relaunch-worker 写凭据并拉起）。
  const platform = process.platform;
  const env = process.env;
  const home = os.homedir();
  const wsl = isWslEnvironment({ platform, env });
  // repo 根目录：launcher 以它定位 scripts/relaunch-worker.mjs（不能用 launcher 自身的
  // 默认推导，那是 daemon/agy 的两级父目录）。
  const pluginDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  let switchRequested = false;
  let relaunchPendingUntil = 0;
  let switchTail = Promise.resolve();
  const switchBusyError = () => new Error('正在切换账号或重启 Antigravity，请稍候');
  const runSwitchExclusive = (operation, { switchRequest = false, waitForRelaunch = switchRequest } = {}) => {
    if (switchRequest && switchRequested) return Promise.reject(switchBusyError());
    if (switchRequest) switchRequested = true;
    const run = switchTail.then(() => {
      if (waitForRelaunch && Date.now() < relaunchPendingUntil) throw switchBusyError();
      return operation();
    }).finally(() => {
      if (switchRequest) switchRequested = false;
    });
    switchTail = run.catch(() => {});
    return run;
  };
  const runRelaunch = async (opts = {}) => {
    const scheduled = scheduleRelaunchWithDebugPort({
      dataDir: resolvedDataDir, home, env, platform, wsl, pluginDir, ...opts
    });
    const verified = await verifyRelaunchStarted(scheduled, { dataDir: resolvedDataDir });
    if (!verified?.scheduled || verified?.manualRestartRequired) {
      let manualCommand = '';
      try {
        manualCommand = manualLaunchCommand({ home, env, platform, wsl })
          || (verified?.target ? `"${verified.target}" --remote-debugging-port=0` : '');
      } catch {}
      return {
        ...(verified || {}),
        scheduled: false,
        confirmed: false,
        manualRestartRequired: true,
        reason: verified?.reason || 'relaunch-blocked',
        manualCommand
      };
    }
    relaunchPendingUntil = Date.now() + 10000;
    return verified;
  };
  let accounts = null;
  try {
    accounts = createAccountsStore(resolvedDataDir, { platform, env, home, wsl, relaunch: runRelaunch });
  } catch (error) {
    log(`accounts store unavailable: ${error?.message || error}`);
  }
  const accountsCtx = accounts ? { store: accounts, runSwitchExclusive } : null;

  const server = http.createServer((request, response) => {
    handleRpc(request, response, token, resolvedDataDir, accountsCtx).catch((error) => {
      try {
        sendJson(response, 500, { ok: false, error: String(error?.message || error) });
      } catch {}
    });
  });
  server.keepAliveTimeout = 5000;
  server.headersTimeout = 6000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = server.address().port;
  log(`file bridge 127.0.0.1:${port}`);
  return {
    port,
    token,
    dataDir: resolvedDataDir,
    close() {
      return new Promise((resolve) => {
        try {
          server.closeAllConnections?.();
          server.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
  };
}
