// 移植自上游 src/server/config/dsh-overlay.ts（1:1 语义）。
// 上游用 js-yaml：读取方向改为最小手写 YAML 子集解析器（仅覆盖 cordis.patch.yml 实际用到的块级映射/序列、
// 普通与引号标量、!!js 标签），写入方向为最小 emitter（键序、缩进、引号规则与 js-yaml dump 对齐）。
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * @typedef {object} DshOverlayResult
 * @property {string} [overlayPath]
 * @property {string} hash
 * @property {string[]} providerIds
 * @property {string[]} sourceProfiles
 */

const TARGET_LLM_ROW_IDS = new Set(['llm-pi-ai', 'llm-deepseek', 'llm-deepseek-account']);
const SIBLING_PROFILES = ['tui', 'qq', 'desktop', 'web'];

const JS_EXPR_MARKER = '__dshJsExpr';

function isJsMarker(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      value[JS_EXPR_MARKER] === true,
  );
}

function stripJsMarkers(value) {
  if (isJsMarker(value)) return undefined;
  if (Array.isArray(value)) {
    const cleaned = value.map(stripJsMarkers).filter((item) => item !== undefined);
    return cleaned;
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const cleaned = stripJsMarkers(v);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    return out;
  }
  return value;
}

/**
 * @param {import('./types.mjs').AgentConfig} config
 * @returns {boolean}
 */
export function isDshAcpCommand(config) {
  if (config.protocol !== 'acp') return false;
  if (config.args.some((arg) => arg === '--patch' || arg.startsWith('--patch='))) {
    return false;
  }
  const baseName = path
    .basename(config.command.trim())
    .replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
    .toLowerCase();
  return config.id === 'dsh' || baseName === 'dsh';
}

/**
 * @param {string[]} args
 * @returns {string}
 */
export function resolveDshTargetProfile(args) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (!a) continue;
    if (a === '--profile' && args[i + 1]) {
      return args[i + 1];
    }
    if (a.startsWith('--profile=')) {
      return a.slice('--profile='.length);
    }
  }
  return 'acp';
}

// ---------- 最小 YAML 读取子集 ----------

/** @returns {string|{[k:string]:unknown}} !!js 标签按上游 schema 一律构造为 js 标记对象 */
function jsTagValue() {
  return { [JS_EXPR_MARKER]: true };
}

