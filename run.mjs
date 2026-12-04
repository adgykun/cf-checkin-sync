#!/usr/bin/env node
/**
 * run.mjs — 在 GitHub Actions 里执行签到台代码同步
 *
 * 用法：
 *   node run.mjs
 *
 * 从上游仓库 chevy222/app-cf-checkin 拉最新 release，
 * 部署到 Cloudflare 上的 checkin Worker。
 * 记录的 last_tag 存在 SYNC_KV，避免重复部署同一个版本。
 */

import { makeEnv } from './_shared/kv-shim.mjs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

// ===============================================================
// env 需求声明
// ===============================================================
const KV_SPEC = {
  SYNC_KV: 'SYNC_KV_ID',   // 存 last_tag
};

const VARS = {
  CF_ACCOUNT: { from: 'CF_ACCOUNT_ID', required: true },
  CF_TOKEN: { from: 'CF_API_TOKEN', required: true },
  TARGET_KV_ID: { from: 'CHECKIN_KV_ID', required: true },
  TARGET_WORKER: 'checkin',
  COMPAT_DATE: '2026-09-30',
  SYNC_KEY: { from: 'SYNC_KEY' },   // 手动触发口令，可选
};

async function main() {
  let env;
  try {
    env = makeEnv(KV_SPEC, VARS);
  } catch (e) {
    const msg = e.message;
    console.error('[配置错误] ' + msg);
    if (process.env.GITHUB_STEP_SUMMARY) {
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
          `## cf-checkin-sync\n\n- 结果: ❌ 配置错误\n- 原因: ${msg}\n\n`);
      } catch { /* 忽略 */ }
    }
    process.exit(1);
  }

  const entry = path.resolve('index.js');
  if (!fs.existsSync(entry)) {
    console.error('找不到 index.js');
    process.exit(1);
  }

  const pending = [];
  const ctx = {
    waitUntil(p) {
      if (p && typeof p.then === 'function') pending.push(p);
    },
    passThroughOnException() { /* noop */ },
  };

  const event = {
    scheduledTime: Date.now(),
    cron: process.env.GITHUB_EVENT_CRON || 'actions',
  };

  const t0 = Date.now();
  let failed = false;
  let errMsg = '';

  try {
    const mod = await import(pathToFileURL(entry).href);
    const handler = mod.default && mod.default.scheduled;
    if (typeof handler !== 'function') {
      throw new Error('index.js 没有导出 scheduled 处理函数');
    }
    await handler(event, env, ctx);
    if (pending.length) await Promise.allSettled(pending);
  } catch (e) {
    failed = true;
    errMsg = e && e.stack ? e.stack : String(e);
    console.error('执行失败: ' + errMsg);
  }

  const ms = Date.now() - t0;

  const summary = [
    '## cf-checkin-sync',
    '',
    `- 结果: ${failed ? '❌ 失败' : '✅ 成功'}`,
    `- 耗时: ${ms} ms`,
    `- 触发: ${event.cron}`,
    `- 时间: ${new Date().toISOString()}`,
  ];
  if (failed) summary.push('', '```', errMsg.slice(0, 1200), '```');

  const text = summary.join('\n');
  console.log('\n' + text);

  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n\n');
    } catch { /* 忽略 */ }
  }

  process.exit(failed ? 1 : 0);
}

// 只有直接执行时才跑；被 import 时只导出函数，方便测试
const isMain = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main();
}

export { main, KV_SPEC, VARS };
