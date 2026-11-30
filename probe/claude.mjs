// One question, one headless Claude Code call. The CLI signs in with the
// Claude plan's own token (CLAUDE_CODE_OAUTH_TOKEN), so a probe draws on the
// plan's usage allowance and adds no API bill.

import { spawn } from 'node:child_process';

export const CLI = process.env.SUNDIAL_CLI || 'claude';

export function buildArgs({ prompt, model, effort, systemPrompt, flags = [] }) {
  // The prompt goes first. --tools takes a list, so a bare word placed after
  // it would be read as a tool name; an option after it ends the list.
  const args = ['-p', prompt, '--output-format', 'json', '--model', model];
  if (effort) args.push('--effort', effort);
  if (systemPrompt) args.push('--system-prompt', systemPrompt);
  args.push('--tools', '');
  args.push(...flags);
  return args;
}

export function childEnv(env = process.env) {
  const out = { ...env, DISABLE_AUTOUPDATER: '1' };
  // An API key outranks the plan token and would bill per token. Drop it
  // unless the owner asked for API billing on purpose.
  if (out.CLAUDE_CODE_OAUTH_TOKEN && out.SUNDIAL_USE_API_KEY !== '1') {
    delete out.ANTHROPIC_API_KEY;
    delete out.ANTHROPIC_AUTH_TOKEN;
  }
  return out;
}

export function parseResult(stdout) {
  const text = String(stdout ?? '').trim();
  if (!text) return null;
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    for (const line of text.split('\n').reverse()) {
      try {
        data = JSON.parse(line);
        break;
      } catch {
        /* keep looking */
      }
    }
  }
  if (Array.isArray(data)) {
    data = [...data].reverse().find((d) => d && d.type === 'result') ?? data[data.length - 1];
  }
  return data && typeof data === 'object' ? data : null;
}

// Sort a failure into: the owner must act (auth), the plan cannot use the
// model (nomodel), the plan's allowance ran out (limit), the service failed
// (overloaded), or something else (error).
export function classifyFailure(text) {
  const t = String(text ?? '').toLowerCase();
  if (/invalid api key|authentication_error|unauthorized|\b401\b|oauth token|not logged in|\/login|please log in/.test(t)) return 'auth';
  if (/model[^.]{0,60}(not found|not available|unavailable|not supported|no access|does not exist)|not_found_error|does not have access to|invalid model/.test(t)) return 'nomodel';
  if (/usage limit|hit your limit|limit reached|rate.?limit|\b429\b|quota|out of (extra )?usage/.test(t)) return 'limit';
  if (/overloaded|\b529\b|\b50[0234]\b|service unavailable|internal server error|bad gateway|connection (error|reset)|econnreset|fetch failed|socket hang up/.test(t)) return 'overloaded';
  return 'error';
}

function resolvedModel(modelUsage) {
  if (!modelUsage || typeof modelUsage !== 'object') return null;
  let best = null;
  let bestOut = -1;
  for (const [name, u] of Object.entries(modelUsage)) {
    const out = Number(u?.outputTokens ?? u?.output_tokens ?? 0);
    if (out > bestOut) {
      best = name;
      bestOut = out;
    }
  }
  return best ? best.replace(/\[.*\]$/, '') : null;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

export function readCall(result, { wallMs, exitCode, stderr, timedOut }) {
  const base = {
    status: 'answered',
    text: null,
    wall_ms: Math.round(wallMs),
    api_ms: null,
    in_tok: null,
    out_tok: null,
    cache_read: null,
    cost_usd: null,
    resolved: null,
    detail: null,
  };
  if (timedOut) return { ...base, status: 'timeout', detail: 'no reply before the time limit' };
  if (!result) {
    const detail = String(stderr ?? '').trim().slice(0, 240) || `the CLI exited with code ${exitCode} and printed nothing`;
    return { ...base, status: classifyFailure(detail), detail };
  }
  const u = result.usage ?? {};
  const filled = {
    ...base,
    api_ms: num(result.duration_api_ms),
    in_tok:
      (num(u.input_tokens) ?? 0) + (num(u.cache_creation_input_tokens) ?? 0) + (num(u.cache_read_input_tokens) ?? 0),
    out_tok: num(u.output_tokens),
    cache_read: num(u.cache_read_input_tokens),
    cost_usd: num(result.total_cost_usd),
    resolved: resolvedModel(result.modelUsage),
  };
  const failed = result.is_error === true || (result.subtype && result.subtype !== 'success');
  if (failed) {
    const detail = String(result.result ?? result.error ?? result.subtype ?? stderr ?? 'unknown error').slice(0, 240);
    return { ...filled, status: classifyFailure(detail), detail };
  }
  return { ...filled, text: typeof result.result === 'string' ? result.result : '' };
}

export function callClaude({ prompt, model, effort, systemPrompt, flags, timeoutMs = 300000, cli = CLI }) {
  return new Promise((resolve) => {
    const started = performance.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(cli, buildArgs({ prompt, model, effort, systemPrompt, flags }), {
        env: childEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve(readCall(null, { wallMs: 0, exitCode: -1, stderr: String(err?.message ?? err) }));
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve(readCall(null, { wallMs: performance.now() - started, exitCode: -1, stderr: String(err?.message ?? err) }));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(
        readCall(parseResult(stdout), { wallMs: performance.now() - started, exitCode: code, stderr, timedOut }),
      );
    });
  });
}

export function cliVersion(cli = CLI) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(cli, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve(null);
      return;
    }
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code === 0 ? out.trim().split('\n')[0] : null));
  });
}