function parseScalar(raw) {
  const text = raw.trim();
  if (text === '' || text === '~' || text === 'null') return null;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  if (
    (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
  ) {
    const inner = text.slice(1, -1);
    return text.startsWith('"')
      ? inner.replace(/\\(["\\nt])/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c))
      : inner.replace(/''/g, "'");
  }
  // 内联流式序列（测试 fixture 中 !!js 标签后的值）。
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim();
    if (!inner) return [];
    return inner
      .split(/,(?![^\[]*\])/)
      .map((item) => parseScalar(item))
      .filter((item) => item !== null);
  }
  return text;
}

function indentOf(line) {
  const match = line.match(/^(\s*)\S/);
  return match ? match[1].length : 0;
}

function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * 解析 YAML 块级结构子集：映射 / 序列 / 标量，含 !!js 标签与内联流式序列。
 * @param {string[]} lines
 * @param {number} start
 * @param {number} indent
 * @returns {[unknown, number]}
 */
function parseBlock(lines, start, indent) {
  let i = start;
  while (i < lines.length && (lines[i].trim() === '' || indentOf(lines[i]) < indent)) i += 1;
  if (i >= lines.length) return [null, i];
  const cur = lines[i];
  const curIndent = indentOf(cur);
  if (curIndent !== indent) return [null, i];

  if (cur.trimStart().startsWith('- ') || cur.trim() === '-') {
    const items = [];
    while (i < lines.length) {
      const line = lines[i];
      if (line.trim() === '') {
        i += 1;
        continue;
      }
      const ind = indentOf(line);
      if (ind !== curIndent || !line.trimStart().startsWith('-')) break;
      const rest = line.slice(ind + (line.startsWith(`${' '.repeat(ind)}- `) ? 2 : 1));
      if (rest.trim() === '') {
        i += 1;
        const [value, next] = parseBlock(lines, i, curIndent + 1);
        items.push(value);
        i = next;
      } else if (rest.includes(':')) {
        // 行内首键：把它当作缩进 +2 的映射首行继续解析
        lines[i] = `${' '.repeat(ind + 2)}${rest}`;
        const [value, next] = parseBlock(lines, i, ind + 2);
        items.push(value);
        i = next;
      } else {
        items.push(parseScalar(stripComment(rest)));
        i += 1;
      }
    }
    return [items, i];
  }

  // 映射
  const map = {};
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const ind = indentOf(line);
    if (ind !== indent) break;
    const content = stripComment(line);
    const keyMatch = content.match(/^(\s*)(?:"([^"]*)"|'([^']*)'|([^:\s][^:]*)):(?:\s+(.*))?$/);
    if (!keyMatch) {
      i += 1;
      continue;
    }
    const key = (keyMatch[2] ?? keyMatch[3] ?? keyMatch[4]).trim();
    let rest = (keyMatch[5] ?? '').trim();
    i += 1;
    if (rest.startsWith('!!js')) {
      // 上游 DSH_YAML_SCHEMA：!!js（任意 kind）均构造为 js 标记对象
      map[key] = jsTagValue();
      continue;
    }
    if (rest === '' || rest === '|' || rest === '>') {
      const [value, next] = parseBlock(lines, i, indent + 1);
      // 缩进相同但下一项是更深块的情形（如序列嵌在键下）
      if (value === null && next === i) {
        const [value2, next2] = parseBlock(lines, i, indent + 2);
        if (next2 > i) {
          map[key] = value2;
          i = next2;
        } else {
          map[key] = null;
        }
      } else {
        map[key] = value;
        i = next;
      }
    } else {
      map[key] = parseScalar(rest);
    }
  }
  return [map, i];
}

/**
 * 最小 YAML 解析：仅支持目标 fixture 用到的块级结构。
 * @param {string} text
 * @returns {unknown}
 */
function loadYamlMinimal(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const [value] = parseBlock(lines, 0, 0);
  return value;
}

// ---------- 最小 YAML emitter（对齐 js-yaml dump 输出） ----------

function needsQuoting(text) {
  if (text === '') return true;
  if (/^(?:~|null|true|false|yes|no|on|off|-?\d+(?:\.\d+)?)$/i.test(text)) return true;
  if (/^[\s]|[\s]$|[^\x20-\x7e\u4e00-\u9fff]/.test(text)) return true;
  if (/^[#\-?*&!|>'"%@`,:[\]{}]/.test(text)) return true;
  if (/(?:^|\s)#/.test(text) || /:\s/.test(text) || /[\[\]{}]/.test(text)) return true;
  return false;
}

function scalarToYaml(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const text = String(value);
  return needsQuoting(text) ? `'${text.replace(/'/g, "''")}'` : text;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @param {number} pad 当前层级的基础缩进空格数
 * @param {boolean} dash 首行是否带 `- ` 前缀（序列项）
 * @returns {string[]}
 */
function emitValue(value, pad, dash) {
  const spaces = ' '.repeat(pad);
  if (value === null || value === undefined) return ['null'];
  if (Array.isArray(value)) {
    if (value.length === 0) return ['[]'];
    const out = [];
    for (const item of value) {
      if (isPlainObject(item) || Array.isArray(item)) {
        out.push(...emitValue(item, pad, true));
      } else {
        out.push(`${spaces}- ${scalarToYaml(item)}`);
      }
    }
    return out;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) return ['{}'];
    const out = [];
    let first = true;
    for (const key of keys) {
      const v = value[key];
      const prefix = first && dash ? `${spaces}- ` : dash ? ' '.repeat(pad + 2) : spaces;
      if (isPlainObject(v) || Array.isArray(v)) {
        out.push(`${prefix}${key}:`);
        // 序列项下的映射键在 pad+2 列，嵌套内容再缩进 2 格
        const nestedPad = dash ? pad + 4 : pad + 2;
        out.push(...emitValue(v, nestedPad, false));
      } else {
        out.push(`${prefix}${key}: ${scalarToYaml(v)}`);
      }
      first = false;
    }
    return out;
  }
  return [scalarToYaml(value)];
}

function dumpYamlMinimal(value) {
  return `${emitValue(value, 0, false).join('\n')}\n`;
}

async function atomicWriteText(filePath, text) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  await writeFile(tmpPath, text, 'utf8');
  await rename(tmpPath, filePath);
}

/**
 * @param {object} options
 * @param {string} options.dataDir
 * @param {string} [options.dshHome]
 * @param {string} [options.targetProfile]
 * @returns {Promise<DshOverlayResult>}
 */
export async function buildDshLlmOverlay(options) {
  const dshHome = path.resolve(
    options.dshHome ??
      (process.env.DSH_HOME && process.env.DSH_HOME.trim()
        ? process.env.DSH_HOME.trim()
        : path.join(os.homedir(), '.dsh')),
  );
  const targetProfile = (options.targetProfile ?? 'acp').toLowerCase();

  const mergedPiAiProviders = {};
  let piAiRowName = '@deepseek-ai/dsh-llm-pi-ai';
  let hasPiAi = false;

  const latestOtherRows = new Map();
  const sourceProfiles = [];

  for (const profile of SIBLING_PROFILES) {
    if (profile.toLowerCase() === targetProfile) continue;
    const patchPath = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml');
    if (!existsSync(patchPath)) continue;

    let parsed;
    try {
      const content = await readFile(patchPath, 'utf8');
      parsed = loadYamlMinimal(content);
    } catch (error) {
      process.stderr.write(
        `[agent-commander] Failed to parse DSH patch ${patchPath}: ${
          error instanceof Error ? error.message : String(error)
        }\n`,
      );
      continue;
    }

    if (!Array.isArray(parsed)) continue;

    let profileContributed = false;
    for (const rawRow of parsed) {
      if (!rawRow || typeof rawRow !== 'object') continue;
      const row = rawRow;
      const id = typeof row.id === 'string' ? row.id : '';
      if (!TARGET_LLM_ROW_IDS.has(id)) continue;

      const cleanedConfig = stripJsMarkers(row.config);
      if (
        !cleanedConfig ||
        typeof cleanedConfig !== 'object' ||
        Array.isArray(cleanedConfig) ||
        Object.keys(cleanedConfig).length === 0
      ) {
        continue;
      }

      if (id === 'llm-pi-ai') {
        const cfgObj = cleanedConfig;
        const providers = cfgObj.providers;
        if (providers && typeof providers === 'object' && !Array.isArray(providers)) {
          if (typeof row.name === 'string' && row.name) {
            piAiRowName = row.name;
          }
          for (const [providerId, providerCfg] of Object.entries(providers)) {
            if (providerCfg && typeof providerCfg === 'object' && !Array.isArray(providerCfg)) {
              mergedPiAiProviders[providerId] = providerCfg;
              hasPiAi = true;
              profileContributed = true;
            }
          }
        }
      } else {
        const entry = {
          id,
          ...(typeof row.name === 'string' && row.name ? { name: row.name } : {}),
          config: cleanedConfig,
        };
        latestOtherRows.set(id, entry);
        profileContributed = true;
      }
    }

    if (profileContributed) {
      sourceProfiles.push(profile);
    }
  }

  const outputRows = [];
  const providerIds = Object.keys(mergedPiAiProviders);

  if (hasPiAi && providerIds.length > 0) {
    outputRows.push({
      id: 'llm-pi-ai',
      name: piAiRowName,
      config: {
        providers: mergedPiAiProviders,
      },
    });
  }

  for (const rowId of ['llm-deepseek', 'llm-deepseek-account']) {
    const row = latestOtherRows.get(rowId);
    if (row) {
      outputRows.push(row);
    }
  }

  if (outputRows.length === 0) {
    return {
      hash: 'empty',
      providerIds: [],
      sourceProfiles: [],
    };
  }

  const yamlText = `# Auto-generated by agent-commander from DSH profiles (${sourceProfiles.join(', ')})\n${dumpYamlMinimal(outputRows)}`;
  const hash = createHash('sha256').update(yamlText).digest('hex');
  const overlayPath = path.join(options.dataDir, 'dsh-llm-overlay.yml');
  await atomicWriteText(overlayPath, yamlText);

  return {
    overlayPath,
    hash,
    providerIds,
    sourceProfiles,
  };
}
