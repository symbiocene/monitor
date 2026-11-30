#!/usr/bin/env node
// A stand-in for the Claude Code CLI, used only by the tests. It prints the
// same JSON shape the real CLI documents for `claude -p --output-format json`.
import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('0.0.0 (mock)');
  process.exit(0);
}
if (process.env.MOCK_ARGV_LOG) appendFileSync(process.env.MOCK_ARGV_LOG, JSON.stringify(args) + '\n');

const mode = process.env.MOCK_MODE || 'right';
const prompt = args[args.indexOf('-p') + 1];
const model = args[args.indexOf('--model') + 1];
const fail = (result, subtype = 'success') => {
  console.log(JSON.stringify({ type: 'result', subtype, is_error: true, result }));
  process.exit(1);
};

if (mode === 'limit') fail("You've hit your limit · resets 3pm (UTC)");
if (mode === 'overloaded') fail('API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 'error_during_execution');
if (mode === 'nomodel') fail('API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: ' + model + '"}}', 'error_during_execution');
if (mode === 'auth') {
  console.error('Invalid API key · Please run /login');
  process.exit(1);
}

const answers = JSON.parse(readFileSync(process.env.MOCK_ANSWERS, 'utf8'));
const answer = mode === 'wrong' ? 'zzz' : answers[prompt];
console.log(
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 1500,
    duration_api_ms: 1200,
    num_turns: 1,
    result: `Let me work through it.\nANSWER: ${answer}`,
    total_cost_usd: 0.01,
    usage: { input_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 100, output_tokens: 600 },
    modelUsage: { [model]: { inputTokens: 300, outputTokens: 600 }, 'claude-haiku-5-5': { inputTokens: 10, outputTokens: 5 } },
  }),
);
